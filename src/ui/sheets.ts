import { h, sheet, toast, confirmDialog, prompt, slider, fmtBytes } from './dom';
import { store } from '../store';
import { db } from '../lib/db';
import { TRACK_COLORS } from '../lib/types';
import { songEnd } from '../lib/regions';
import { formatTime } from '../lib/timing';
import { aacMime, aacMimeKnown } from '../audio/engine';
import { wake } from './wake';

// ---------- Latency settings ----------
export interface LatencySettings { calMs: number | null; manualMs: number }
export async function loadLatency(): Promise<LatencySettings> {
  return (await db.getKV<LatencySettings>('latency')) ?? { calMs: null, manualMs: 0 };
}
export async function saveLatency(l: LatencySettings) {
  await db.setKV('latency', l);
  store.engine.latency = ((l.calMs ?? 0) + l.manualMs) / 1000;
}

// ---------- Export ----------
export async function openExport() {
  const mime = await aacMime(await store.engine.init());
  if (!mime && !store.song!.exportMono) store.update((x) => ({ ...x, exportMono: true }));
  const s = store.song!;
  const est = h('p', { class: 'hint' });
  const refresh = () => {
    const cur = store.song!;
    const len = songEnd(cur);
    const mbPerMin = mime ? (cur.exportMono ? 0.48 : 0.96) : cur.exportMono ? 5.3 : 10.6;
    est.textContent = `About ${fmtBytes((len / 60) * mbPerMin * 1024 * 1024)}${cur.exportTrim ? ' or less' : ''}. ` +
      (mime ? `Takes about ${formatTime(len)} — keep the app open while exporting.` : 'Exports in a few seconds.');
  };
  const check = (label: string, key: 'exportTrim' | 'exportMono', hint: string) =>
    h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: s[key], onchange: (e: Event) => { store.update((x) => ({ ...x, [key]: (e.target as HTMLInputElement).checked })); refresh(); } }),
      h('span', {}, label, h('small', {}, hint)));
  const bar = h('div', { class: 'progress' }, h('div', {}));
  const phase = h('p', { class: 'hint' });
  const go = h('button', { class: 'primary big' }, 'Export');
  const cancel = h('button', { class: 'big', hidden: true }, 'Cancel');
  let ac: AbortController | null = null;

  go.onclick = async () => {
    ac = new AbortController();
    go.hidden = true;
    cancel.hidden = false;
    bar.style.visibility = 'visible';
    const onHide = () => document.hidden && ac?.abort();
    document.addEventListener('visibilitychange', onHide);
    await wake.on();
    try {
      const songs = await db.listSongs();
      const dup = songs.filter((x) => x.name === store.song!.name).length;
      const { blob, filename } = await store.exportMix((f, p) => {
        (bar.firstChild as HTMLElement).style.width = `${f * 100}%`;
        phase.textContent = p;
      }, ac.signal, dup);
      download(blob, filename);
      toast(`Saved ${filename} (${fmtBytes(blob.size)})`);
      ui.close();
    } catch (e) {
      const msg = (e as Error).name === 'AbortError'
        ? document.hidden ? 'Export cancelled because the app was closed.' : 'Export cancelled.'
        : `Export failed: ${(e as Error).message}`;
      toast(msg);
      go.hidden = false;
      cancel.hidden = true;
      bar.style.visibility = 'hidden';
      phase.textContent = '';
    } finally {
      document.removeEventListener('visibilitychange', onHide);
      wake.off();
    }
  };
  cancel.onclick = () => ac?.abort();

  const body = h('div', { class: 'export' },
    h('p', {}, mime ? 'Format: AAC (.m4a) — plays on any phone or computer.' : 'Format: WAV — this browser can\'t make AAC. Mono is recommended to keep the file small.'),
    check('Trim silence', 'exportTrim', 'Cut quiet audio at the end'),
    check('Mono', 'exportMono', 'Half the file size'),
    est, bar, phase, h('div', { class: 'row end' }, cancel, go));
  bar.style.visibility = 'hidden';
  refresh();
  const ui = sheet('Export mix', body, { onClose: () => ac?.abort() });
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---------- Track options ----------
export function openTrackOptions(i: number) {
  const t = store.song!.tracks[i];
  const nudgeVal = h('span', {}, `${t.nudgeMs} ms`);
  const body = h('div', { class: 'track-opts' },
    h('div', { class: 'row' },
      h('button', { onclick: async () => {
        const n = await prompt('Track name', store.song!.tracks[i].name, 12);
        if (n) store.update((s) => ({ ...s, tracks: s.tracks.map((x, k) => (k === i ? { ...x, name: n } : x)) }));
      } }, 'Rename')),
    h('div', { class: 'row swatches' }, TRACK_COLORS.map((c) =>
      h('button', { class: 'swatch', style: `background:${c}`, 'aria-label': `Color ${c}`, onclick: () =>
        store.update((s) => ({ ...s, tracks: s.tracks.map((x, k) => (k === i ? { ...x, color: c } : x)) })) }))),
    i > 0 && h('div', { class: 'nudge' },
      h('label', {}, 'Timing nudge ', nudgeVal),
      slider({ value: (t.nudgeMs + 50) / 100, label: 'Timing nudge', onInput: (v) => {
        const ms = Math.round(v * 100 - 50);
        nudgeVal.textContent = `${ms} ms`;
        store.update((s) => ({ ...s, tracks: s.tracks.map((x, k) => (k === i ? { ...x, nudgeMs: ms } : x)) }));
      }, onReset: () => {
        nudgeVal.textContent = '0 ms';
        store.update((s) => ({ ...s, tracks: s.tracks.map((x, k) => (k === i ? { ...x, nudgeMs: 0 } : x)) }));
      } }).el,
      h('small', {}, 'Moves this track earlier (−) or later (+). Double-tap to reset.')),
    h('div', { class: 'row' },
      h('button', { class: 'danger', onclick: async () => {
        if (await confirmDialog(i === 0 ? 'Reset the drum pattern to empty?' : `Clear all audio on ${t.name}?`, 'Clear', true)) {
          store.clearTrack(i);
          ui.close();
          toast(i === 0 ? 'Drum pattern cleared' : `${t.name} cleared`, { label: 'Undo', run: () => store.undo() });
        }
      } }, i === 0 ? 'Clear pattern' : 'Clear track'),
      h('button', { onclick: () => { ui.close(); openBounce(); } }, 'Bounce…')));
  const ui = sheet(t.name, body);
}

