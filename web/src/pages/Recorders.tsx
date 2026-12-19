import { Fragment, useEffect, useState } from 'react';
import { Ellipsis, ImagePlus, Plus, X } from 'lucide-react';
import { api, coreInputUrl, useApp } from '../store';
import { lang, locale, t, tn } from '../i18n';
import { bitrate, clock, formatName, scanFormat } from '../tc';
import { Dropdown } from '../ui/Dropdown';
import { NumberField, Segmented } from '../ui/fields';
import { Field } from '../settings/ui';
import { InfoTip } from '../ui/InfoTip';
import type { Protocol, Recorder, RecorderStatus } from '../types';
import { MASKED } from '../streams';
import { explainGuard } from '../ui/guard';
import { showError } from '../ui/serverError';
import { gb, loopBytes, type Space } from '../ui/RecLoop';
import { coreLabel, kindLabel, loadCoreSources, useCoreSources } from '../coreSources';

// SDI, ST 2110, NDI and network streams (SRT, RTMP, UDP, HLS…) are received by Strata Core:
// a recorder records one of its sources.
const PROTOCOLS: { value: Protocol; label: string; detail: string }[] = [
  { value: 'core', label: 'Source of the Core', detail: 'SDI · ST 2110 · NDI · SRT · RTMP · HLS' },
  { value: 'web', label: 'YouTube', detail: 'youtube.com' },
  { value: 'pattern', label: 'Test pattern', detail: 'lip sync' },
  { value: 'page', label: 'Web page', detail: 'browser' },
];
/** A web page's formats (as the server films them). */
export const PAGE_FORMATS = ['1080p25', '1080p50', '1080p2997', '1080p5994', '720p50', '720p5994'];
/** What changes as a source becomes another kind: each kind's defaults, what can be kept kept. */
function switchTo(c: Recorder, v: Protocol): Partial<Recorder> {
  return { protocol: v as Protocol, ...(v === 'web' ? { mode: 'caller' as const, url: c.url.startsWith('http') ? c.url : '' } : {}), ...(v === 'core' ? { mode: 'caller' as const, url: c.protocol === 'core' ? c.url : '', bitrate: c.bitrate >= 5 && c.bitrate <= 200 ? c.bitrate : 25 } : {}), ...(v === 'pattern' ? { pattern: c.pattern || 'smpte', videoMode: PATTERN_FORMATS.includes(c.videoMode ?? '') ? c.videoMode : '1080i50', bitrate: c.bitrate >= 1 && c.bitrate <= 200 ? c.bitrate : 8 } : {}), ...(v === 'page' ? { ...PAGE_PRESET, videoMode: PAGE_FORMATS.includes(c.videoMode ?? '') ? c.videoMode : '1080p25', bitrate: c.bitrate >= 1 && c.bitrate <= 50 ? c.bitrate : 6 } : {}), ...(c.protocol === 'core' && v !== 'core' ? { url: '' } : {}) };
}
/** A new web page source, as made by « Add a web source ». */
const PAGE_PRESET: Partial<Recorder> = { protocol: 'page', mode: 'caller', url: '', videoMode: '1080p25', bitrate: 6, audioChannels: 2 };

/** The test pattern: its styles and its formats (as the server makes them). */
const PATTERNS: { value: string; label: string }[] = [
  { value: 'smpte', label: 'SMPTE HD bars' },
  { value: 'ebu', label: 'EBU 75 % bars' },
  { value: 'animated', label: 'Animated' },
  { value: 'lipsync', label: 'Lip sync (timecode)' },
];
const PATTERN_FORMATS = ['2160p50', '2160p25', '1080p50', '1080p25', '1080i50', '1080p5994', '1080p2997', '1080i5994', '720p50', '720p5994', '576i50', '480i5994'];

