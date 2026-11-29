/* The kinds of sources, as the Core gives them: SDI inputs, ST 2110 flows, NDI sources, network
 * streams, flows of the apps (the Control Room groups and filters them by kind). */
import { AppWindow, AudioLines, Cable, Network, RadioTower, Wifi } from 'lucide-react';
import type { Recorder } from '../types';
import { coreKind } from '../coreSources';

export interface SourceKind {
  key: string;
  /** English, translated where shown. */
  label: string;
  icon: React.ReactNode;
}

export const SOURCE_KINDS: SourceKind[] = [
  { key: 'sdi', label: 'SDI', icon: <Cable size={14} /> },
  { key: '2110', label: 'ST 2110', icon: <Network size={14} /> },
  { key: 'ndi', label: 'NDI', icon: <Wifi size={14} /> },
  { key: 'stream', label: 'Network streams', icon: <RadioTower size={14} /> },
  { key: 'audio', label: 'AES67', icon: <AudioLines size={14} /> },
  { key: 'mxl', label: 'Flows of the apps', icon: <AppWindow size={14} /> },
];

/** The kind of a source (its key): from its key in the Core. */
export const kindOf = (r: Pick<Recorder, 'protocol' | 'url'>) => (r.protocol === 'core' ? coreKind(r.url) : 'mxl');

/** The sources in the order of their kinds (then as they were). */
export function byKind<T extends Pick<Recorder, 'protocol' | 'url'>>(list: T[]): T[] {
  const rank = (r: T) => {
    const i = SOURCE_KINDS.findIndex((k) => k.key === kindOf(r));
    return i < 0 ? SOURCE_KINDS.length : i;
  };
  return list.map((r, i) => [r, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([r]) => r);
}
