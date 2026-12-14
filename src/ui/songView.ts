import { h, toast, banner, confirmDialog, prompt, slider, faderToDb, dbToFader, sheet } from './dom';
import { store } from '../store';
import { db } from '../lib/db';
import { songEnd, hasAudio, audioEnd } from '../lib/regions';
import { tempoLocked, changeSig } from '../lib/song';
import { barDur, clampBpm, formatBarBeat, formatTime, SIGS, stepDur, stepsPerBar } from '../lib/timing';
import type { TimeSig } from '../lib/types';
import { peakLevel } from '../audio/engine';
import { openDrumEditor } from './drumEditor';
import { openExport, openSettings, openTrackOptions, loadLatency, saveLatency } from './sheets';
import { wake } from './wake';

export const ui = { armed: -1, view: 'tape' as 'tape' | 'mixer', micDenied: false };

const RULER_H = 22;

export function songView(onBack: () => void): { el: HTMLElement; destroy: () => void } {
  const e = store.engine;
  let pps = 40; // pixels per second
  let scroll = 0; // seconds at left edge
  let raf = 0;
  let follow = true;

  // ---------- Top bar ----------
  const nameBtn = h('button', { class: 'song-name', onclick: async () => {
    const n = await prompt('Song name', store.song!.name);
    if (n) store.update((s) => ({ ...s, name: n }), true);
  } });
  const playBtn = h('button', { class: 'tbtn', 'aria-label': 'Play', onclick: () => togglePlay() }, '▶');
  const recBtn = h('button', { class: 'tbtn rec', 'aria-label': 'Record', onclick: () => toggleRecord() }, '●');
  const counterMain = h('span', { class: 'cmain' }, '1:1');
  const counterSub = h('span', { class: 'csub' }, '0:00');
  const bpmVal = h('button', { class: 'bpm', 'aria-label': 'Tempo', onclick: async () => {
    if (lockedMsg()) return;
    const v = await prompt('Tempo (BPM)', String(store.song!.bpm), 3);
    if (v && !isNaN(+v)) store.update((s) => ({ ...s, bpm: clampBpm(+v) }));
  } });
  const bpmStep = (d: number) => () => { if (!lockedMsg()) store.update((s) => ({ ...s, bpm: clampBpm(s.bpm + d) })); };
  const sigSel = h('select', { class: 'sig', 'aria-label': 'Time signature', onchange: async (ev: Event) => {
    const el = ev.target as HTMLSelectElement;
    const sig = el.value as TimeSig;
    if (await confirmDialog(`Switch to ${sig}? The drum pattern will be reset.`, 'Switch')) store.update((s) => changeSig(s, sig), true);
    else el.value = store.song!.sig;
  } }, SIGS.map((s) => h('option', { value: s }, s)));
  const lockIcon = h('button', { class: 'lock', 'aria-label': 'Tempo locked', onclick: () => lockedMsg() }, '🔒');
  const metroBtn = h('button', { class: 'tbtn toggle', 'aria-label': 'Metronome', onclick: () => { e.metronome = !e.metronome; void db.setKV('metronome', e.metronome); paintTop(); } }, '♩');
  const countBtn = h('button', { class: 'tbtn toggle mid-only', 'aria-label': 'Count-in', onclick: () => { e.countIn = !e.countIn; void db.setKV('countIn', e.countIn); paintTop(); } }, '1‥');
  const undoBtn = h('button', { class: 'tbtn mid-only', 'aria-label': 'Undo', onclick: () => { store.undo(); toast('Undone'); } }, '↶');
  const viewBtn = h('button', { class: 'tbtn', 'aria-label': 'Switch view', onclick: () => { ui.view = ui.view === 'tape' ? 'mixer' : 'tape'; showView(); } });
  const masterMeter = h('div', { class: 'meter v master wide-only', 'aria-label': 'Master level' }, h('div', {}));

  const top = h('div', { class: 'topbar' },
    h('button', { class: 'tbtn', 'aria-label': 'Songs', onclick: onBack }, '‹'),
    h('div', { class: 'transport' },
      h('button', { class: 'tbtn', 'aria-label': 'Back to start', onclick: () => { if (!e.capture) e.seek(0); follow = true; scroll = 0; } }, '⏮'),
      playBtn,
      h('button', { class: 'tbtn', 'aria-label': 'Stop', onclick: () => e.stop('user') }, '■'),
      recBtn),
    h('div', { class: 'counter' }, counterMain, counterSub),
    h('div', { class: 'tempo' }, lockIcon, h('button', { class: 'tbtn sm wide-only', 'aria-label': 'Slower', onclick: bpmStep(-1) }, '−'), bpmVal, h('button', { class: 'tbtn sm wide-only', 'aria-label': 'Faster', onclick: bpmStep(1) }, '+'), sigSel),
    metroBtn, countBtn, undoBtn, masterMeter, viewBtn,
    h('button', { class: 'tbtn accent', 'aria-label': 'Export', onclick: () => { if (e.playing) e.stop(); openExport(); } }, '⇪'),
    h('button', { class: 'tbtn', 'aria-label': 'Settings', onclick: () => openSettings() }, '⚙'));

  function lockedMsg(): boolean {
    if (!tempoLocked(store.song!)) return false;
    toast('Tempo is locked because audio has been recorded. Clear the audio tracks to change tempo.');
    return true;
  }

  // ---------- Tape view ----------
  const headers: { el: HTMLElement; name: HTMLElement; arm?: HTMLButtonElement; m: HTMLButtonElement; s: HTMLButtonElement; meter: HTMLElement }[] = [];
  const headerCol = h('div', { class: 'headers' }, h('div', { class: 'ruler-pad' }, nameBtn));
  const zoom = h('div', { class: 'zoom' },
    h('button', { class: 'tbtn sm', 'aria-label': 'Zoom out', onclick: () => { pps = Math.max(5, pps / 1.5); } }, '−'),
    h('button', { class: 'tbtn sm', 'aria-label': 'Zoom in', onclick: () => { pps = Math.min(400, pps * 1.5); } }, '+'));
  for (let i = 0; i < 4; i++) {
    const name = h('button', { class: 'tname', onclick: () => openTrackOptions(i) });
    const m = h('button', { class: 'ms', 'aria-label': 'Mute', onclick: () => toggle(i, 'mute') }, 'M');
    const s = h('button', { class: 'ms', 'aria-label': 'Solo', onclick: () => toggle(i, 'solo') }, 'S');
    const arm = i > 0 ? h('button', { class: 'ms arm', 'aria-label': 'Arm', onclick: () => setArm(ui.armed === i ? -1 : i) }, '●') : undefined;
    const meter = h('div', { class: 'meter hz' }, h('div', {}));
    const el = h('div', { class: 'lane-head' }, h('div', { class: 'row' }, name, h('button', { class: 'more', 'aria-label': 'Track options', onclick: () => openTrackOptions(i) }, '⋯')),
      h('div', { class: 'row' }, arm ?? h('span', { class: 'ms-pad' }), m, s), meter);
    headers.push({ el, name, arm, m, s, meter });
    headerCol.append(el);
  }
  const canvas = h('canvas', { class: 'timeline' });
  const tape = h('div', { class: 'tape' }, headerCol, h('div', { class: 'canvas-wrap' }, canvas, zoom));

  // ---------- Mixer view ----------
  const strips: { name: HTMLElement; fader: ReturnType<typeof slider>; pan: ReturnType<typeof slider>; m: HTMLButtonElement; s: HTMLButtonElement; arm?: HTMLButtonElement; meter: HTMLElement; db: HTMLElement; dragging: () => boolean }[] = [];
  const mixer = h('div', { class: 'mixer' });
  for (let i = 0; i < 4; i++) {
    const t = store.song!.tracks[i];
    const name = h('button', { class: 'tname', onclick: () => openTrackOptions(i) });
    const dbLabel = h('span', { class: 'db' });
    let dragUntil = 0;
    const touch = () => (dragUntil = Date.now() + 400);
    const pan = slider({ value: (t.pan + 1) / 2, label: 'Pan', className: 'pan',
      onInput: (v) => { touch(); setTrack(i, { pan: Math.round((v * 2 - 1) * 100) / 100 }); },
      onReset: () => { setTrack(i, { pan: 0 }); pan.set(0.5); } });
    const fader = slider({ vertical: true, value: dbToFader(t.volumeDb), label: 'Volume',
      onInput: (v) => { touch(); setTrack(i, { volumeDb: faderToDb(v) }); },
      onReset: () => { setTrack(i, { volumeDb: 0 }); fader.set(dbToFader(0)); } });
    const meter = h('div', { class: 'meter v' }, h('div', {}));
    const m = h('button', { class: 'ms', onclick: () => toggle(i, 'mute') }, 'M');
    const s = h('button', { class: 'ms', onclick: () => toggle(i, 'solo') }, 'S');
    const arm = i > 0 ? h('button', { class: 'ms arm', onclick: () => setArm(ui.armed === i ? -1 : i) }, '●') : undefined;
    mixer.append(h('div', { class: 'strip' }, name, h('div', { class: 'pan-wrap' }, h('small', {}, 'L'), pan.el, h('small', {}, 'R')),
      h('div', { class: 'fader-wrap' }, fader.el, meter), dbLabel, h('div', { class: 'row' }, arm ?? null, m, s)));
    strips.push({ name, fader, pan, m, s, arm, meter, db: dbLabel, dragging: () => Date.now() < dragUntil });
  }

  const main = h('div', { class: 'song-main' });
  const el = h('div', { class: 'song-view' }, top, main);

  function showView() {
    main.replaceChildren(ui.view === 'tape' ? tape : mixer);
    viewBtn.textContent = ui.view === 'tape' ? '🎚' : '〰';
    viewBtn.setAttribute('aria-label', ui.view === 'tape' ? 'Mixer view' : 'Tape view');
    resize();
  }

  // ---------- Actions ----------
  function setTrack(i: number, patch: Partial<{ pan: number; volumeDb: number; mute: boolean; solo: boolean }>) {
    store.update((s) => ({ ...s, tracks: s.tracks.map((t, k) => (k === i ? { ...t, ...patch } : t)) }));
  }
  function toggle(i: number, k: 'mute' | 'solo') {
    setTrack(i, { [k]: !store.song!.tracks[i][k] });
  }
  async function setArm(i: number) {
    if (e.capture) return;
    ui.armed = i;
    paint();
    if (i > 0) await openMic();
  }
  async function openMic(): Promise<boolean> {
    try {
      await e.ensureMic();
      ui.micDenied = false;
      document.getElementById('b-mic')?.remove();
      return true;
    } catch {
      ui.micDenied = true;
      banner('b-mic', 'Microphone access is blocked. Allow it in your browser or phone settings (Safari: aA → Website Settings; Chrome: 🔒 → Permissions), then reload.');
      paint();
      return false;
    }
  }

  async function togglePlay() {
    if (e.capture) return void e.stop('user');
    if (e.playing) e.pause();
    else {
      follow = true;
      await e.play();
      void wake.on();
    }
    paint();
  }

  async function toggleRecord() {
    if (e.capture) return void e.stop('user');
    if (ui.micDenied) return void toast('Microphone access is blocked — see the banner above.');
    if (e.playing) e.pause();
    const s = store.song!;
    if (ui.armed < 1) {
      const empty = [1, 2, 3].find((i) => s.tracks[i].regions.length === 0) ?? 1;
      ui.armed = empty;
      toast(`Recording on ${s.tracks[empty].name}. Tap ● on a track to choose another.`);
    }
    if (!(await firstRecordChecks())) return;
    if (!(await openMic())) return;
    const est = await navigator.storage?.estimate?.().catch(() => null);
    if (est?.quota && est.quota - (est.usage ?? 0) < 100 * 1024 * 1024) toast('Storage is running low on this phone.');
    follow = true;
    await e.play({ record: ui.armed });
    void wake.on();
    paint();
  }

  /** One-time headphone tip, and calibration offer before the first recording. */
  async function firstRecordChecks(): Promise<boolean> {
    if (!(await db.getKV('tipHeadphones'))) {
      await new Promise<void>((res) => {
        const sh = sheet('Before you record', h('div', { class: 'confirm' },
          h('p', {}, 'Use wired headphones so the backing track doesn\'t bleed into your recording.'),
          h('p', {}, 'Bluetooth headphones are not supported for overdubbing: their delay is too long and unpredictable.'),
          h('div', { class: 'row end' }, h('button', { class: 'primary', onclick: () => sh.close() }, 'Got it'))), { onClose: res });
      });
      await db.setKV('tipHeadphones', true);
    }
    const lat = await loadLatency();
    if (lat.calMs === null && !(await db.getKV('calSkipped'))) {
      const go = await confirmDialog('Calibrate recording timing first? It takes 3 seconds and keeps your parts in time. Use the phone speaker (unplug headphones).', 'Calibrate');
      if (go) {
        if (!(await openMic())) return false;
        const r = await e.calibrate();
        if (r.ok) {
          lat.calMs = r.latencyMs;
          await saveLatency(lat);
          toast(`Calibrated: ${r.latencyMs.toFixed(0)} ms. Plug in headphones and tap ● again.`);
        } else toast('Calibration didn\'t get a steady reading. You can retry in Settings ⚙.');
        return false;
      }
      await db.setKV('calSkipped', true);
    }
    return true;
  }

  // ---------- Painting ----------
  function paintTop() {
    const s = store.song!;
    nameBtn.textContent = s.name;
    bpmVal.textContent = String(s.bpm);
    sigSel.value = s.sig;
    const locked = tempoLocked(s);
    sigSel.disabled = locked;
    lockIcon.hidden = !locked;
    metroBtn.classList.toggle('on', e.metronome);
    countBtn.classList.toggle('on', e.countIn);
    undoBtn.disabled = !s.undo;
    recBtn.classList.toggle('on', !!e.capture);
    recBtn.disabled = ui.micDenied;
    playBtn.textContent = e.playing && !e.capture ? '❚❚' : '▶';
  }

  function paint() {
    const s = store.song;
    if (!s) return;
    paintTop();
    s.tracks.forEach((t, i) => {
      const hd = headers[i];
      hd.name.textContent = t.name;
      hd.el.style.setProperty('--c', t.color);
      hd.m.classList.toggle('on', t.mute);
      hd.s.classList.toggle('on', t.solo);
      hd.arm?.classList.toggle('on', ui.armed === i);
      const st = strips[i];
      st.name.textContent = t.name;
      st.name.style.borderColor = t.color;
      st.m.classList.toggle('on', t.mute);
      st.s.classList.toggle('on', t.solo);
      st.arm?.classList.toggle('on', ui.armed === i);
      st.db.textContent = t.volumeDb <= -99 ? '−∞ dB' : `${t.volumeDb >= 0 ? '+' : ''}${t.volumeDb.toFixed(1)} dB`;
      if (!st.dragging()) {
        st.fader.set(dbToFader(t.volumeDb));
        st.pan.set((t.pan + 1) / 2);
      }
    });
  }

  const meterBuf = new Float32Array(1024);
  const clipUntil = [0, 0, 0, 0, 0];
  function setMeter(m: HTMLElement, v: number, idx: number) {
    const bar = m.firstChild as HTMLElement;
    const pct = Math.min(100, Math.max(0, (20 * Math.log10(Math.max(v, 1e-5)) + 60) / 60) * 100);
    if (m.classList.contains('v')) bar.style.height = `${pct}%`;
    else bar.style.width = `${pct}%`;
    if (v >= 0.99) clipUntil[idx] = Date.now() + 1500;
    m.classList.toggle('clip', Date.now() < clipUntil[idx]);
  }

  function frame() {
    const s = store.song;
    if (!s) return;
    const pos = e.position();
    const ci = e.countInRemaining();
    counterMain.textContent = ci > 0 ? `−${Math.ceil(ci / (60 / s.bpm))}` : formatBarBeat(pos, s.bpm, s.sig);
    counterSub.textContent = formatTime(pos);
    playBtn.textContent = e.playing && !e.capture ? '❚❚' : '▶';
    recBtn.classList.toggle('on', !!e.capture);
    if (e.ctx) {
      setMeter(masterMeter, peakLevel(e.masterMeter, meterBuf), 4);
      for (let i = 0; i < 4; i++) {
        const lvl = i === ui.armed && e.mic ? peakLevel(e.mic.meter, meterBuf.subarray(0, 512)) : e.playing ? peakLevel(e.chains[i].meter, meterBuf.subarray(0, 512)) : 0;
        setMeter(headers[i].meter, lvl, i);
        setMeter(strips[i].meter, lvl, i);
      }
    }
    if (ui.view === 'tape') draw(pos);
    raf = requestAnimationFrame(frame);
  }

  // ---------- Timeline drawing ----------
  let W = 0, H = 0, dpr = 1;
  function resize() {
    const wrap = canvas.parentElement;
    if (!wrap) return;
    dpr = devicePixelRatio || 1;
    W = wrap.clientWidth;
    H = wrap.clientHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
  }

  function draw(pos: number) {
    const s = store.song!;
    const c = canvas.getContext('2d');
    if (!c || !W) return;
    if (follow && e.playing) {
      const x = (pos - scroll) * pps;
      if (x > W * 0.8 || x < 0) scroll = Math.max(0, pos - (W * 0.2) / pps);
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    const laneH = (H - RULER_H) / 4;
    const t2x = (t: number) => (t - scroll) * pps;
    const tEnd = scroll + W / pps;
    const bd = barDur(s.bpm, s.sig);

    // Ruler + bar lines
    c.fillStyle = '#15171c';
    c.fillRect(0, 0, W, RULER_H);
    c.font = '11px system-ui, sans-serif';
    const labelEvery = Math.max(1, Math.ceil(28 / (bd * pps)));
    for (let b = Math.floor(scroll / bd); b * bd < tEnd; b++) {
      const x = t2x(b * bd);
      c.fillStyle = '#2a2e37';
      c.fillRect(x, RULER_H, 1, H - RULER_H);
      if (b % labelEvery === 0) {
        c.fillStyle = '#8a91a0';
        c.fillText(String(b + 1), x + 3, 15);
        c.fillRect(x, 10, 1, RULER_H - 10);
      }
    }

    // Lanes
    for (let i = 0; i < 4; i++) {
      const y = RULER_H + i * laneH;
      const t = s.tracks[i];
      c.fillStyle = i % 2 ? '#1b1e24' : '#191c21';
      c.globalAlpha = 0.6;
      c.fillRect(0, y, W, laneH);
      c.globalAlpha = 1;
      c.fillStyle = '#0e0f12';
      c.fillRect(0, y + laneH - 1, W, 1);
      if (i === 0) drawDrums(c, y, laneH, t2x, tEnd);
      else {
        for (const r of t.regions) drawRegion(c, r, t.color, t.nudgeMs / 1000, y, laneH, t2x, tEnd, ui.armed === i && !!e.capture && r.start + r.duration > (e.capture?.songStart ?? 0));
        if (e.capture && e.capture.track === i) {
          const x0 = t2x(e.capture.songStart);
          const x1 = t2x(Math.max(e.capture.songStart, pos));
          c.fillStyle = 'rgba(232,70,70,0.35)';
          c.fillRect(x0, y + 3, x1 - x0, laneH - 6);
        }
      }
    }
    // Song end
    const endX = t2x(songEnd(s));
    if (endX > 0 && endX < W) {
      c.strokeStyle = '#6b7280';
      c.setLineDash([4, 4]);
      c.beginPath();
      c.moveTo(endX + 0.5, RULER_H);
      c.lineTo(endX + 0.5, H);
      c.stroke();
      c.setLineDash([]);
    }
    // Playhead
    const px = t2x(pos);
    c.fillStyle = e.capture ? '#ff4d4d' : '#ffffff';
    c.fillRect(px - 1, 0, 2, H);
    c.beginPath();
    c.moveTo(px - 6, 0);
    c.lineTo(px + 6, 0);
    c.lineTo(px, 8);
    c.fill();
  }

  function drawRegion(c: CanvasRenderingContext2D, r: { start: number; duration: number; offset: number; audioId: string }, color: string, nudge: number,
    y: number, laneH: number, t2x: (t: number) => number, tEnd: number, dim: boolean) {
    const rs = r.start + nudge;
    if (rs > tEnd || rs + r.duration < scroll) return;
    const x0 = t2x(rs);
    const x1 = t2x(rs + r.duration);
    c.globalAlpha = dim ? 0.3 : 1;
    c.fillStyle = color + '33';
    c.fillRect(x0, y + 3, x1 - x0, laneH - 6);
    c.fillStyle = color;
    c.fillRect(x0, y + 3, 2, laneH - 6);
    const peaks = store.peaks.get(r.audioId);
    if (peaks) {
      const mid = y + laneH / 2;
      const amp = laneH / 2 - 6;
      const a = Math.max(0, Math.floor(x0));
      const b = Math.min(W, Math.ceil(x1));
      for (let x = a; x < b; x++) {
        const t0 = (x - x0) / pps + r.offset;
        const t1 = (x + 1 - x0) / pps + r.offset;
        let m = 0;
        for (let k = Math.floor(t0 * 100); k <= Math.floor(t1 * 100) && k < peaks.length; k++) m = Math.max(m, peaks[k] ?? 0);
        const hgt = Math.max(1, Math.sqrt(m) * amp);
        c.fillRect(x, mid - hgt, 1, hgt * 2);
      }
    }
    c.globalAlpha = 1;
  }

  function drawDrums(c: CanvasRenderingContext2D, y: number, laneH: number, t2x: (t: number) => number, tEnd: number) {
    const s = store.song!;
    const sd = stepDur(s.bpm, s.sig);
    const n = stepsPerBar(s.sig);
    const end = Math.min(tEnd, hasAudio(s) ? Math.max(audioEnd(s), e.capture ? e.position() : 0) : songEnd(s));
    const rows = [0, 1, 2, 3]; // kick, snare, hats
    const rowH = (laneH - 10) / 3;
    c.fillStyle = s.tracks[0].color;
    for (let k = Math.max(0, Math.floor(scroll / sd)); k * sd < end; k++) {
      const st = k % n;
      const x = t2x(k * sd);
      for (const r of rows) {
        const v = s.pattern.steps[r]?.[st];
        if (!v) continue;
        const row = r === 3 ? 2 : r;
        c.globalAlpha = v === 2 ? 1 : 0.65;
        c.fillRect(x + 1, y + 5 + row * rowH + 1, Math.max(2, sd * pps - 2), rowH - 2);
      }
    }
    c.globalAlpha = 1;
  }

  // ---------- Timeline input: tap = seek, drag = scroll, ruler drag = scrub, pinch = zoom ----------
  const pointers = new Map<number, { x: number; y: number }>();
  let gesture: { mode: 'tap' | 'scroll' | 'scrub' | 'pinch'; x0: number; y0: number; scroll0: number; dist0: number; pps0: number } | null = null;
  const xToTime = (x: number) => Math.max(0, scroll + x / pps);
  canvas.addEventListener('pointerdown', (ev) => {
    canvas.setPointerCapture(ev.pointerId);
    const r = canvas.getBoundingClientRect();
    const x = ev.clientX - r.left;
    const y = ev.clientY - r.top;
    pointers.set(ev.pointerId, { x, y });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      gesture = { mode: 'pinch', x0: (a.x + b.x) / 2, y0: 0, scroll0: scroll, dist0: Math.hypot(a.x - b.x, a.y - b.y), pps0: pps };
      return;
    }
    gesture = { mode: y < RULER_H ? 'scrub' : 'tap', x0: x, y0: y, scroll0: scroll, dist0: 0, pps0: pps };
    if (gesture.mode === 'scrub' && !e.capture) e.seek(xToTime(x));
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!gesture || !pointers.has(ev.pointerId)) return;
    const r = canvas.getBoundingClientRect();
    const x = ev.clientX - r.left;
    pointers.set(ev.pointerId, { x, y: ev.clientY - r.top });
    if (gesture.mode === 'pinch' && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const anchor = gesture.scroll0 + gesture.x0 / gesture.pps0;
      pps = Math.min(400, Math.max(5, (gesture.pps0 * Math.hypot(a.x - b.x, a.y - b.y)) / Math.max(10, gesture.dist0)));
      scroll = Math.max(0, anchor - gesture.x0 / pps);
      follow = false;
    } else if (gesture.mode === 'scrub') {
      if (!e.capture) { e.pos = xToTime(x); }
    } else if (gesture.mode === 'tap' && Math.abs(x - gesture.x0) > 8) gesture.mode = 'scroll';
    if (gesture.mode === 'scroll') {
      scroll = Math.max(0, gesture.scroll0 - (x - gesture.x0) / pps);
      follow = false;
    }
  });
  const end = (ev: PointerEvent) => {
    pointers.delete(ev.pointerId);
    if (!gesture) return;
    if (gesture.mode === 'tap') {
      const laneH = (H - RULER_H) / 4;
      const lane = Math.floor((gesture.y0 - RULER_H) / laneH);
      if (lane === 0) openDrumEditor();
      else if (!e.capture) {
        e.seek(xToTime(gesture.x0));
        follow = true;
      }
    } else if (gesture.mode === 'scrub' && !e.capture) {
      e.seek(e.pos);
      follow = true;
    }
    if (pointers.size === 0) gesture = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    scroll = Math.max(0, scroll + (ev.deltaX || ev.deltaY) / pps);
    follow = false;
  }, { passive: false });

  const ro = new ResizeObserver(resize);
  ro.observe(main);
  const unsub = store.subscribe(paint);
  showView();
  paint();
  raf = requestAnimationFrame(frame);
  return {
    el,
    destroy() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      unsub();
    },
  };
}
