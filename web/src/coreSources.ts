// The sources of the Strata cockpit (the Core) a recorder may record: SDI inputs, ST 2110 flows,
// NDI sources, network streams… (GET /api/core/sources, admins).
import { create } from 'zustand';
import { api } from './store';
import { t } from './i18n';

export interface CoreSource {
  /** Its key in the cockpit: `stream-in/<id>`, `sdi/<card>/<n>`, `ndi-in/<name>`, `2110in/<id>`… */
  key: string;
  label: string;
  /** `sdi`, `2110`, `stream`, `ndi`, `mxl`. */
  kind: string;
  /** `in` (received), `out` (sent), `app` (written by an app). */
  way: string;
  onDemand: boolean;
  /** Its sound flows. */
  audio: number;
  /** A network stream the cockpit gives back as it was sent: recorded as it is. */
  relay: boolean;
}

interface State {
  list: CoreSource[] | null;
  reachable: boolean;
  mxl: boolean;
  error: string;
}

export const useCoreSources = create<State>(() => ({ list: null, reachable: true, mxl: true, error: '' }));

export async function loadCoreSources() {
  try {
    const r = await api<{ reachable: boolean; mxl?: boolean; error?: string; sources: CoreSource[] }>('GET', '/api/core/sources');
    useCoreSources.setState({ list: r.sources, reachable: r.reachable, mxl: r.mxl ?? true, error: r.error ?? '' });
  } catch (e) {
    useCoreSources.setState({ list: useCoreSources.getState().list ?? [], reachable: false, error: (e as Error).message });
  }
}

/** The kind of a source of the cockpit, from its key. */
export function coreKind(key: string): string {
  const k = key.split('/')[0];
  if (k === 'stream-in' || k === 'stream-out') return 'stream';
  if (k === 'sdi' || k === 'sdi-out') return 'sdi';
  if (k.startsWith('2110')) return '2110';
  if (k.startsWith('ndi')) return 'ndi';
  if (k.startsWith('aes67')) return 'audio';
  return 'mxl';
}

/** A kind's badge: SDI, ST 2110, NDI, STREAM, MXL. */
export const KIND_BADGE: Record<string, string> = { sdi: 'SDI', '2110': 'ST 2110', ndi: 'NDI', stream: 'STREAM', mxl: 'MXL', audio: 'AES67' };

/** A kind as written for a person. */
export function kindLabel(kind: string): string {
  return { sdi: t('SDI input'), '2110': 'ST 2110', ndi: 'NDI', stream: t('Network stream'), mxl: t('Flow of an app'), audio: 'AES67' }[kind] ?? kind;
}

/** A source's name in the cockpit (its key when it is not known, or no longer there). */
export function coreLabel(key: string): string {
  return useCoreSources.getState().list?.find((s) => s.key === key)?.label ?? key;
}