// ---------- Bounce ----------
export function openBounce() {
  const s = store.song!;
  const hasContent = (i: number) => (i === 0 ? s.pattern.steps.some((r) => r.some((v) => v)) : s.tracks[i].regions.length > 0);
  const sources = new Set<number>();
  let dest = -1;
  const destRow = h('div', { class: 'row' });
  const go = h('button', { class: 'primary', disabled: true }, 'Bounce');
  const renderDest = () => {
    destRow.replaceChildren(h('span', {}, 'Into: '), ...[1, 2, 3].map((i) => {
      const ok = sources.has(i) || !hasContent(i);
      if (!ok && dest === i) dest = -1;
      return h('label', { class: `radio${ok ? '' : ' disabled'}` },
        h('input', { type: 'radio', name: 'dest', disabled: !ok, checked: dest === i, onchange: () => { dest = i; renderDest(); } }),
        s.tracks[i].name);
    }));
    go.disabled = sources.size < 1 || dest < 0 || (sources.size === 1 && sources.has(dest));
  };
  const body = h('div', { class: 'bounce' },
    h('p', {}, 'Mix tracks down into one, freeing up the others. Uses current volume and mute settings.'),
    h('div', { class: 'row wrap' }, s.tracks.map((t, i) =>
      h('label', { class: `check inline${hasContent(i) ? '' : ' disabled'}` },
        h('input', { type: 'checkbox', disabled: !hasContent(i), onchange: (e: Event) => {
          (e.target as HTMLInputElement).checked ? sources.add(i) : sources.delete(i);
          renderDest();
        } }), t.name))),
    destRow,
    h('p', { class: 'hint' }, 'The bounce is mono, so pan settings are not kept. Bounced tracks are cleared. You can undo this.'),
    h('div', { class: 'row end' }, go));
  go.onclick = async () => {
    go.disabled = true;
    go.textContent = 'Bouncing…';
    await store.bounce(new Set(sources), dest);
    ui.close();
    toast('Bounce done', { label: 'Undo', run: () => store.undo() });
  };
  renderDest();
  const ui = sheet('Bounce tracks', body);
}