/** The platform of a web page, from its address (the server says the same). */
export function platformOf(url: string): string {
  const host = (url.split('://')[1] ?? url).split(/[/?#]/)[0].toLowerCase();
  const is = (d: string) => host === d || host.endsWith(`.${d}`);
  if (is('youtube.com') || is('youtu.be')) return 'youtube';
  if (is('facebook.com') || is('fb.watch') || is('fb.com')) return 'facebook';
  if (is('instagram.com')) return 'instagram';
  if (is('x.com') || is('twitter.com')) return 'x';
  if (is('linkedin.com')) return 'linkedin';
  return 'web';
}
const CODECS: Record<string, string> = { h264: 'H.264', hevc: 'HEVC', mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4', prores: 'ProRes', dnxhd: 'DNxHD' };

/** Where the source sends or what we pull, as shown to people. */
export function sourceAddress(r: Recorder): string {
  if (r.protocol === 'core') return `Core · ${coreLabel(r.url)}`;
  if (r.protocol === 'pattern') return `${t(PATTERNS.find((p) => p.value === r.pattern)?.label ?? 'Test pattern')} · ${formatName(r.videoMode ?? '1080i50', lang() === 'fr')}`;
  if (r.protocol === 'page') return `${t('Browser')} · ${formatName(r.videoMode ?? '1080p25', lang() === 'fr')}${(r.audioChannels ?? 2) > 0 ? ` · ${t('sound')}` : ''}`;
  return r.url;
}

/** The list again, after an action (the live event may have been missed). */
async function reloadRecorders() {
  try {
    useApp.setState({ allRecorders: await api<Recorder[]>('GET', '/api/recorders') });
  } catch {
    /* the live events will tell */
  }
}



/** Changes every `ms`: for images that refresh. */
function useTick(ms: number) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const i = setInterval(() => setN((x) => x + 1), ms);
    return () => clearInterval(i);
  }, [ms]);
  return n;
}

const STATE_LABEL: Record<string, string> = { recording: 'Recording', nosignal: 'No signal', starting: 'Connecting…', off: 'Stopped', error: 'Error', waiting: 'Programmed' };
const blank: Recorder = { id: '', name: '', protocol: 'core', url: '', mode: 'caller', port: 0, path: '', latency: 500, passphrase: '', iface: '', loopHours: 24, bitrate: 25, enabled: false };

