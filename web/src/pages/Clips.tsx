/*
 * Extraits: the clips of the one signed in (and those shared with them; an admin may see all),
 * by recorder then by day, the newest first. Each says until when it is kept and with whom it
 * is shared; it is played, downloaded, shared, deleted, one or several at once.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useDisplayPref } from '../displayPrefs';
import { useShallow } from 'zustand/react/shallow';
import { AudioLines, CalendarClock, Check, CheckCheck, Clapperboard, Download, Film, Globe2, Hourglass, Image as ImageIcon, ListChecks, Lock, Play, RotateCcw, Search, Share2, Trash2, Upload, UsersRound, X } from 'lucide-react';
import { api, can, useApp, useChanged } from '../store';
import { lang, locale, t, tc, tn } from '../i18n';
import { confirmDialog } from '../ui/dialogs';
import { RecLogo } from '../ui/RecLogo';
import { clock, day, duration, fpsOf, size, timecode } from '../tc';
import type { Clip, Job } from '../types';
import { ClipPlayer } from './ClipPlayer';
import { groupName, loadGroups, useGroups, type Group } from '../groups';
import { showError } from '../ui/serverError';
import { openContextMenu } from '../ui/ContextMenu';
import { navigate } from '../router';
import { KIND_TAG, sendClips, sendStateText, useSends, useSendTargets, type SendJob } from '../sends';
import { retrySend, SendsPanel } from '../ui/SendsPanel';

/** "il y a 2 min", "il y a 3 h", else the date. */
function ago(ms: number, now: number, tz: string): string {
  const s = Math.max(0, (now - ms) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  if (s < 60) return rtf.format(0, 'second');
  if (s < 3600) return rtf.format(-Math.floor(s / 60), 'minute');
  if (s < 86400) return rtf.format(-Math.floor(s / 3600), 'hour');
  return day(ms, tz, locale());
}

/** "dans 3 h", "dans 2 jours". */
function within(ms: number, now: number): string {
  const s = Math.max(0, (ms - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  if (s < 3600) return rtf.format(Math.max(1, Math.round(s / 60)), 'minute');
  if (s < 86400 * 2) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}

type Tab = 'mine' | 'shared' | 'all' | 'news';

/** A video the newsroom plays: of a running order (in its order), or a place not yet in one. */
interface NewsItem {
  story?: string;
  storySlug?: string;
  item?: string;
  slug: string;
  group?: string;
  /** The place to fill (none: a clip put in the story as it is). */
  place: string | null;
  clip: { id: string; name: string } | null;
  secs: number;
  ready: boolean;
  onAir?: boolean;
  /** The journalists who make it. */
  assignees?: string[];
}
interface News {
  runningOrders: { id: string; name: string; room: string; items: NewsItem[] }[];
  waiting: NewsItem[];
}

/** The kinds of clips, in the order the page shows them. */
const KINDS: { id: 'video' | 'audio' | 'image'; label: string; icon: ReactNode }[] = [
  { id: 'video', label: 'Videos', icon: <Film size={14} /> },
  { id: 'audio', label: 'Sounds', icon: <AudioLines size={14} /> },
  { id: 'image', label: 'Images', icon: <ImageIcon size={14} /> },
];

/** With whom a clip is shared, in words. */
function shareText(c: Clip, groups: Group[]): string {
  if (c.share?.all) return t('Everyone');
  const names = (c.share?.groups ?? []).map((g) => groups.find((x) => x.id === g)?.name).filter(Boolean) as string[];
  return names.length ? names.join(', ') : t('Private');
}

export function Clips() {
  const { user, timezone, toast, recorders, jobs } = useApp(useShallow((s) => ({ user: s.auth?.user, timezone: s.timezone, toast: s.toast, recorders: s.recorders, jobs: s.jobs })));
  const groups = useGroups((s) => s.groups) ?? [];
  const [clips, setClips] = useState<Clip[] | null>(null);
  const [q, setQ] = useDisplayPref('clips.q', '');
  const [source, setSource] = useDisplayPref<string | null>('clips.source', null);
  const [tab, setTab] = useDisplayPref<Tab>('clips.tab', 'mine');
  const [open, setOpen] = useState<Clip | null>(null);
  const [curId, setCurId] = useDisplayPref<string>('clips.cur', '');
  /** Choosing several clips: a click adds or takes away (else Ctrl / ⌘ + click; Shift + click: from the last one). */
  const [selecting, setSelecting] = useState(false);
  const [anchor, setAnchor] = useState<string | null>(null);
  const listIds = useRef<string[]>([]);
  // Ctrl / ⌘ + A: every clip shown (not while typing); Escape: the choice ends.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]');
      if (typing || open || sharing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setPicked(new Set(listIds.current));
      } else if (e.key === 'Escape' && (picked.size || selecting)) {
        setPicked(new Set());
        setSelecting(false);
      }
    };
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  });
  const [sharing, setSharing] = useState<Clip[] | null>(null);
  /** The clips ticked, for actions on several at once. */
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const admin = can.admin(user);
  // The others' clips (not shared with it): its own tab.
  const seesAll = admin || can.has(user, 'clips.all.view');
  const [allTargets] = useSendTargets();
  // The places this account may send to (not those it only sees as automatic).
  const targets = allTargets?.filter((x) => x.usable) ?? null;
  const sends = useSends();
  const load = useCallback(async () => {
    try {
      setClips(await api<Clip[]>('GET', '/api/clips'));
    } catch (e) {
      showError(e);
    }
  }, [toast]);
  useEffect(() => {
    void load();
    void loadGroups();
  }, [load]);
  useChanged('clips', load);
  // What the newsroom waits for (the Core's running orders, the places asked).
  const [news, setNews] = useState<News | null>(null);
  const loadNews = useCallback(async () => {
    try {
      setNews(await api<News>('GET', '/api/newsroom'));
    } catch {
      setNews(null);
    }
  }, []);
  useEffect(() => void loadNews(), [loadNews]);
  useChanged('newsroom', loadNews);
  useChanged('groups', () => void loadGroups());
  // A clip gone (deleted here or elsewhere), or no longer on this tab, is no longer ticked.
  const all = clips ?? [];
  const inTab = useMemo(() => all.filter((c) => (tab === 'all' && seesAll) || (tab === 'shared' ? c.sharedWithMe : c.mine)), [all, tab, seesAll]);
  useEffect(() => {
    setPicked((p) => {
      const ids = new Set(inTab.map((c) => c.id));
      const next = new Set([...p].filter((id) => ids.has(id)));
      return next.size === p.size ? p : next;
    });
  }, [inTab]);
  // The extractions under way (made: until their clip is in the list, at its place; one already
  // made when the page opened is not shown).
  const madeIds = useRef(new Set<string>());
  const underWay = useRef(new Set<string>());
  for (const c of all) madeIds.current.add(c.id);
  for (const j of jobs) if (j.state === 'queued' || j.state === 'running') underWay.current.add(j.id);
  const pending = jobs.filter((j) => !madeIds.current.has(j.id) && (j.state !== 'done' || underWay.current.has(j.id)));
  const jobsInTab = clips ? pending.filter((j) => (tab === 'all' && seesAll) || (tab === 'mine' && j.mine)) : [];
  // Nothing of mine but shared clips: open on them.
  useEffect(() => {
    if (clips && tab === 'mine' && !clips.some((c) => c.mine) && !pending.some((j) => j.mine) && clips.some((c) => c.sharedWithMe)) setTab('shared');
  }, [clips]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!clips) return <div className="loading">{t('Loading…')}</div>;
  const fr = lang() === 'fr';
  const now = Date.now();
  const count = { mine: all.filter((c) => c.mine).length + pending.filter((j) => j.mine).length, shared: all.filter((c) => c.sharedWithMe).length, all: all.length + (seesAll ? pending.length : 0) };
  const sources = [...new Map([...inTab.map((c) => [c.recorder, c.recorderName] as const), ...jobsInTab.map((j) => [j.recorder, j.recorderName ?? ''] as const)]).entries()];
  const shown = inTab.filter((c) => (!source || c.recorder === source) && (!q || `${c.name} ${c.recorderName} ${c.createdBy}`.toLowerCase().includes(q.toLowerCase())));
  const shownJobs = jobsInTab.filter((j) => (!source || j.recorder === source) && (!q || `${j.name} ${j.recorderName ?? ''}`.toLowerCase().includes(q.toLowerCase())));
  const total = inTab.reduce((a, c) => a + c.size, 0);
  const recOf = (id: string) => recorders.find((r) => r.id === id);
  // What it may do with each clip: its own and the others' have their rights (the server says).
  const mayShare = (c: Clip) => admin || !!c.may?.share;
  const mayDelete = (c: Clip) => admin || !!c.may?.delete;
  const mayDownload = (c: Clip) => admin || !!c.may?.download;
  const mayUpload = (c: Clip) => admin || !!c.may?.upload;
  // Delivering a clip to the newsroom: its own, or another's it may share (it is then shared).
  const mayDeliver = can.has(user, 'cut.newsroom');

  const toggle = (ids: string[], on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return next;
    });
  const pickedClips = inTab.filter((c) => picked.has(c.id));
  const removeMany = async () => {
    const list = pickedClips.filter(mayDelete);
    const n = list.length;
    if (!n || !(await confirmDialog({ title: tn(n, 'Delete {n} clip?', 'Delete {n} clips?'), confirm: t('Delete'), danger: true }))) return;
    let failed = 0;
    for (const c of list) {
      try {
        await api('DELETE', `/api/clips/${c.id}`);
      } catch {
        failed++;
      }
    }
    if (failed) toast(tn(failed, '{n} clip could not be deleted', '{n} clips could not be deleted'), 'error');
    setPicked(new Set());
    void load();
  };
  const downloadMany = () => {
    // One download after another (a browser lets a page start several).
    pickedClips.filter(mayDownload).forEach((c, i) =>
      setTimeout(() => {
        const a = document.createElement('a');
        a.href = `/api/clips/${c.id}/download`;
        a.click();
      }, i * 400),
    );
  };
  // The places this account may send to: a menu under the button.
  const sendMenu = (e: React.MouseEvent, ids: string[]) =>
    openContextMenu(
      e,
      (targets ?? []).map((tg) => ({ label: tg.name, icon: <span className="io-proto small">{KIND_TAG[tg.kind]}</span>, onClick: () => void sendClips(ids, tg) })),
    );
  /** The last send of a clip to each place. */
  const sendsOf = (id: string): SendJob[] => sends.filter((j) => j.clip === id);
  // An extraction: cancelled (under way) or put away (failed), or made again.
  const dropJob = async (j: Job) => {
    try {
      await api('DELETE', `/api/jobs/${j.id}`);
    } catch (e) {
      showError(e);
    }
  };
  const retryJob = async (j: Job) => {
    try {
      await api('POST', `/api/jobs/${j.id}/retry`);
    } catch (e) {
      showError(e);
    }
  };
  const remove = async (c: Clip) => {
    if (!(await confirmDialog({ title: t('Delete the clip “{name}”?', { name: c.name }), confirm: t('Delete'), danger: true }))) return;
    try {
      await api('DELETE', `/api/clips/${c.id}`);
    } catch (e) {
      showError(e);
    }
  };

  /** A place for this account: a task to do. */
  const mine = (x: NewsItem) => !!user && (x.assignees ?? []).some((a) => [user.username, user.displayName].some((n) => n && n.toLowerCase() === a.toLowerCase()));
  const newsItems = [...(news?.runningOrders.flatMap((r) => r.items) ?? []), ...(news?.waiting ?? [])];
  const tabs: { id: Tab; label: string; n: number }[] = [
    { id: 'mine', label: t('My clips'), n: count.mine },
    { id: 'shared', label: t('Shared with me'), n: count.shared },
    ...(seesAll ? [{ id: 'all' as Tab, label: t('All clips'), n: count.all }] : []),
    ...(newsItems.length ? [{ id: 'news' as Tab, label: t('Newsroom'), n: newsItems.filter((x) => !x.ready && (mine(x) || !(x.assignees ?? []).length)).length }] : []),
  ];
  const deliver = async (place: string, clip: string) => {
    try {
      await api('PUT', `/api/places/${place}`, { clip });
    } catch (e) {
      showError(e);
    }
  };
  /** The clips to deliver: its videos (and the others' it may share), the newest first. */
  const deliverMenu = (e: React.MouseEvent, place: string) =>
    openContextMenu(
      e,
      all
        .filter((c) => (c.kind ?? 'video') === 'video' && (c.mine || mayShare(c)))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 40)
        .map((c) => ({ label: c.name, side: duration(c.frames, fpsOf(c.fpsNum, c.fpsDen)), onClick: () => void deliver(place, c.id) })),
    );
  const newsRow = (x: NewsItem, n: number) => (
    <div key={`${x.item ?? x.place}`} className={`cl-news-row ${x.onAir ? 'air' : ''} ${mine(x) && !x.ready ? 'mine' : ''}`}>
      <span className="n">{n}</span>
      <span className="story">{x.storySlug ?? x.group ?? ''}</span>
      <strong>
        {x.slug}
        {(x.assignees ?? []).length > 0 && <small className="who">{x.assignees!.join(', ')}</small>}
      </strong>
      <span className="clip">{x.clip?.name ?? ''}</span>
      <span className="dur">{x.secs > 0 ? `${Math.floor(x.secs / 60)}:${String(x.secs % 60).padStart(2, '0')}` : ''}</span>
      {x.onAir && <span className="badge bad">{t('On air')}</span>}
      <span className={`badge ${x.ready ? '' : 'warn'}`}>{x.ready ? t('Delivered') : t('Missing')}</span>
      {x.place && !x.ready && (
        <button type="button" className="btn ghost" onClick={() => void navigate('/extract')}>
          <Clapperboard size={13} /> {t('Extract')}
        </button>
      )}
      {mayDeliver && x.place && !x.ready && (
        <button type="button" className="btn ghost" onClick={(e) => deliverMenu(e, x.place!)}>
          <Upload size={13} /> {t('Deliver')} ▾
        </button>
      )}
      {mayDeliver && x.place && x.ready && (
        <button type="button" className="btn ghost" onClick={() => void deliver(x.place!, '')}>
          {t('Take back')}
        </button>
      )}
    </div>
  );
  // The newest first; the clip shown on the right: the one clicked, else the first.
  // Grouped by kind of clip (videos, sounds, images), the latest first in each.
  // The extractions under way among them, at the place their clip will take.
  const byKind = KINDS.map((k) => {
    const cs = shown.filter((c) => (c.kind ?? 'video') === k.id).sort((a, b) => b.start - a.start);
    const items: { id: string; start: number; c?: Clip; j?: Job }[] = [...cs.map((c) => ({ id: c.id, start: c.start, c })), ...shownJobs.filter((j) => (j.kind ?? 'video') === k.id).map((j) => ({ id: j.id, start: j.start ?? 0, j }))];
    items.sort((a, b) => b.start - a.start);
    return { ...k, clips: cs, items };
  }).filter((g) => g.items.length > 0);
  const list = byKind.flatMap((g) => g.clips);
  listIds.current = list.map((c) => c.id);
  const cur = list.find((c) => c.id === curId) ?? list[0] ?? null;
  const choosing = selecting || picked.size > 0;
  const pickAll = () => setPicked(new Set(list.map((c) => c.id)));
  const endChoosing = () => {
    setPicked(new Set());
    setSelecting(false);
  };
  // A click on a clip: chosen for the right panel; while choosing (or with Ctrl / ⌘), added or
  // taken away; with Shift, every clip from the last one clicked.
  const clickClip = (e: React.MouseEvent | React.KeyboardEvent, c: Clip) => {
    if (e.shiftKey && anchor) {
      const a = list.findIndex((x) => x.id === anchor);
      const b = list.findIndex((x) => x.id === c.id);
      if (a >= 0 && b >= 0) {
        toggle(list.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.id), true);
        return;
      }
    }
    if (choosing || e.ctrlKey || e.metaKey) {
      toggle([c.id], !picked.has(c.id));
      setAnchor(c.id);
      return;
    }
    setCurId(c.id);
    setAnchor(c.id);
  };
  // A clip's state, on its picture: its sends (sent, failed, under way), else ready.
  const stateOf = (c: Clip): { cls: string; text: string } => {
    const js = sendsOf(c.id);
    if (js.some((j) => j.state === 'running' || j.state === 'queued')) return { cls: 'run', text: t('Sending') };
    if (js.some((j) => j.state === 'error')) return { cls: 'err', text: t('Send failed') };
    if (js.some((j) => j.state === 'done')) return { cls: 'sent', text: t('Sent') };
    return { cls: 'ok', text: t('Ready') };
  };

  // An extraction under way, as the clip it will be: the picture at its IN (else nothing), its
  // progress over it; failed: tried again or put away.
  const jobCard = (j: Job) => {
    const kind = j.kind ?? 'video';
    const failed = j.state === 'error';
    const waiting = j.state === 'queued' || (j.state === 'running' && !!j.gpuWait);
    const pct = j.state === 'done' ? 100 : Math.round(j.progress * 100);
    const mayAct = j.mine ? can.extract(user) : can.has(user, 'cut.cancel');
    const acts = !mayAct
      ? []
      : failed
        ? [{ label: tc('job', 'Retry'), icon: <RotateCcw size={14} />, onClick: () => void retryJob(j) }, { label: t('Delete'), icon: <Trash2 size={14} />, danger: true, onClick: () => void dropJob(j) }]
        : j.state === 'done'
          ? []
          : [{ label: t('Cancel'), icon: <X size={14} />, onClick: () => void dropJob(j) }];
    return (
      <div key={j.id} className={`cl-card cl-job ${failed ? 'failed' : ''}`} onContextMenu={(e) => openContextMenu(e, [{ note: j.name }, ...acts])}>
        <div className={`cl-pic ${kind}`}>
          {kind === 'audio' ? <span className="cl-sound" /> : j.start ? <img src={`/api/recorders/${j.recorder}/frame.jpg?at=${j.start}&h=144`} alt="" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} /> : null}
          <span className="cl-prog">
            {failed ? (
              <>
                <strong title={t(j.message)}>{t('Failed')}</strong>
                {mayAct && (
                  <span className="cl-prog-acts">
                    <button type="button" className="icon-btn" data-tip={tc('job', 'Retry')} aria-label={tc('job', 'Retry')} onClick={() => void retryJob(j)}>
                      <RotateCcw size={14} />
                    </button>
                    <button type="button" className="icon-btn" data-tip={t('Delete')} aria-label={t('Delete')} onClick={() => void dropJob(j)}>
                      <Trash2 size={14} />
                    </button>
                  </span>
                )}
              </>
            ) : waiting ? (
              <>
                <span className="cl-spin" />
                <small>{t('Waiting')}</small>
              </>
            ) : (
              <span className="cl-ring" style={{ ['--p' as string]: `${pct}%` }}>
                <span className="mono">{pct} %</span>
              </span>
            )}
          </span>
          {!failed && j.state !== 'done' && mayAct && (
            <button type="button" className="cl-x" data-tip={t('Cancel')} aria-label={t('Cancel')} onClick={() => void dropJob(j)}>
              <X size={13} />
            </button>
          )}
          <span className="cl-dur mono">{kind === 'image' ? t('Image') : duration(j.frames ?? 0, fpsOf(j.fpsNum ?? 25, j.fpsDen ?? 1))}</span>
        </div>
        <div className="cl-txt">
          <strong title={j.name}>{j.name}</strong>
          <span className="mono">
            {j.recorderName} · {j.start ? clock(j.start, timezone).slice(0, 5) : ''}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="cl">
      <div className="cl-body">
        <section className="cl-main" aria-label={t('Clips')}>
          {choosing ? (
            <div className="cl-bar cl-choosing">
              <button type="button" className="icon-btn ghost" data-tip={t('Done')} aria-label={t('Done')} onClick={endChoosing}>
                <X size={15} />
              </button>
              <strong>{picked.size ? tn(picked.size, '{n} clip selected', '{n} clips selected') : t('Click the clips to choose them')}</strong>
              {picked.size > 0 && <span className="muted">{size(pickedClips.reduce((a, c) => a + c.size, 0), locale(), fr)}</span>}
              {picked.size < list.length ? (
                <button type="button" className="btn ghost" onClick={pickAll}>
                  <CheckCheck size={13} /> {t('Select all ({n})', { n: list.length })}
                </button>
              ) : (
                <button type="button" className="btn ghost" onClick={() => setPicked(new Set())}>
                  {t('Select none')}
                </button>
              )}
              <span className="spacer" />
              {pickedClips.some(mayDownload) && (
                <button type="button" className="btn ghost" onClick={downloadMany}>
                  <Download size={13} /> {t('Download')}
                </button>
              )}
              {(targets ?? []).length > 0 && pickedClips.some(mayUpload) && (
                <button type="button" className="btn ghost" onClick={(e) => sendMenu(e, pickedClips.filter(mayUpload).map((c) => c.id))}>
                  <Upload size={13} /> {t('Send to')} ▾
                </button>
              )}
              {pickedClips.some(mayShare) && (
                <button type="button" className="btn ghost" onClick={() => setSharing(pickedClips.filter(mayShare))}>
                  <Share2 size={13} /> {t('Share')}
                </button>
              )}
              {pickedClips.some(mayDelete) && (
                <button type="button" className="btn ghost danger" onClick={() => void removeMany()}>
                  <Trash2 size={13} /> {t('Delete')}
                </button>
              )}
            </div>
          ) : (
            <div className="cl-bar">
              <div className="segmented cl-seg" role="tablist">
                {tabs.map((x) => (
                  <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} className={tab === x.id ? 'on' : ''} onClick={() => setTab(x.id)}>
                    {x.id === 'mine' ? <Clapperboard size={13} /> : x.id === 'shared' ? <UsersRound size={13} /> : x.id === 'news' ? <Film size={13} /> : <Globe2 size={13} />}
                    {x.label} <small>{x.n}</small>
                  </button>
                ))}
              </div>
              <label className="search cl-search">
                <Search size={14} />
                <input value={q} placeholder={t('Search clips')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
              </label>
              <span className="spacer" />
              <span className="muted cl-count">
                {tn(list.length + shownJobs.length, '{n} clip', '{n} clips')} · {size(list.reduce((n, c) => n + c.size, 0), locale(), fr)}
              </span>
              {list.length > 0 && (
                <button type="button" className="btn ghost" data-tip={t('Ctrl / ⌘ + click: one more · Shift + click: a run · Ctrl / ⌘ + A: all')} onClick={() => setSelecting(true)}>
                  <ListChecks size={13} /> {t('Select')}
                </button>
              )}
            </div>
          )}
          <div className="cl-scroll">
            {tab === 'news' && news ? (
              <div className="cl-kinds">
                {news.runningOrders.map((r) => (
                  <section key={r.id} className="cl-kind">
                    <h3 className="cl-kind-head">
                      <Film size={14} /> {r.name} {r.room && <small>{r.room}</small>}
                      <small>
                        {r.items.filter((x) => x.ready).length}/{r.items.length}
                      </small>
                    </h3>
                    <div className="cl-news">{r.items.map((x, i) => newsRow(x, i + 1))}</div>
                  </section>
                ))}
                {news.waiting.length > 0 && (
                  <section className="cl-kind">
                    <h3 className="cl-kind-head">
                      <Hourglass size={14} /> {t('Not in a running order')} <small>{news.waiting.length}</small>
                    </h3>
                    <div className="cl-news">{news.waiting.map((x, i) => newsRow(x, i + 1))}</div>
                  </section>
                )}
              </div>
            ) : byKind.length === 0 ? (
              <div className="empty big">
                {q || source ? <Search size={22} /> : <Clapperboard size={22} />}
                <p>{q || source ? t('No match') : tab === 'shared' ? t('No clip is shared with you') : t('No clip')}</p>
              </div>
            ) : (
              <div className="cl-kinds">
                {byKind.map((g) => (
                  <section key={g.id} className="cl-kind">
                    <h3 className="cl-kind-head">
                      {g.icon} {t(g.label)} <small>{g.items.length}</small>
                    </h3>
                    <div className="cl-grid">
                    {g.items.map(({ c, j }) => {
                      if (!c) return jobCard(j!);
                      const fps = fpsOf(c.fpsNum, c.fpsDen);
                      const st = stateOf(c);
                      return (
                        <div
                          key={c.id}
                          role="button"
                          tabIndex={0}
                          aria-pressed={choosing ? picked.has(c.id) : undefined}
                          className={`cl-card ${!choosing && cur?.id === c.id ? 'on' : ''} ${choosing ? 'choosing' : ''} ${picked.has(c.id) ? 'picked' : ''}`}
                          onClick={(e) => clickClip(e, c)}
                          onDoubleClick={() => !choosing && setOpen(c)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') setOpen(c);
                            else if (e.key === ' ') {
                              e.preventDefault();
                              clickClip(e, c);
                            }
                          }}
                          onContextMenu={(e) =>
                            openContextMenu(e, [
                              { note: c.name },
                              { label: t('Play'), icon: <Play size={14} />, onClick: () => setOpen(c) },
                              { label: picked.has(c.id) ? t('Take out of the selection') : t('Add to the selection'), icon: <ListChecks size={14} />, onClick: () => toggle([c.id], !picked.has(c.id)) },
                              ...(mayShare(c) ? [{ label: t('Share'), icon: <Share2 size={14} />, onClick: () => setSharing([c]) }] : []),
                              ...(mayDelete(c) ? ['sep' as const, { label: t('Delete'), icon: <Trash2 size={14} />, danger: true, onClick: () => void remove(c) }] : []),
                            ])
                          }
                        >
                          <div className={`cl-pic ${c.kind ?? 'video'}`}>
                            {c.kind === 'audio' ? (
                              <span className="cl-sound">
                                <AudioLines size={26} />
                              </span>
                            ) : (
                              <img src={`/api/clips/${c.id}/thumb.jpg`} alt="" loading="lazy" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />
                            )}
                            {st.cls !== 'ok' && <span className={`cl-badge ${st.cls}`}>{st.text}</span>}
                            <span className="cl-dur mono">{c.kind === 'image' ? t('Image') : duration(c.frames, fps)}</span>
                            {choosing && (
                              <span className="cl-mark" aria-hidden="true">
                                {picked.has(c.id) && <Check size={13} strokeWidth={3} />}
                              </span>
                            )}
                          </div>
                          <div className="cl-txt">
                            <strong title={c.name}>{c.name}</strong>
                            <span className="mono">
                              {c.recorderName} · {clock(c.start, timezone).slice(0, 5)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                    </div>
                  </section>
                ))}
              </div>
            )}
            {inTab.some((c) => c.expiresAt != null) && (
              <p className="muted sc-clips-note">
                <CalendarClock size={13} /> {t('The clips are deleted by themselves at the end of their validity (Système › Stockage).')}
              </p>
            )}
          </div>
        </section>

        <aside className="cl-insp" aria-label={t('The chosen clip')}>
          {cur ? (
            <Inspector
              c={cur}
              timezone={timezone}
              now={now}
              groups={groups}
              sends={sendsOf(cur.id)}
              mayShare={mayShare(cur)}
              mayDelete={mayDelete(cur)}
              mayDownload={mayDownload(cur)}
              maySend={(targets ?? []).length > 0 && mayUpload(cur)}
              onPlay={() => setOpen(cur)}
              onSend={(e) => sendMenu(e, [cur.id])}
              onShare={() => setSharing([cur])}
              onDelete={() => void remove(cur)}
            />
          ) : (
            <p className="muted cl-none">{t('Choose a clip')}</p>
          )}
        </aside>
      </div>

      <nav className="cr-tabs" aria-label={t('Sources')}>
        <button type="button" className={source === null ? 'on' : ''} onClick={() => setSource(null)}>
          {t('All sources')} <small>{inTab.length + jobsInTab.length}</small>
        </button>
        {sources.map(([id, name]) => (
          <button key={id} type="button" className={source === id ? 'on' : ''} onClick={() => setSource(id)}>
            <RecLogo rec={recOf(id)} size="sm" />
            {name} <small>{inTab.filter((c) => c.recorder === id).length + jobsInTab.filter((j) => j.recorder === id).length}</small>
          </button>
        ))}
        <span className="spacer" />
        <span className="cr-hint">{size(total, locale(), fr)}</span>
      </nav>
      <SendsPanel sends={sends} />
      {open && <ClipPlayer clip={open} onClose={() => setOpen(null)} />}
      {sharing && <ShareModal clips={sharing} groups={groups} onClose={() => setSharing(null)} onDone={() => void load()} />}
    </div>
  );
}

/** The chosen clip, on the right: its picture (a click plays it), what it is, what is done with it. */
function Inspector(p: { c: Clip; timezone: string; now: number; groups: Group[]; sends: SendJob[]; mayShare: boolean; mayDelete: boolean; mayDownload: boolean; maySend: boolean; onPlay: () => void; onSend: (e: React.MouseEvent) => void; onShare: () => void; onDelete: () => void }) {
  const { c, timezone, now } = p;
  const fps = fpsOf(c.fpsNum, c.fpsDen);
  const fr = lang() === 'fr';
  return (
    <>
      <div className="cl-insp-top">
        <button type="button" className={`cl-insp-pic ${c.kind ?? 'video'}`} onClick={p.onPlay} aria-label={t('Play')}>
          {c.kind === 'audio' ? (
            <span className="cl-sound">
              <AudioLines size={34} />
            </span>
          ) : (
            <img src={`/api/clips/${c.id}/thumb.jpg`} alt="" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />
          )}
          <span className="cl-play">
            <Play size={20} />
          </span>
        </button>
        <h2 title={c.name}>{c.name}</h2>
        <dl className="cl-kv">
          <dt>{t('Source')}</dt>
          <dd>{c.recorderName}</dd>
          <dt>{t('In')}</dt>
          <dd className="mono">
            {day(c.start, timezone, locale())} · {timecode(c.start, fps, timezone)}
          </dd>
          <dt>{t('Duration')}</dt>
          <dd className="mono">{c.kind === 'image' ? t('Image') : duration(c.frames, fps)}</dd>
          <dt>{t('Format')}</dt>
          <dd className="mono">
            {c.format} · {size(c.size, locale(), fr)}
          </dd>
          <dt>{t('Created')}</dt>
          <dd>
            {ago(c.createdAt, now, timezone)} · {c.createdBy}
          </dd>
          <dt>{t('Valid until')}</dt>
          <dd>{c.expiresAt != null ? `${day(c.expiresAt, timezone, locale())} ${clock(c.expiresAt, timezone).slice(0, 5)} (${within(c.expiresAt, now)})` : t('No limit')}</dd>
          <dt>{t('Shared with')}</dt>
          <dd>{shareText(c, p.groups)}</dd>
        </dl>
        <div className="cl-acts">
          {p.maySend && (
            <button type="button" className="btn primary" onClick={p.onSend}>
              <Upload size={14} /> {t('Send to')} ▾
            </button>
          )}
          {p.mayDownload && (
            <a className="btn" href={`/api/clips/${c.id}/download`}>
              <Download size={14} /> {t('Download')}
            </a>
          )}
          {p.mayShare && (
            <button type="button" className="btn" onClick={p.onShare}>
              <Share2 size={14} /> {t('Share')}
            </button>
          )}
        </div>
      </div>
      <div className="cl-insp-sends">
        <div className="cl-lbl">{t('Clip sends')}</div>
        {p.sends.length === 0 ? (
          <span className="muted">{t('Not sent yet')}</span>
        ) : (
          p.sends.map((j) => (
            <button key={j.id} type="button" className={`snd-st ${j.state}`} title={j.state === 'error' ? `${t(j.message)} · ${t('Retry')}` : j.remote} disabled={j.state !== 'error' || !j.mine} onClick={() => void retrySend(j)}>
              {j.state === 'done' ? <Check size={11} /> : j.state === 'error' ? <X size={11} /> : j.state === 'queued' ? <Hourglass size={11} /> : <Upload size={11} />}
              {j.targetName}
              {j.state === 'running' && <span className="mono"> {sendStateText(j)}</span>}
            </button>
          ))
        )}
      </div>
      <span className="spacer" />
      {p.mayDelete && (
        <div className="cl-insp-foot">
          <button type="button" className="btn small danger" onClick={p.onDelete}>
            <Trash2 size={13} /> {t('Delete the clip')}
          </button>
        </div>
      )}
    </>
  );
}

/** Shares clips: with nobody, with every user, or with groups of users. */
function ShareModal({ clips, groups, onClose, onDone }: { clips: Clip[]; groups: Group[]; onClose: () => void; onDone: () => void }) {
  const toast = useApp((s) => s.toast);
  const first = clips[0]?.share;
  const [mode, setMode] = useState<'none' | 'all' | 'groups'>(first?.all ? 'all' : first?.groups.length ? 'groups' : 'none');
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(first?.groups ?? []));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const body = { all: mode === 'all', groups: mode === 'groups' ? [...chosen] : [] };
    let failed = 0;
    for (const c of clips) {
      try {
        await api('PUT', `/api/clips/${c.id}/share`, body);
      } catch {
        failed++;
      }
    }
    setBusy(false);
    if (failed) toast(tn(failed, '{n} clip could not be shared', '{n} clips could not be shared'), 'error');
    else toast(mode === 'none' ? t('No longer shared') : t('Shared'));
    onDone();
    onClose();
  };
  const option = (id: 'none' | 'all' | 'groups', icon: React.ReactNode, title: string, sub: string, disabled = false) => (
    <label className={`sc-share-opt ${mode === id ? 'on' : ''} ${disabled ? 'off' : ''}`}>
      <input type="radio" name="share" checked={mode === id} disabled={disabled} onChange={() => setMode(id)} />
      <span className="sc-share-ic">{icon}</span>
      <span className="sc-share-txt">
        <strong>{title}</strong>
        <span className="muted">{sub}</span>
      </span>
    </label>
  );
  return (
    <div className="modal-back" onPointerDown={onClose}>
      <form className="modal" onPointerDown={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={(e) => e.key !== 'Escape' && e.stopPropagation()}>
        <header>
          <h2>{clips.length === 1 ? t('Share “{name}”', { name: clips[0].name }) : tn(clips.length, 'Share {n} clip', 'Share {n} clips')}</h2>
          <button type="button" className="icon-btn ghost" title={t('Close')} onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="sc-share-opts">
          {option('none', <Lock size={15} />, t('Private'), t('Only you (and the admins) see it.'))}
          {option('all', <Globe2 size={15} />, t('Every user'), t('Everyone signed in finds it in “Shared with me”.'))}
          {option('groups', <UsersRound size={15} />, t('Groups of users'), groups.length ? t('Their members find it in “Shared with me”.') : t('No group yet: an admin makes them in Système › Groupes.'), groups.length === 0)}
        </div>
        {mode === 'groups' && groups.length > 0 && (
          <div className="sc-members-list">
            {groups.map((g) => (
              <label key={g.id} className={`sc-member-row ${chosen.has(g.id) ? 'on' : ''}`}>
                <input
                  type="checkbox"
                  checked={chosen.has(g.id)}
                  onChange={() =>
                    setChosen((s) => {
                      const n = new Set(s);
                      if (n.has(g.id)) n.delete(g.id);
                      else n.add(g.id);
                      return n;
                    })
                  }
                />
                <span className="user-avatar small sc-group-avatar">
                  <UsersRound size={11} />
                </span>
                <span className="sc-member-name">
                  <strong>{groupName(g)}</strong>
                </span>
              </label>
            ))}
          </div>
        )}
        <footer>
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || (mode === 'groups' && chosen.size === 0)}>
            <Share2 size={14} /> {t('Save')}
          </button>
        </footer>
      </form>
    </div>
  );
}
