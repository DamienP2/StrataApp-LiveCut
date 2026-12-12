// Control Room › Vider les boucles : effacer ce que des boucles ont gardé — celles des sources
// arrêtées, toutes, ou celle d'une source. Une source qui enregistre continue : sa boucle repart de
// maintenant. Les extraits déjà faits ne sont pas touchés (et ce qu'un extrait en cours lit reste).
import { useState } from 'react';
import { BrushCleaning, Check, Info, X } from 'lucide-react';
import { api, serverNow, useApp } from '../store';
import { locale, t } from '../i18n';
import { Segmented } from '../ui/fields';
import { showError } from '../ui/serverError';
import type { Recorder } from '../types';

type Mode = 'stopped' | 'all' | 'one';

/** A size in bytes, readable. */
export function fmtBytes(n: number): string {
  if (!n) return '0';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toLocaleString(locale(), { maximumFractionDigits: i > 2 ? 1 : 0 })} ${t(u[i])}`;
}

/** How long a loop goes back: « 3 h 40 », « 12 min ». */
function span(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${String(m % 60).padStart(2, '0')}` : `${h} h`;
}

export function ClearLoops({ recorders, one, onClose }: { recorders: Recorder[]; one?: string; onClose: () => void }) {
  const status = useApp((s) => s.status);
  const toast = useApp((s) => s.toast);
  const recording = (r: Recorder) => r.enabled || ['recording', 'starting'].includes(status[r.id]?.state ?? '');
  // Only the loops that hold something.
  const loops = recorders.filter((r) => (status[r.id]?.bytes ?? 0) > 0 || status[r.id]?.oldest != null);
  const pick = (m: Mode, id?: string) => new Set(m === 'all' ? loops.map((r) => r.id) : m === 'stopped' ? loops.filter((r) => !recording(r)).map((r) => r.id) : id ? [id] : []);
  const [mode, setMode] = useState<Mode>(one ? 'one' : 'stopped');
  const [sel, setSel] = useState<Set<string>>(() => pick(one ? 'one' : 'stopped', one));
  const [busy, setBusy] = useState(false);
  const chosen = loops.filter((r) => sel.has(r.id));
  const freed = chosen.reduce((n, r) => n + (status[r.id]?.bytes ?? 0), 0);
  const stopped = loops.filter((r) => !recording(r)).length;
  const now = serverNow();
  const change = (m: Mode) => {
    setMode(m);
    setSel(pick(m, m === 'one' ? (chosen[0]?.id ?? loops[0]?.id) : undefined));
  };
  const toggle = (id: string) => {
    if (mode === 'one') return setSel(new Set([id]));
    const s = new Set(sel);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setSel(s);
  };
  const run = async () => {
    setBusy(true);
    let done = 0;
    for (const r of chosen) {
      try {
        await api('POST', `/api/recorders/${r.id}/clear`);
        done++;
      } catch (e) {
        showError(e);
      }
    }
    setBusy(false);
    if (done) toast(done === 1 ? t('Loop of “{name}” emptied', { name: chosen[0].name }) : t('{n} loops emptied', { n: done }));
    onClose();
  };
  return (
    <div className="modal-back" onPointerDown={onClose}>
      <div className="modal wide cl-modal" role="dialog" aria-label={t('Empty the loops')} onPointerDown={(e) => e.stopPropagation()}>
        <header>
          <span className="cl-ico">
            <BrushCleaning size={18} />
          </span>
          <div className="cl-title">
            <h2>{t('Empty the loops')}</h2>
            <p>{t('What they kept is erased. The clips already made stay in Clips.')}</p>
          </div>
          <button type="button" className="icon-btn ghost" title={t('Close')} onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <Segmented
          className="cl-modes"
          value={mode}
          onChange={change}
          options={[
            { value: 'stopped', label: `${t('Stopped ones')} · ${stopped}` },
            { value: 'all', label: `${t('All loops')} · ${loops.length}` },
            { value: 'one', label: t('One source') },
          ]}
        />
        {loops.length === 0 ? (
          <p className="cl-empty">{t('No loop holds anything.')}</p>
        ) : (
          <div className="cl-list" role={mode === 'one' ? 'radiogroup' : 'group'}>
            <div className="cl-row head">
              <span />
              <span />
              <span>{t('Source')}</span>
              <span>{t('State')}</span>
              <span className="num">{t('Kept')}</span>
              <span className="num">{t('Size')}</span>
            </div>
            {loops.map((r) => {
              const st = status[r.id];
              const on = sel.has(r.id);
              const rec = recording(r);
              return (
                <button key={r.id} type="button" role={mode === 'one' ? 'radio' : 'checkbox'} aria-checked={on} className={`cl-row ${on ? 'on' : ''}`} onClick={() => toggle(r.id)}>
                  <span className={`cl-cb ${mode === 'one' ? 'radio' : ''}`}>{on && <Check size={12} strokeWidth={3} />}</span>
                  <img className="cl-rowpic" src={`/api/recorders/${r.id}/thumb.jpg`} alt="" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />
                  <span className="cl-name">{r.name}</span>
                  <span>
                    {rec ? (
                      <span className="cl-st rec">
                        <i /> REC
                      </span>
                    ) : (
                      <span className="cl-st">
                        <i /> {t('Stopped')}
                      </span>
                    )}
                  </span>
                  <span className="num">{st?.oldest != null ? span((rec ? now : (st.newest ?? now)) - st.oldest) : '—'}</span>
                  <span className="num">
                    <b>{fmtBytes(st?.bytes ?? 0)}</b>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {chosen.some(recording) && (
          <p className="cl-note">
            <Info size={15} /> {t('The sources in REC go on recording: their loop starts again from now.')}
          </p>
        )}
        <footer>
          <span className="cl-sum">
            {t('Frees')} <b>{fmtBytes(freed)}</b>
          </span>
          <div className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="button" className="btn danger-solid" disabled={busy || chosen.length === 0} onClick={() => void run()}>
            <BrushCleaning size={14} /> {chosen.length === 1 ? t('Empty the loop of “{name}”', { name: chosen[0].name }) : t('Empty {n} loops', { n: chosen.length })}
          </button>
        </footer>
      </div>
    </div>
  );
}
