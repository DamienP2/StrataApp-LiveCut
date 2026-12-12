import { lazy, Suspense, useEffect } from 'react';
import { ArrowUpRight, Ban, CalendarClock, CircleHelp, Clapperboard, Moon, Scissors, Settings, Sun } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { loadDisplayPrefs, useDisplayPrefs } from './displayPrefs';
import { t, useLang } from './i18n';
import { navigate, useRoute, type Route } from './router';
import { api, can, cockpitUrl, coreSettingsUrl, useApp, useChanged, type AuthState } from './store';
import { Brand } from './ui/Brand';
import { ContextMenuHost } from './ui/ContextMenu';
import { DialogHost } from './ui/dialogs';
import { Shortcuts } from './ui/Shortcuts';
import { StatusPill } from './ui/StatusPill';
import { ServerClock } from './ui/ServerClock';
import { setTheme, useTheme } from './theme';
import { setLiveDelay } from './player';
import { Toasts } from './ui/Toasts';
import { FollowTip } from './ui/FollowTip';
import { UserMenu } from './ui/UserMenu';

const Extract = lazy(() => import('./pages/Extract').then((m) => ({ default: m.Extract })));
const Schedule = lazy(() => import('./pages/Schedule').then((m) => ({ default: m.Schedule })));
const Clips = lazy(() => import('./pages/Clips').then((m) => ({ default: m.Clips })));
const Help = lazy(() => import('./pages/Help').then((m) => ({ default: m.Help })));

export function App() {
  const route = useRoute();
  const { auth, init, connect } = useApp(useShallow((s) => ({ auth: s.auth, init: s.init, connect: s.connect })));
  const user = auth?.user;
  const lang = useLang((s) => s.lang); // everything is redrawn in the new language
  useEffect(() => void init(), [init]);
  // The live's delay (Système › Général) for every player.
  useEffect(() => setLiveDelay(auth?.liveDelay ?? null), [auth?.liveDelay]);
  useEffect(() => {
    if (user) connect();
  }, [user, connect]);
  const prefsOf = useDisplayPrefs((s) => s.user);
  useEffect(() => {
    if (user) void loadDisplayPrefs(user.id);
  }, [user]);
  useEffect(() => {
    document.title = 'Strata LiveCut';
  }, []);
  if (!auth) return <div className="loading">{t('Connecting…')}</div>;
  // No one said by Strata Core: LiveCut is opened from it (it signs in).
  if (!user)
    return (
      <div className="no-rights" key={lang}>
        <Ban size={28} />
        <h1>{t('Open Strata LiveCut from Strata Core')}</h1>
        <p>
          <a className="btn primary" href={cockpitUrl()}>
            {t('Strata Core')}
          </a>
        </p>
      </div>
    );
  if (prefsOf !== user.id) return <div className="loading">{t('Connecting…')}</div>;
  return (
    <div className="app" key={lang}>
      <Shell route={route} />
      <Shortcuts />
      <ContextMenuHost />
      <DialogHost />
      <Toasts />
      <FollowTip />
    </div>
  );
}

/** Dark or light, as in Strata Probe (the choice kept in this browser). */
function ThemeButton() {
  const theme = useTheme((s) => s.theme);
  const light = theme === 'light' || (theme === 'system' && document.documentElement.dataset.theme === 'light');
  return (
    <button type="button" className="learn-help" title={t('Theme')} aria-label={t('Theme')} onClick={() => setTheme(light ? 'dark' : 'light')}>
      {light ? <Moon size={16} /> : <Sun size={16} />}
    </button>
  );
}

function HelpButton({ on }: { on: boolean }) {
  return (
    <button type="button" className={`learn-help ${on ? 'on' : ''}`} title={t('Help')} aria-current={on ? 'page' : undefined} onClick={() => void navigate('/help')}>
      <CircleHelp size={17} />
    </button>
  );
}

/** A page in the rail on the left: its icon, its name in the tooltip (as in Strata Probe). */
function Tab({ on, icon, label, path, dot, count }: { on: boolean; icon: React.ReactNode; label: string; path: string; dot?: boolean; count?: number }) {
  return (
    <button type="button" className={on ? 'on' : ''} aria-current={on ? 'page' : undefined} aria-label={label} data-tip={label} onClick={() => void navigate(path)}>
      {icon}
      {dot && <span className="nav-dot warn" />}
      {!!count && <span className="tab-count">{count}</span>}
    </button>
  );
}