export function RecorderModal({ rec, from, preset, onClose }: { rec: Recorder | null; from?: Recorder; preset?: Partial<Recorder>; onClose: () => void }) {
  const status = useApp((s) => s.status);
  const [space, setSpace] = useState<Space | null>(null);
  useEffect(() => {
    api<Space>('GET', '/api/storage').then(setSpace, () => setSpace(null));
  }, []);
  const [c, setC] = useState<Recorder>(() => {
    if (rec) return rec;
    if (from) {
      // The copy keeps every setting (the cookies are copied by the server).
      const measured = (status[from.id]?.measured ?? 0) / 1e6;
      return { ...from, id: '', enabled: false, name: t('{name} (copy)', { name: from.name }), bitrate: from.protocol === 'core' ? from.bitrate : Math.round(measured * 10) / 10 || from.bitrate };
    }
    return { ...blank, ...preset };
  });
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Recorder>) => setC((x) => ({ ...x, ...patch }));
  const placeholder = PLACEHOLDERS[c.protocol];
  const web = c.protocol === 'web';
  // Another source (or a new recorder): tried before it is saved.
  const probe = useProbe(cleaned(c), !sameSource(rec, c) && triable(cleaned(c)));
  const importCookies = (file: File | undefined) => {
    if (!file) return;
    void file.text().then((text) => set({ cookies: text }));
  };

  // The loop's space: reserved from the bitrate (the measured one if higher), against what the disk gives the loops.
  // The bitrate measured (else the one of former settings, else 8 Mb/s, as the server).
  const measured = rec ? (status[rec.id]?.measured ?? 0) / 1e6 : 0;
  const need = c.enabled ? loopBytes(space?.recorders.find((r) => r.id === rec?.id)?.mbps ?? (measured || c.bitrate), c.loopHours) : 0;
  const others = space ? space.recorders.filter((r) => r.reserves && r.id !== rec?.id).reduce((a, r) => a + r.need, 0) : 0;
  const left = space?.capacity != null ? Math.max(0, space.capacity - others) : null;
  const tooBig = left !== null && need > left;

  // The logo: a file dropped or chosen, an address, or removed; sent once the recorder is saved.
  const [logo, setLogo] = useState<LogoChange>(null);
  const save = async () => {
    setBusy(true);
    try {
      let id = rec?.id ?? '';
      const sent = cleaned(c);
      if (rec) await api('PUT', `/api/recorders/${rec.id}`, sent);
      else id = (await api<{ id: string }>('POST', from ? `/api/recorders?copyOf=${encodeURIComponent(from.id)}` : '/api/recorders', sent)).id;
      if (logo && id) {
        try {
          if (logo.file) await api('PUT', `/api/recorders/${id}/logo`, logo.file);
          else if (logo.url) await api('POST', `/api/recorders/${id}/logo/url`, { url: logo.url });
          else if (logo.remove) await api('DELETE', `/api/recorders/${id}/logo`);
        } catch (e) {
          showError(e);
        }
      }
      onClose();
    } catch (e) {
      if (!explainGuard(e)) showError(e);
    } finally {
      setBusy(false);
      void reloadRecorders();
    }
  };

  return (
    <div className="modal-back" onPointerDown={onClose}>
      <form className="modal xwide sc-rm" onPointerDown={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <header>
          <h2>{rec ? `${t('Recording settings')} · ${rec.name}` : from ? t('Duplicate {name}', { name: from.name }) : t('New recorder')}</h2>
          <button type="button" className="icon-btn ghost" title={t('Close')} onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="sc-rm-body">
        <div className="sc-rm-form set-grid two">
          {/* A source of the Core: its name is the Core's (taken again as it changes there). */}
          {c.protocol !== 'core' && (
            <Field label={t('Name')} hint={space?.recorders.some((r) => r.id !== rec?.id && r.name === c.name.trim()) ? <span className="sc-warn-text">{t('Same name')}</span> : undefined}>
              <input value={c.name} autoFocus onChange={(e) => set({ name: e.target.value })} />
            </Field>
          )}
          {c.protocol !== 'core' && (
            <Field label={t('Source')} group>
              <Dropdown value={c.protocol} disabled options={PROTOCOLS.map((p) => ({ value: p.value, label: t(p.label), detail: t(p.detail) }))} onChange={(v) => set(switchTo(c, v as Protocol))} />
            </Field>
          )}
          {c.protocol === 'core' ? (
            <CoreFields c={c} set={set} />
          ) : c.protocol === 'page' ? (
            <>
              <Field label={t('Format')}>
                <Dropdown value={c.videoMode ?? '1080p25'} options={PAGE_FORMATS.map((f) => ({ value: f, label: formatName(f, lang() === 'fr') }))} onChange={(v) => set({ videoMode: v })} />
              </Field>
              <Field label={t('Sound of the page')} group>
                <Segmented value={(c.audioChannels ?? 2) > 0 ? 'on' : 'off'} options={[{ value: 'on', label: t('Recorded') }, { value: 'off', label: t('Silent') }]} onChange={(v) => set({ audioChannels: v === 'on' ? 2 : 0 })} />
              </Field>
              <RateField c={c} set={set} />
              <Field label={t('Recording bitrate')}>
                <NumberField value={c.bitrate} min={1} max={50} step={1} suffix="Mb/s" onChange={(v) => set({ bitrate: v })} />
              </Field>
            </>
          ) : c.protocol === 'pattern' ? (
            <>
              <Field label={t('Pattern')} group>
                <Segmented value={c.pattern || 'smpte'} options={PATTERNS.map((p) => ({ value: p.value, label: t(p.label) }))} onChange={(v) => set({ pattern: v })} />
              </Field>
              <Field label={t('Format')}>
                <Dropdown value={c.videoMode ?? '1080i50'} options={PATTERN_FORMATS.map((f) => ({ value: f, label: formatName(f, lang() === 'fr') }))} onChange={(v) => set({ videoMode: v })} />
              </Field>
              <RateField c={c} set={set} />
              <Field label={t('Recording bitrate')} hint={t('A flash and a beep together once a second (lip sync), something moving, a clock to the frame, the name and the logo of the source.')}>
                <NumberField value={c.bitrate} min={1} max={200} step={1} suffix="Mb/s" onChange={(v) => set({ bitrate: v })} />
              </Field>
            </>
          ) : (
            <Field label={t('Address of the live')} hint={web && c.url.startsWith('http') && platformOf(c.url) !== 'youtube' ? <span className="sc-warn-text">{t('Only YouTube lives are recorded.')}</span> : undefined}>
              <input value={c.url} placeholder={placeholder} spellCheck={false} onChange={(e) => set({ url: e.target.value })} />
            </Field>
          )}
          {web && (
            <Field
              className="span2"
              group
              label={
                <>
                  {t('Cookies of a signed-in account')}
                  <InfoTip text={t('When YouTube asks to check this server is not a bot, or for lives that need an account. In a private window of a browser, sign in to YouTube (an account made for this), export its cookies.txt (extension “Get cookies.txt LOCALLY”), close the window and import the file here.')} />
                </>
              }
              hint={c.cookies === MASKED ? t('Cookies saved: they stay until you import others or remove them.') : t('Optional. The page is read without an account if empty.')}
            >
              <div className="sc-cookies">
                {c.cookies === MASKED ? (
                  <span className="sc-cookies-set">{t('Cookies saved')}</span>
                ) : (
                  <textarea rows={3} value={c.cookies ?? ''} spellCheck={false} placeholder="# Netscape HTTP Cookie File" onChange={(e) => set({ cookies: e.target.value })} />
                )}
                <div className="sc-cookies-btns">
                  <label className="btn small">
                    {t('Import cookies.txt')}
                    <input type="file" accept=".txt,text/plain" hidden onChange={(e) => importCookies(e.target.files?.[0])} />
                  </label>
                  {!!c.cookies && (
                    <button type="button" className="btn small ghost" onClick={() => set({ cookies: '' })}>
                      {t('Remove')}
                    </button>
                  )}
                </div>
              </div>
            </Field>
          )}
          {c.protocol !== 'pattern' && (
            <Field label={t('Loop')} hint={t('What it keeps when it records all the time: the oldest is deleted as it goes.')}>
              <NumberField value={c.loopHours} min={1} max={720} step={1} suffix="h" onChange={(v) => set({ loopHours: Math.round(v) })} />
            </Field>
          )}
          <LogoField rec={rec} change={logo} onChange={setLogo} />
        </div>
        <aside className="sc-rm-side">
          <RecorderSide c={c} rec={rec} st={rec ? status[rec.id] : undefined} probe={probe} />
          {c.enabled && (
            <div className={`sc-space ${tooBig ? 'bad' : ''}`}>
              <span>{t('Reserved for the loop: {need}', { need: gb(need) })}</span>
              {left !== null && <span>{t('available for the loops: {left}', { left: gb(left) })}</span>}
              {tooBig && <strong>{t('Not enough space: a shorter loop or more disk.')}</strong>}
            </div>
          )}
        </aside>
        </div>
        <footer>
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !c.name.trim() || tooBig}>
            {rec ? (
              t('Save')
            ) : (
              <>
                <Plus size={14} /> {t('Create the recorder')}
              </>
            )}
          </button>
        </footer>
      </form>
    </div>
  );
}

