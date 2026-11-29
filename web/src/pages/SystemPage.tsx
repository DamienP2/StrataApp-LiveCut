/* /settings/<section>: LiveCut's own settings, the list of sections on the left, the open one on the
 * right. What the Strata cockpit (the Core) does for every app is not here: the sources and the
 * destinations, the resources and the health, YouTube, the updates. */
import { useDisplayPref } from '../displayPrefs';
import { lazy, Suspense, useEffect, type ComponentType, type LazyExoticComponent } from 'react';
import { HardDrive, KeyRound, RadioTower, SlidersHorizontal, Upload, UsersRound } from 'lucide-react';
import { t } from '../i18n';
import { navigate } from '../router';
import { can, useApp, type PublicUser } from '../store';
import { NavItem, NavSection, SidePage } from './SidePage';

const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

interface Section {
  id: string;
  /** English, translated where shown. */
  label: string;
  icon: ComponentType<{ size?: number }>;
  admin: boolean;
  page: LazyExoticComponent<ComponentType>;
}

/** Sections now part of another page (or of the Strata cockpit): their old addresses open another. */
const MOVED: Record<string, string> = { performance: 'storage', health: 'storage', alerts: 'storage', resources: 'storage', updates: 'general', maintenance: 'general', youtube: 'sources', destinations: 'sources', users: 'groups', security: 'groups', hardware: 'sources' };

interface Group {
  title: string;
  sections: Section[];
}

export const SYSTEM: Group[] = [
  {
    // The sources are the cockpit's (they come by themselves): here, how long each one keeps its
    // loop and the bitrate it is recorded at.
    title: 'Recordings',
    sections: [
      { id: 'sources', label: 'Sources', icon: RadioTower, admin: true, page: page(() => import('./Recorders'), 'Recorders') },
      { id: 'storage', label: 'Storage', icon: HardDrive, admin: true, page: page(() => import('../settings/Storage'), 'Storage') },
    ],
  },
  {
    title: 'Clips',
    sections: [{ id: 'sends', label: 'File servers', icon: Upload, admin: true, page: page(() => import('../settings/Sends'), 'Sends') }],
  },
  {
    title: 'Access',
    sections: [
      // The accounts, their groups and the sign-in are the Strata cockpit's: here, what each group may do.
      { id: 'groups', label: 'Groups', icon: UsersRound, admin: true, page: page(() => import('./Groups'), 'Groups') },
      { id: 'roles', label: 'Rights', icon: KeyRound, admin: true, page: page(() => import('../settings/Roles'), 'Roles') },
    ],
  },
  {
    title: 'App',
    sections: [{ id: 'general', label: 'General', icon: SlidersHorizontal, admin: true, page: page(() => import('../settings/General'), 'General') }],
  },
];

/** The sections this user may open. */
export function visibleSystem(user: PublicUser | null | undefined): Group[] {
  return SYSTEM.map((g) => ({ ...g, sections: g.sections.filter((s) => !s.admin || can.admin(user)) })).filter((g) => g.sections.length > 0);
}

export function SystemPage({ section }: { section?: string }) {
  const user = useApp((s) => s.auth?.user);
  const groups = visibleSystem(user);
  const all = groups.flatMap((g) => g.sections);
  const open = all.find((s) => s.id === section);

  // No section (or one this user may not open): the last one opened, else the first visible one.
  const [last, setLast] = useDisplayPref<string | null>('system.section', null);
  useEffect(() => {
    if (section && MOVED[section]) void navigate(`/settings/${MOVED[section]}`, true);
    else if (!open && all.length) void navigate(`/settings/${all.some((s) => s.id === last) ? last : all[0].id}`, true);
    else if (!all.length) void navigate('/', true);
    else if (open && open.id !== last) setLast(open.id);
  }, [open, all]); // eslint-disable-line react-hooks/exhaustive-deps

  const Page = open?.page;
  return (
    <SidePage
      className="sys-page"
      wide={open?.id === 'sources' || open?.id === 'sends'}
      nav={groups.map((g) => (
        <div key={g.title} className="sys-group">
          <NavSection title={t(g.title)} />
          {g.sections.map((s) => (
            <NavItem
              key={s.id}
              icon={s.icon}
              label={t(s.label)}
              on={s.id === open?.id}
              onClick={() => void navigate(`/settings/${s.id}`)}
            />
          ))}
        </div>
      ))}
    >
      {Page && (
        <Suspense fallback={<div className="loading">{t('Loading…')}</div>}>
          <Page key={open.id} />
        </Suspense>
      )}
    </SidePage>
  );
}