function Shell({ route }: { route: Route }) {
  const user = useApp((s) => s.auth?.user);
  const connected = useApp((s) => s.connected);
  // The settings of LiveCut are in the Core (Strata Core › LiveCut): the gear leads there, for the admins.
  const system = can.admin(user);
  // The pages its groups open (Système › Accès › Autorisations).
  const pages = {
    schedule: can.has(user, 'control.access'),
    extract: can.has(user, 'cut.access'),
    clips: can.has(user, 'clips.access'),
  };
  const home = pages.extract ? '/extract' : pages.schedule ? '/schedule' : pages.clips ? '/clips' : '/help';
  // No page at all: a page that says so, nothing else (not the help).
  const nothing = !!user && !system && !Object.values(pages).some(Boolean);
  // Its rights changed (Système › Accès › Rôles): its account asked again.
  useChanged('roles', () => void api<AuthState>('GET', '/api/auth/state').then((a) => useApp.setState({ auth: a }), () => {}));
  // The extractions under way, on the Clips tab (seen from every page).
  const extracting = useApp((s) => s.jobs.filter((j) => (j.state === 'queued' || j.state === 'running') && (j.mine || can.admin(s.auth?.user))).length);

  // A page this user may not open goes back home.
  useEffect(() => {
    if (nothing) return;
    const closed = (route.page === 'system' && !system) || (route.page in pages && !pages[route.page as keyof typeof pages]);
    if (closed) void navigate(home, true);
    // The sources are in Système now; the home: the first page its role opens.
    else if (route.page === 'recorders') void navigate(pages.schedule ? '/schedule' : home, true);
    else if (route.page === 'system' && system) location.href = coreSettingsUrl();
    else if (route.page === 'home') void navigate(home, true);
  }, [route.page, system, home, nothing, pages.schedule, pages.extract, pages.clips]); // eslint-disable-line react-hooks/exhaustive-deps

  let page: React.ReactNode;
  switch (route.page) {
    case 'extract':
      page = <Extract recorder={route.recorder} />;
      break;
    case 'clips':
      page = <Clips />;
      break;
    case 'schedule':
      page = <Schedule />;
      break;
    case 'help':
      page = <Help />;
      break;
    default:
      page = null;
  }
  // The page's name, in the middle of the top bar.
  const title = { schedule: t('Schedule'), extract: t('Extraction'), clips: t('Clips'), system: t('Settings'), help: t('Help') }[route.page as string] ?? '';
  if (nothing) {
    page = (
      <div className="no-rights">
        <Ban size={28} />
        <h1>{t('You have no rights')}</h1>
        <p>{t('Contact your administrator.')}</p>
      </div>
    );
  }

  return (
    <>
      <nav className="topbar">
        <Brand />
        <div className="lc-title">{title}</div>
        <div className="spacer" />
        {connected ? <ServerClock /> : <StatusPill />}
        <ThemeButton />
        {!nothing && <HelpButton on={route.page === 'help'} />}
        <UserMenu named />
      </nav>
      <div className="lc-body">
        {!nothing && (
          <aside className="lc-rail" aria-label={t('Pages')}>
            {pages.schedule && <Tab on={route.page === 'schedule'} icon={<CalendarClock size={19} />} label={t('Schedule')} path="/schedule" />}
            {pages.extract && <Tab on={route.page === 'extract'} icon={<Scissors size={19} />} label={t('Extraction')} path="/extract" />}
            {pages.clips && <Tab on={route.page === 'clips'} icon={<Clapperboard size={19} />} label={t('Clips')} path="/clips" count={extracting} />}
            <span className="spacer" />
            {system && (
              <>
                <span className="lc-rail-sep" />
                <button type="button" className="lc-rail-out" aria-label={t('Settings (in Strata Core)')} data-tip={t('Settings (in Strata Core)')} onClick={() => (location.href = coreSettingsUrl())}>
                  <Settings size={18} />
                  <ArrowUpRight size={10} className="lc-out" />
                </button>
              </>
            )}
          </aside>
        )}
        <div className="content">
          <Suspense fallback={<div className="loading">{t('Loading…')}</div>}>{page}</Suspense>
        </div>
      </div>
    </>
  );
}