/** A source of the Core: read here (chosen in the Core, Flux › Gestion des flux, a link to its
 * line), and, when the Core does not give it as it was sent, the bitrate it is encoded at here. */
function CoreFields({ c, set }: { c: Recorder; set: (patch: Partial<Recorder>) => void }) {
  const { list, reachable, mxl, error } = useCoreSources();
  useEffect(() => {
    void loadCoreSources();
    const i = setInterval(() => void loadCoreSources(), 5000);
    return () => clearInterval(i);
  }, []);
  const picked = list?.find((x) => x.key === c.url);
  return (
    <>
      <Field label={t('Source of the Core')} className="span2" hint={!reachable ? <span className="sc-warn-text">{t('The Core does not answer: {why}', { why: error })}</span> : undefined}>
        <span className="sc-flow">
          {c.id && <RecLogo id={c.id} />}
          <span className="sc-flow-name">{c.url ? (picked?.label ?? coreLabel(c.url)) : '—'}</span>
          {c.url && <span className={`sc-flow-dot${picked ? ' on' : ''}`} />}
          <a className="sc-flow-go" href={coreInputUrl(c.id)} target="_blank" rel="noopener" title={t('Flow management')} aria-label={t('Flow management')}>
            <Ellipsis size={14} />
          </a>
        </span>
      </Field>
      {picked?.relay ? (
        <p className="muted span2 sc-rm-note">{t('Recorded as the Core receives it: nothing is decoded or encoded again.')}</p>
      ) : (
        <>
          {!mxl && <p className="sc-warn-text span2">{t('MXL is not available on this server: its pictures cannot be read.')}</p>}
          <RateField c={c} set={set} />
          <Field label={t('Recording bitrate')} hint={t('Its pictures and sound are encoded here (H.264, AAC), each stereo pair a track.')}>
            <NumberField value={c.bitrate} min={5} max={200} step={1} suffix="Mb/s" onChange={(v) => set({ bitrate: v })} />
          </Field>
        </>
      )}
    </>
  );
}