// ---------- Settings & calibration ----------
export async function openSettings() {
  const lat = await loadLatency();
  const status = h('p', {}, lat.calMs === null ? 'Not calibrated yet.' : `Calibrated: ${lat.calMs.toFixed(1)} ms`);
  const manualVal = h('span', {}, `${lat.manualMs} ms`);
  const calBtn = h('button', { class: 'primary' }, lat.calMs === null ? 'Calibrate' : 'Recalibrate');
  calBtn.onclick = async () => {
    calBtn.disabled = true;
    status.textContent = 'Listening… keep quiet for 3 seconds.';
    try {
      const r = await store.engine.calibrate();
      if (r.ok) {
        lat.calMs = r.latencyMs;
        await saveLatency(lat);
        status.textContent = `Calibrated: ${r.latencyMs.toFixed(1)} ms`;
        document.getElementById('b-device')?.remove();
      } else status.textContent = 'Couldn\'t get a steady reading. Turn the volume up, unplug headphones, and try again somewhere quieter.';
    } catch {
      status.textContent = 'Microphone not available.';
    }
    calBtn.disabled = false;
  };
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  const eng = store.engine;
  const toggleRow = (label: string, get: () => boolean, set: (v: boolean) => void) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: get(), onchange: (e: Event) => { set((e.target as HTMLInputElement).checked); store.emit(); } }), h('span', {}, label));
  const body = h('div', { class: 'settings' },
    h('h3', {}, 'Click'),
    toggleRow('Count-in (1 bar before recording)', () => eng.countIn, (v) => { eng.countIn = v; void db.setKV('countIn', v); }),
    toggleRow('Metronome during play and record (never exported)', () => eng.metronome, (v) => { eng.metronome = v; void db.setKV('metronome', v); }),
    h('h3', {}, 'Recording timing'),
    h('p', { class: 'hint' }, 'Calibration plays clicks through the speaker and listens with the mic. Use the phone speaker, not headphones.'),
    h('div', { class: 'row' }, calBtn), status,
    h('label', {}, 'Fine-tune ', manualVal),
    slider({ value: (lat.manualMs + 100) / 200, label: 'Fine-tune offset', onInput: async (v) => {
      lat.manualMs = Math.round(v * 200 - 100);
      manualVal.textContent = `${lat.manualMs} ms`;
      await saveLatency(lat);
    }, onReset: async () => { lat.manualMs = 0; manualVal.textContent = '0 ms'; await saveLatency(lat); } }).el,
    h('small', {}, 'If new recordings sound late, move this right; if early, move it left. Double-tap to reset.'),
    h('h3', {}, 'Storage'),
    h('p', {}, est ? `Using ${fmtBytes(est.usage ?? 0)} of ${fmtBytes(est.quota ?? 0)} available.` : 'Storage info unavailable.'),
    h('p', {}, persisted ? 'Storage is protected from automatic clearing.' : 'Storage is not protected yet — install the app to keep recordings safe.'),
    h('div', { class: 'row' }, h('button', { onclick: () => openInstallGuide() }, 'Install guide')),
    h('h3', {}, 'About'),
    h('p', { class: 'hint' }, `4-Track Voice Notes · ${aacMimeKnown() === undefined ? '' : aacMimeKnown() ? 'AAC export' : 'WAV export'} · ${store.engine.ctx ? store.engine.sampleRate + ' Hz' : ''}`));
  sheet('Settings', body);
}

// ---------- Install guide ----------
let deferredInstall: (Event & { prompt: () => Promise<void> }) | null = null;
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e as typeof deferredInstall;
});

export const isStandalone = () =>
  matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

export function openInstallGuide() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const body = h('div', { class: 'install' },
    isStandalone() ? h('p', {}, '✓ The app is installed.') : null,
    h('p', {}, 'Installing keeps your recordings safe: browsers can clear data from web pages that aren\'t installed.'),
    ios
      ? h('ol', {}, h('li', {}, 'Tap the Share button (□↑) in Safari.'), h('li', {}, 'Choose "Add to Home Screen".'), h('li', {}, 'Open 4-Track from your home screen.'))
      : h('ol', {}, h('li', {}, 'Open the browser menu (⋮).'), h('li', {}, 'Choose "Install app" or "Add to Home screen".')),
    deferredInstall && h('button', { class: 'primary', onclick: async () => { await deferredInstall?.prompt(); deferredInstall = null; ui.close(); } }, 'Install now'));
  const ui = sheet('Install 4-Track', body);
}
