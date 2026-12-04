/*
 * The sources on the left of Extraction (Cut), as in Strata Restream's Streamer: one line each
 * (picture, logo, name), by name, the one chosen marked. Only the ones that can be cut in: a loop
 * already written (a source that records is shown once its first piece is readable). A source
 * that no longer records, whose loop is still there to cut in, says OFF on its picture.
 */
import { SourceRow } from '@strata/ui';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { t } from '../i18n';
import { navigate } from '../router';
import { useApp } from '../store';
import type { Recorder } from '../types';
import { RecLogo } from './RecLogo';
import { Receiving, receiving } from './Receiving';

/** A picture every few seconds for the sources received (the server keeps their last one). */
function useTick(ms: number) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const i = setInterval(() => setN((x) => x + 1), ms);
    return () => clearInterval(i);
  }, [ms]);
  return n;
}

export function SourceGroups({ current, base }: { kind?: 'extract'; current?: string; base: string }) {
  const { recorders, status } = useApp(useShallow((s) => ({ recorders: s.recorders, status: s.status })));
  const tick = useTick(5_000);
  const live = (r: Recorder) => status[r.id]?.state === 'recording';
  const loop = (r: Recorder) => status[r.id]?.oldest != null;
  const list = recorders.filter((r) => r.protocol !== 'pattern' && loop(r)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return (
    <aside className="lib-nav sc-grp-nav rs-nav">
      <div className="rs-src-list">
        {list.length === 0 && <div className="sc-grp-empty">{t('No source')}</div>}
        {list.map((r) => (
          <SourceRow
            key={r.id}
            className="rs-src"
            selected={r.id === current}
            title={r.name}
            onClick={() => void navigate(`${base}/${r.id}`)}
            pic={
              <>
                {live(r) && <img key={tick} src={`/api/recorders/${r.id}/thumb.jpg?v=${tick}`} alt="" onError={(e) => (e.currentTarget.style.display = 'none')} />}
                {!live(r) && <span className="sc-pic-off">OFF</span>}
                {receiving(status[r.id]) && <Receiving compact off={status[r.id]?.disconnected} />}
              </>
            }
            logo={<RecLogo rec={r} size="sm" />}
            name={r.name}
          />
        ))}
      </div>
    </aside>
  );
}