/** A recorder's logo (none: nothing). */
function RecLogo({ id }: { id: string }) {
  const [ok, setOk] = useState(true);
  return ok ? <img className="sc-flow-logo" src={`/api/recorders/${id}/logo`} alt="" onError={() => setOk(false)} /> : null;
}

function RecorderThumb({ id }: { id: string }) {
  const n = useTick(3000);
  const [ok, setOk] = useState(true);
  // Tried again at each tick (the picture may come later).
  useEffect(() => setOk(true), [n]);
  return (
    <div className="sc-dlprev">
      <div className="sc-dlprev-pic">
        {ok ? <img src={`/api/recorders/${id}/thumb.jpg?n=${n}`} alt="" onError={() => setOk(false)} onLoad={() => setOk(true)} /> : <span className="muted">{t('No picture yet')}</span>}
      </div>
    </div>
  );
}

/** What a source carries, tried before its recorder is made (the server reads it a few seconds). */
interface Probe {
  still: string | null;
  video: { codec: string; width: number; height: number; fps: number; interlaced: boolean } | null;
  audio: number;
  epg: boolean;
  services: string[];
  /** HLS: the qualities its playlist offers (several, else none). */
  variants?: { uri: string; name: string; width: number; height: number; bandwidth: number; fps: number }[];
}

/** The settings being edited are those it records (its state, its picture are then its own). */
function sameSource(rec: Recorder | null, c: Recorder): boolean {
  if (!rec || rec.protocol !== c.protocol) return false;
  if (c.protocol === 'pattern') return rec.pattern === c.pattern && rec.videoMode === c.videoMode && rec.bitrate === c.bitrate && rec.name === c.name;
  if (c.protocol === 'page') return rec.videoMode === c.videoMode && rec.bitrate === c.bitrate && (rec.audioChannels ?? 2) === (c.audioChannels ?? 2);
  return rec.url === c.url;
}

/** How each source's address is written (shown in its field). */
const PLACEHOLDERS: Record<Protocol, string> = { core: '', web: 'https://www.youtube.com/watch?v=…', pattern: '', page: '' };

/** The address as written, made usable: no spaces around it. */
export function cleaned(c: Recorder): Recorder {
  // A source of the Core: its key as it is.
  if (c.protocol === 'core') return { ...c, url: c.url.trim() };
  // Spaces and invisible characters (pasted with it) are no part of an address.
  const url = c.url.replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, '');
  return { ...c, url };
}

function triable(c: Recorder): boolean {
  if (c.protocol === 'page') return false;
  if (c.protocol === 'pattern') return true;
  if (c.protocol === 'core') return c.url.trim().length > 0;
  return /^https?:\/\/\S+\.\S+/.test(c.url) && platformOf(c.url) === 'youtube';
}

