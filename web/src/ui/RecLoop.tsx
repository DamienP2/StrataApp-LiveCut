/*
 * REC (Sources, Régie): the loop's length chosen as the recording starts — 3, 6, 12 or 24 hours
 * (the source's own if it is another), each with the room it takes on the disk. While it records,
 * the same menu changes the loop without stopping the recording.
 */
import { createElement } from 'react';
import { Check } from 'lucide-react';
import { api } from '../store';
import { lang, locale, t } from '../i18n';
import { openContextMenu, type MenuEntry } from './ContextMenu';
import { confirmDialog } from './dialogs';
import { explainGuard } from './guard';
import { showError } from './serverError';
import type { Recorder } from '../types';

export const LOOPS = [3, 6, 12, 24];
/** Mb/s when nothing is known of the source's (as the server). */
const DEFAULT_MBPS = 8;

/** Bytes a full loop takes (as the server counts it, `loop_bytes`: the preview and 5 % included). */
export const loopBytes = (mbps: number, hours: number) => ((mbps > 0 ? mbps : DEFAULT_MBPS) + 1.5) * 1e6 / 8 * 3600 * hours * 1.05;

/** A recorder, as /api/storage gives it. */
export interface SpaceRec {
  id: string;
  name: string;
  enabled: boolean;
  /** Who pressed REC last. */
  recBy: string;
  /** Not recorded during its programmed slots either. */
  slotsOff: boolean;
  loopHours: number;
  /** Its full loop, bytes, and the bitrate it is reckoned at (Mb/s). */
  need: number;
  mbps: number;
  /** It reserves its loop (records all the time or by slots, its source there). */
  reserves: boolean;
  /** Its source is no longer in the Core: shown nowhere else. */
  gone: boolean;
  bytes: number;
  oldest: number | null;
}

/** What the disk gives the loops, and what each recorder reserves. */
export interface Space {
  capacity: number | null;
  recorders: SpaceRec[];
}

/** Its state, when it explains its reserve: its source gone, or nothing received yet. */
export const spaceState = (r: SpaceRec) => (r.gone ? t('Source missing') : r.bytes === 0 && r.oldest == null ? t('Nothing received') : '');

/** The names worn by more than one recorder. */
export function sameNames(names: string[]): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const n of names) (seen.has(n) ? twice : seen).add(n);
  return twice;
}

export const gb = (b: number) => `${(b / 1e9).toLocaleString(locale(), { maximumFractionDigits: b < 1e10 ? 1 : 0 })} ${lang() === 'fr' ? 'Go' : 'GB'}`;

/** Records a source all the time, with this loop (recording already: only its loop changes). */
async function record(rec: Recorder, hours: number, done?: () => void) {
  if (rec.enabled && hours === rec.loopHours) return;
  // A shorter loop: what is older than it is deleted.
  if (
    rec.enabled &&
    hours < rec.loopHours &&
    !(await confirmDialog({
      title: t('Shorten the loop of “{name}” to {h} h?', { name: rec.name, h: hours }),
      message: t('The recording goes on. What is older than {h} h is deleted.', { h: hours }),
      confirm: t('Shorten'),
      danger: true,
    }))
  )
    return;
  try {
    await api('POST', `/api/recorders/${rec.id}/recording`, { mode: 'continuous', loopHours: hours });
    done?.();
  } catch (e) {
    if (!explainGuard(e)) showError(e);
  }
}

/** REC pressed: the loops offered under the button, with the room each takes; one chosen, the source records. */
export function recWithLoop(e: React.MouseEvent, rec: Recorder, mbps: number, done?: () => void) {
  e.preventDefault();
  e.stopPropagation();
  const r = e.currentTarget.getBoundingClientRect();
  const at = { clientX: r.left, clientY: r.bottom + 4 };
  const hours = LOOPS.includes(rec.loopHours) ? LOOPS : [...LOOPS, rec.loopHours].sort((a, b) => a - b);
  const open = (space: Space | null) => {
    const takers = space ? space.recorders.filter((x) => x.reserves && x.id !== rec.id).sort((a, b) => b.need - a.need) : [];
    const others = takers.reduce((a, x) => a + x.need, 0);
    const left = space?.capacity != null ? Math.max(0, space.capacity - others) : null;
    // The bitrate the server reckons this loop at (its reserve, exactly), else the one known here.
    const basis = space?.recorders.find((x) => x.id === rec.id)?.mbps ?? (mbps || rec.bitrate);
    const items: MenuEntry[] = [
      { note: rec.enabled ? t('Loop of the recording under way') : t('Record with a loop of') },
      ...hours.map((h) => {
        const need = loopBytes(basis, h);
        return {
          label: t('{h} h', { h }),
          icon: h === rec.loopHours ? createElement(Check, { size: 14 }) : createElement('span', { style: { width: 14, display: 'inline-block' } }),
          side: `≈ ${gb(need)}`,
          warn: left !== null && need > left,
          onClick: () => void record(rec, h, done),
        };
      }),
    ];
    if (left !== null) items.push('sep', { note: t('{left} free for the loops', { left: gb(left) }) });
    // Too little room: who takes it.
    if (left !== null && takers.length && hours.some((h) => loopBytes(basis, h) > left)) {
      const twice = sameNames(space?.recorders.map((x) => x.name) ?? []);
      const shown = takers.slice(0, 6);
      items.push({ note: t('Reserved by') });
      for (const x of shown) items.push({ note: [x.name + (twice.has(x.name) ? ` (${t('Same name')})` : ''), spaceState(x), gb(x.need)].filter(Boolean).join(' · ') });
      if (takers.length > shown.length) items.push({ note: t('+{n} others', { n: takers.length - shown.length }) });
    }
    if (rec.enabled) items.push({ note: t('The recording goes on while the loop changes.') });
    openContextMenu(at, items);
  };
  api<Space>('GET', '/api/storage').then(open, () => open(null));
}
