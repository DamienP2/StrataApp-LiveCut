/* The kinds of sources, as Système › Sources groups them and the Control Room filters them. */
import { Globe, Grid3x3, MonitorPlay, RadioTower } from 'lucide-react';
import type { Protocol, Recorder } from '../types';

export interface SourceKind {
  key: string;
  label: string;
  icon: React.ReactNode;
  /** A new source of this kind is of its first protocol. */
  protocols: Protocol[];
}

export const SOURCE_KINDS: SourceKind[] = [
  // SDI, ST 2110, NDI, network streams: received by the Strata cockpit (the Core).
  { key: 'core', label: 'Sources of the cockpit', icon: <RadioTower size={14} />, protocols: ['core'] },
  { key: 'web', label: 'Online videos', icon: <MonitorPlay size={14} />, protocols: ['web'] },
  { key: 'page', label: 'Web pages', icon: <Globe size={14} />, protocols: ['page'] },
  { key: 'pattern', label: 'Test patterns', icon: <Grid3x3 size={14} />, protocols: ['pattern'] },
];

/** The kind of a source (its key). */
export const kindOf = (r: Pick<Recorder, 'protocol'>) => SOURCE_KINDS.find((k) => k.protocols.includes(r.protocol))?.key ?? '';