/** Tries the source a moment after it is written (and again when asked). */
function useProbe(c: Recorder, on: boolean) {
  const [state, setState] = useState<{ busy: boolean; result: Probe | null; error: string }>({ busy: false, result: null, error: '' });
  const [again, setAgain] = useState(0);
  const key = on ? JSON.stringify([c.protocol, c.url, (c.cookies ?? '').length, c.pattern ?? '', c.videoMode ?? '', c.protocol === 'pattern' ? c.name : '', again]) : '';
  useEffect(() => {
    if (!key) return setState({ busy: false, result: null, error: '' });
    let dead = false;
    const timer = setTimeout(() => {
      setState((s) => ({ ...s, busy: true, error: '' }));
      api<Probe>('POST', '/api/recorders/probe', c).then(
        (result) => !dead && setState({ busy: false, result, error: '' }),
        (e) => !dead && setState({ busy: false, result: null, error: (e as Error).message || 'nothing received from this source' }),
      );
    }, again || c.protocol === 'pattern' ? 0 : 1200);
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, retry: () => setAgain((n) => n + 1) };
}

/** The right side of the recorder's window: what it receives, its technical details, its programme guide. */
function RecorderSide({ c, rec, st, probe }: { c: Recorder; rec: Recorder | null; st?: RecorderStatus; probe: ReturnType<typeof useProbe> }) {
  const timezone = useApp((s) => s.timezone);
  const fr = lang() === 'fr';
  const core = useCoreSources((s) => s.list?.find((x) => x.key === c.url));
  // A network stream the Core gives as it was sent: recorded as it is.
  const asSent = c.protocol === 'core' && !!core?.relay;
  // The settings being edited are what it records: its state only while they are unchanged.
  const unchanged = sameSource(rec, c);
  const media = st && unchanged ? st.media : null;
  const tried = probe.result;
  const rows: [string, string][] = [];
  if (c.protocol === 'pattern' || c.protocol === 'page' || (c.protocol === 'core' && !asSent)) {
    rows.push([t('Source'), sourceAddress(c) || '—']);
    if (core) rows.push([t('Kind'), kindLabel(core.kind)]);
    rows.push([t('Recording bitrate'), `${c.bitrate} Mb/s · ${c.cbr ? 'CBR' : 'VBR'} · H.264 / AAC`]);
  } else {
    rows.push([t('Source'), sourceAddress(c) || '—']);
    if (asSent) rows.push([t('Recording'), t('As sent (MPEG-TS)')]);
  }
  if (media) {
    rows.push([t('Video'), [CODECS[media.codec] ?? media.codec.toUpperCase(), `${media.width}×${media.height}`, formatName(scanFormat(media), fr)].filter(Boolean).join(' · ')]);
    rows.push([t('Audio'), tn(media.audioTracks, '{n} track', '{n} tracks')]);
  } else if (tried) {
    const v = tried.video;
    if (v) {
      // As the formats are named elsewhere ("1080i50", "720p5994").
      const r = v.interlaced ? v.fps * 2 : v.fps;
      const name = v.fps && v.height ? `${v.height}${v.interlaced ? 'i' : 'p'}${Math.abs(r - Math.round(r)) < 0.01 ? Math.round(r) : Math.round(r * 100)}` : '';
      rows.push([t('Video'), [CODECS[v.codec] ?? v.codec.toUpperCase(), v.width ? `${v.width}×${v.height}` : '', name ? formatName(name, fr) : ''].filter(Boolean).join(' · ')]);
    } else rows.push([t('Video'), t('None')]);
    rows.push([t('Audio'), tn(tried.audio, '{n} track', '{n} tracks')]);
    if (tried.services.length) rows.push([t('Service'), tried.services.join(', ')]);
  }
  if (st && rec) {
    rows.push([t('State'), t(STATE_LABEL[st.state] ?? 'Stopped')]);
    if (st.state === 'recording' && st.bitrate) rows.push([t('Bitrate received'), bitrate(st.bitrate, locale())]);
  }
  // A network stream of the Core: the Core reads its guide (now and next), recorded or not.
  const ts = asSent || (c.protocol === 'core' && c.url.startsWith('stream-in/'));
  const prog = (p: { name: string; start: number; end: number }) => `${clock(p.start, timezone).slice(0, 5)}–${clock(p.end, timezone).slice(0, 5)} ${p.name}`;
  return (
    <>
      {/* A web page: no picture to try, no programme guide (it is seen and piloted in the Streamer). */}
      {c.protocol !== 'page' && (
      <section className="sc-rm-sec">
        <h3>{t('Preview')}</h3>
        {unchanged && rec ? (
          <RecorderThumb id={rec.id} />
        ) : (
          <div className="sc-dlprev">
            <div className="sc-dlprev-pic">
              {tried?.still ? (
                <img src={tried.still} alt="" />
              ) : (
                <span className={`sc-rm-note ${probe.error ? 'sc-warn-text' : 'muted'}`}>
                  {c.protocol === 'pattern'
                    ? probe.error
                      ? t(probe.error)
                      : ''
                    : probe.busy
                      ? c.protocol === 'web'
                        ? t('Reading the page and the live…')
                        : t('Trying the source…')
                      : probe.error
                        ? t(probe.error)
                        : tried
                          ? t('This source has no picture.')
                          : c.protocol === 'core'
                            ? ''
                            : c.url.trim() && !triable(cleaned(c))
                              ? t('Incomplete address: it is written as {example}.', { example: PLACEHOLDERS[c.protocol] })
                              : t('Write the address of the source: it is tried at once.')}
                </span>
              )}
              {tried?.still && <span className="sc-dlprev-live">{t('Preview')}</span>}
            </div>
            {c.protocol !== 'pattern' && triable(cleaned(c)) && (
              <span className={`sc-dlprev-state ${tried ? 'on' : ''}`}>
                {probe.busy ? t('Trying the source…') : tried ? t('The source answers') : probe.error ? t('The source does not answer') : ''}
                <button type="button" className="linklike" disabled={probe.busy} onClick={probe.retry} style={{ marginLeft: 8 }}>
                  {t('Try again')}
                </button>
              </span>
            )}
          </div>
        )}
      </section>
      )}
      <section className="sc-rm-sec">
        <h3>{t('Technical')}</h3>
        <dl className="sc-rm-info">
          {rows.map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </Fragment>
          ))}
        </dl>
      </section>
      {c.protocol !== 'page' && (
      <section className="sc-rm-sec">
        <h3>{t('Programme guide (EPG)')}</h3>
        {st?.onAir ? (
          <dl className="sc-rm-info">
            <dt>{t('On air')}</dt>
            <dd>{prog(st.onAir)}</dd>
            {st.next && (
              <>
                <dt>{t('Next')}</dt>
                <dd>{prog(st.next)}</dd>
              </>
            )}
          </dl>
        ) : (
          <p className="muted sc-rm-note">
            {!ts
              ? t('This kind of source carries no programme guide.')
              : c.protocol === 'core'
                ? t('No programme guide in this stream (yet).')
              : tried
                ? tried.epg
                  ? t('The stream carries a programme guide: it is read once recording.')
                  : t('The stream carries no programme guide.')
                : rec
                  ? t('This source sends no programme guide (yet).')
                  : t('Read from the stream once it is recorded (a network stream recorded as sent).')}
          </p>
        )}
      </section>
      )}
    </>
  );
}

