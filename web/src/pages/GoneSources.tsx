// Control Room › Sources absentes (qui peut supprimer un enregistreur) : les enregistreurs dont la source n'est plus
// dans le Core (coupée ou retirée là-bas). Montrés nulle part ailleurs : ici on les arrête ou on
// les supprime (leur boucle avec eux ; leurs extraits restent).
import { useState } from 'react';
import { Square, Trash2, Unplug, X } from 'lucide-react';
import { api } from '../store';
import { t } from '../i18n';
import { confirmDialog } from '../ui/dialogs';
import { showError } from '../ui/serverError';
import { sameNames, type SpaceRec } from '../ui/RecLoop';
import { fmtBytes } from './ClearLoops';

export function GoneSources({ recorders, mayStop, onChanged, onClose }: { recorders: SpaceRec[]; mayStop: (r: SpaceRec) => boolean; onChanged: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState('');
  const gone = recorders.filter((r) => r.gone).sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.bytes - a.bytes || a.name.localeCompare(b.name));
  const twice = sameNames(recorders.map((r) => r.name));
  const act = async (r: SpaceRec, del: boolean) => {
    if (del && !(await confirmDialog({ title: t('Delete “{name}”?', { name: r.name }), message: t('Its loop is erased. Its clips stay.'), confirm: t('Delete'), danger: true }))) return;
    setBusy(r.id);
    try {
      if (del) await api('DELETE', `/api/recorders/${r.id}`);
      else await api('POST', `/api/recorders/${r.id}/recording`, { mode: 'off' });
    } catch (e) {
      showError(e);
    }
    setBusy('');
    onChanged();
  };
  return (
    <div className="modal-back" onPointerDown={onClose}>
      <div className="modal wide cl-modal" role="dialog" aria-label={t('Missing sources')} onPointerDown={(e) => e.stopPropagation()}>
        <header>
          <span className="cl-ico gs-ico">
            <Unplug size={18} />
          </span>
          <div className="cl-title">
            <h2>{t('Missing sources')}</h2>
          </div>
          <button type="button" className="icon-btn ghost" title={t('Close')} onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        {gone.length === 0 ? (
          <p className="cl-empty">—</p>
        ) : (
          <div className="cl-list">
            <div className="cl-row gs-row head">
              <span>{t('Source')}</span>
              <span>{t('State')}</span>
              <span className="num">{t('Loop')}</span>
              <span className="num">{t('Size')}</span>
              <span />
            </div>
            {gone.map((r) => (
              <div key={r.id} className="cl-row gs-row">
                <span className="cl-name">
                  {r.name}
                  {twice.has(r.name) && <small className="dup-tag">{t('Same name')}</small>}
                </span>
                <span>
                  {r.enabled ? (
                    <span className="cl-st rec">
                      <i /> REC
                    </span>
                  ) : (
                    <span className="cl-st">
                      <i /> {t('Stopped')}
                    </span>
                  )}
                </span>
                <span className="num">{r.loopHours} h</span>
                <span className="num">
                  <b>{fmtBytes(r.bytes)}</b>
                </span>
                <span className="gs-acts">
                  {r.enabled && mayStop(r) && (
                    <button type="button" className="btn small" disabled={!!busy} onClick={() => void act(r, false)}>
                      <Square size={12} /> {t('Stop')}
                    </button>
                  )}
                  <button type="button" className="icon-btn ghost danger" title={t('Delete')} disabled={!!busy} onClick={() => void act(r, true)}>
                    <Trash2 size={15} />
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