/** A logo to send with the recorder: a file, an address, or none any more. */
type LogoChange = { file?: File; url?: string; remove?: boolean } | null;

/** The recorder's logo: dropped or chosen (PNG, JPEG, WebP, GIF, SVG, 2 MB), or from an address. */
function LogoField({ rec, change, onChange }: { rec: Recorder | null; change: LogoChange; onChange: (c: LogoChange) => void }) {
  const toast = useApp((s) => s.toast);
  const [over, setOver] = useState(false);
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!change?.file) return setPreview(null);
    const u = URL.createObjectURL(change.file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [change]);
  const take = (f: File | undefined) => {
    if (!f) return;
    if (!/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(f.type)) return toast(t('the logo is a PNG, JPEG, WebP, GIF or SVG image'), 'error');
    if (f.size > 2 << 20) return toast(t('the logo is 2 MB at most'), 'error');
    onChange({ file: f });
  };
  const shown = change?.remove ? null : change?.file ? preview : change?.url ? change.url : rec?.logo ? `/api/recorders/${rec.id}/logo?v=${rec.logo}` : null;
  return (
    <Field label={t('Logo')} group className="span2" hint={t('PNG, JPEG, WebP, GIF or SVG, 2 MB at most. Shown with the recorder’s name.')}>
      <div className="sc-logo-field">
        <label
          className={`sc-logo-drop ${over ? 'over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) return take(f);
            // An image dragged from another page: its address.
            const u = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
            if (/^https?:\/\//.test(u)) onChange({ url: u.trim() });
          }}
        >
          {shown ? <img src={shown} alt="" /> : <ImagePlus size={22} />}
          <span>{shown ? t('Drop another image, or click to choose one') : t('Drop an image here, or click to choose one')}</span>
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" hidden onChange={(e) => take(e.target.files?.[0])} />
        </label>
        <div className="sc-logo-url">
          <input value={url} placeholder={t('or the address of an image (https://…)')} spellCheck={false} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
          <button type="button" className="btn small" disabled={!/^https?:\/\/./.test(url.trim())} onClick={() => onChange({ url: url.trim() })}>
            {t('Use it')}
          </button>
          {shown && (
            <button type="button" className="btn small ghost" onClick={() => onChange(rec?.logo ? { remove: true } : null)}>
              {t('Remove')}
            </button>
          )}
        </div>
      </div>
    </Field>
  );
}

/** For a source the server encodes: a variable rate (the quality kept, the bitrate a ceiling) or a constant one. */
function RateField({ c, set }: { c: Pick<Recorder, 'cbr'>; set: (p: Partial<Recorder>) => void }) {
  return (
    <Field label={t('Rate')} group>
      <Segmented
        value={c.cbr ? 'cbr' : 'vbr'}
        options={[
          { value: 'vbr', label: t('Variable (VBR)') },
          { value: 'cbr', label: t('Constant (CBR)') },
        ]}
        onChange={(v) => set({ cbr: v === 'cbr' })}
      />
    </Field>
  );
}
