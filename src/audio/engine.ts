/** Live audio engine: transport, metronome, drums, mic capture, calibration, real-time export. */
import type { Song } from '../lib/types';
import { songEnd } from '../lib/regions';
import { barDur, beatDur, SIG_INFO } from '../lib/timing';
import { db, type StoredAudio } from '../lib/db';
import { floatToInt16, concatFloat } from '../lib/dsp';
import { makeClick, measureLatency, CAL_CLICKS, CAL_INTERVAL, type LatencyResult } from '../lib/latency';
import { applyMix, makeLimiter, makeTrackChains, scheduleClick, scheduleDrums, scheduleRegions, type TrackChain } from './graph';
import { decodeAudio } from './codec';

export type StopReason = 'user' | 'end' | 'interrupted';

interface Capture {
  track: number;
  songStart: number;
  startFrame: number;
  parts: Float32Array[];
  pending: Float32Array[];
  pendingLen: number;
  seq: number;
  writes: Promise<void>;
}

const LOOKAHEAD = 0.25;
const TICK_MS = 25;

let aacProbe: Promise<string | null> | null = null;
let aacKnown: string | null | undefined;

/** True if the bytes contain an MP4 'mp4a' (AAC) sample entry and no Opus entry. */
export function looksLikeAacMp4(bytes: Uint8Array): boolean {
  const has = (tag: string) => {
    const t = [...tag].map((c) => c.charCodeAt(0));
    outer: for (let i = 0; i + t.length <= bytes.length; i++) {
      for (let k = 0; k < t.length; k++) if (bytes[i + k] !== t[k]) continue outer;
      return true;
    }
    return false;
  };
  return has('mp4a') && !has('Opus');
}

/**
 * Finds a MediaRecorder type that really produces AAC. isTypeSupported isn't enough:
 * Chrome accepts 'audio/mp4' but writes Opus into it, which older iPhones can't play.
 * So each candidate records 0.3 s of silence once and the file is inspected.
 */
export function aacMime(ctx?: AudioContext): Promise<string | null> {
  if (aacProbe) return aacProbe;
  aacProbe = (async () => {
    if (typeof MediaRecorder === 'undefined' || !ctx) return null;
    for (const m of ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4;codecs=mp4a', 'audio/mp4']) {
      if (!MediaRecorder.isTypeSupported(m)) continue;
      try {
        const dest = ctx.createMediaStreamDestination();
        const osc = ctx.createConstantSource();
        const g = ctx.createGain();
        g.gain.value = 0;
        osc.connect(g).connect(dest);
        osc.start();
        const rec = new MediaRecorder(dest.stream, { mimeType: m });
        const parts: Blob[] = [];
        rec.ondataavailable = (e) => parts.push(e.data);
        const stopped = new Promise((r) => (rec.onstop = r));
        rec.start();
        await new Promise((r) => setTimeout(r, 300));
        rec.stop();
        await stopped;
        osc.stop();
        const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
        if (looksLikeAacMp4(bytes)) return m;
      } catch {
        /* try next */
      }
    }
    return null;
  })();
  aacProbe.then((m) => (aacKnown = m));
  return aacProbe;
}

/** Result of the probe if it has finished (undefined = not probed yet). */
export const aacMimeKnown = () => aacKnown;

export class Engine {
  ctx: AudioContext | null = null;
  chains: TrackChain[] = [];
  masterIn!: GainNode;
  masterOut!: DynamicsCompressorNode;
  masterMeter!: AnalyserNode;
  monitor!: GainNode;
  clickOut!: GainNode;
  buffers = new Map<string, AudioBuffer>();

  playing = false;
  pos = 0;
  private startPos = 0;
  private ctxStart = 0;
  private sources: AudioScheduledSourceNode[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private schedPos = 0;
  private endAt = Infinity;

  metronome = false;
  countIn = true;
  /** Total input+output round-trip offset in seconds (calibrated + manual). */
  latency = 0;

  mic: { stream: MediaStream; node: AudioWorkletNode; meter: AnalyserNode; src: MediaStreamAudioSourceNode } | null = null;
  capture: Capture | null = null;
  recordTrack = -1;

  onStop: ((reason: StopReason) => void) | null = null;

  constructor(private getSong: () => Song) {}

  get sampleRate() {
    return this.ctx?.sampleRate ?? 48000;
  }

  /** Must be called from a user gesture the first time. */
  async init(): Promise<AudioContext> {
    if (!this.ctx) {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      this.ctx = ctx;
      this.masterIn = ctx.createGain();
      this.masterOut = makeLimiter(ctx);
      this.masterMeter = ctx.createAnalyser();
      this.masterMeter.fftSize = 1024;
      this.monitor = ctx.createGain();
      this.clickOut = ctx.createGain();
      this.masterIn.connect(this.masterOut);
      this.masterOut.connect(this.masterMeter);
      this.masterOut.connect(this.monitor).connect(ctx.destination);
      this.clickOut.connect(ctx.destination);
      this.chains = makeTrackChains(ctx, this.masterIn);
      ctx.onstatechange = () => {
        if (ctx.state !== 'running' && this.playing) this.stop('interrupted');
      };
    }
    if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  applyMix() {
    if (this.ctx) applyMix(this.getSong(), this.chains);
  }

  /** Decode any audio referenced by the song that isn't loaded yet. */
  async loadAudio(ids: Iterable<string>) {
    const ctx = await this.init();
    for (const id of ids) {
      if (this.buffers.has(id)) continue;
      const a = await db.getAudio(id);
      if (a) this.buffers.set(id, await this.bufferFrom(ctx, a));
    }
  }

  private async bufferFrom(ctx: BaseAudioContext, a: StoredAudio) {
    const data = await decodeAudio(a);
    const b = ctx.createBuffer(1, Math.max(1, data.length), a.sampleRate);
    b.getChannelData(0).set(data);
    return b;
  }

  addBuffer(id: string, data: Float32Array, sr: number) {
    if (!this.ctx) return;
    const b = this.ctx.createBuffer(1, Math.max(1, data.length), sr);
    b.getChannelData(0).set(data);
    this.buffers.set(id, b);
  }

  position(): number {
    if (!this.playing || !this.ctx) return this.pos;
    return this.startPos + Math.max(0, this.ctx.currentTime - this.ctxStart);
  }

  /** Context time when the count-in ends (for UI), or 0. */
  countInRemaining(): number {
    if (!this.playing || !this.ctx) return 0;
    return Math.max(0, this.ctxStart - this.ctx.currentTime);
  }

  async play(opts: { record?: number; endAt?: number; noMetronome?: boolean } = {}) {
    const ctx = await this.init();
    if (this.playing) return;
    const song = this.getSong();
    this.applyMix();
    const from = this.pos;
    const recording = opts.record !== undefined;
    const ci = recording && this.countIn ? barDur(song.bpm, song.sig) : 0;
    this.ctxStart = ctx.currentTime + 0.08 + ci;
    this.startPos = from;
    this.schedPos = from;
    this.endAt = opts.endAt ?? (recording ? Infinity : songEnd(song));
    this.recordTrack = recording ? opts.record! : -1;
    this.playing = true;

    if (ci > 0) {
      const bd = beatDur(song.bpm);
      const beats = SIG_INFO[song.sig].beats;
      for (let b = 0; b < beats; b++) scheduleClick(ctx, this.clickOut, this.ctxStart - ci + b * bd, b === 0);
    }
    this.sources.push(...scheduleRegions(ctx, song, this.buffers, this.chains, from, this.endAt, this.ctxStart, this.recordTrack));
    if (recording) await this.startCapture(opts.record!, from);
    const metro = !opts.noMetronome;
    this.tick(metro);
    this.timer = setInterval(() => this.tick(metro), TICK_MS);
  }

  private tick(metro: boolean) {
    const ctx = this.ctx!;
    const song = this.getSong();
    const now = this.position();
    if (now >= this.endAt) {
      this.stop('end');
      return;
    }
    const horizon = Math.min(this.endAt, now + LOOKAHEAD + Math.max(0, this.ctxStart - ctx.currentTime));
    if (horizon <= this.schedPos) return;
    const when0 = this.ctxStart + (this.schedPos - this.startPos);
    this.sources.push(...scheduleDrums(ctx, song, this.chains[0].gain, this.schedPos, horizon, when0, this.endAt));
    if (this.metronome && metro) {
      const bd = beatDur(song.bpm);
      const beats = SIG_INFO[song.sig].beats;
      for (let k = Math.ceil(this.schedPos / bd - 1e-9); k * bd < horizon; k++)
        scheduleClick(ctx, this.clickOut, this.ctxStart + (k * bd - this.startPos), k % beats === 0);
    }
    this.schedPos = horizon;
    // Drop finished sources so long songs don't accumulate nodes.
    if (this.sources.length > 400) this.sources = this.sources.slice(-200);
  }

  private silenceSources() {
    for (const s of this.sources)
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    this.sources = [];
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Pause keeps the position; stop returns to where playback started. */
  pause() {
    if (!this.playing) return;
    const p = this.position();
    this.halt();
    this.pos = p;
    this.onStop?.('user');
  }

  stop(reason: StopReason = 'user') {
    if (!this.playing) {
      if (reason === 'user') this.pos = 0;
      return;
    }
    const p = this.position();
    this.halt();
    this.pos = reason === 'user' ? this.startPos : reason === 'end' ? Math.min(p, this.endAt) : p;
    this.onStop?.(reason);
  }

  private halt() {
    this.silenceSources();
    this.playing = false;
  }

  seek(t: number) {
    const was = this.playing;
    if (was) this.halt();
    this.pos = Math.max(0, t);
    if (was) void this.play();
  }

  // ---------- Mic & capture ----------

  async ensureMic() {
    const ctx = await this.init();
    if (this.mic && this.mic.stream.getAudioTracks().every((t) => t.readyState === 'live')) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    await ctx.audioWorklet.addModule(new URL(`${import.meta.env.BASE_URL}capture-worklet.js`, location.href).href).catch(() => {});
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    const sink = ctx.createGain();
    sink.gain.value = 0;
    const meter = ctx.createAnalyser();
    meter.fftSize = 512;
    src.connect(node).connect(sink).connect(ctx.destination);
    src.connect(meter);
    this.mic = { stream, node, meter, src };
  }

  private async startCapture(track: number, songStart: number) {
    await this.ensureMic();
    const sr = this.sampleRate;
    const cap: Capture = {
      track,
      songStart,
      startFrame: Math.round((this.ctxStart + this.latency) * sr),
      parts: [],
      pending: [],
      pendingLen: 0,
      seq: 0,
      writes: Promise.resolve(),
    };
    this.capture = cap;
    const song = this.getSong();
    this.mic!.node.port.onmessage = (e) => {
      const m = e.data as { frame?: number; data?: Float32Array; done?: boolean };
      if (!m.data || this.capture !== cap) return;
      let d = m.data;
      const drop = cap.startFrame - m.frame!;
      if (drop >= d.length) return;
      if (drop > 0) d = d.subarray(drop);
      cap.parts.push(d);
      cap.pending.push(d);
      cap.pendingLen += d.length;
      if (cap.pendingLen >= sr) this.flushPending(cap, song.id);
    };
    this.mic!.node.port.postMessage('start');
  }

  private flushPending(cap: Capture, songId: string) {
    if (!cap.pendingLen) return;
    const pcm = floatToInt16(concatFloat(cap.pending)).buffer as ArrayBuffer;
    cap.pending = [];
    cap.pendingLen = 0;
    const seq = cap.seq++;
    const sr = this.sampleRate;
    cap.writes = cap.writes.then(() =>
      db.addPending({ songId, track: cap.track, start: cap.songStart, skip: 0, sampleRate: sr, seq, pcm }).catch(() => {}),
    );
  }

  /** Ends capture and returns the take (latency-trimmed), or null if nothing was captured. */
  async finishCapture(): Promise<{ track: number; start: number; data: Float32Array; sampleRate: number } | null> {
    const cap = this.capture;
    if (!cap || !this.mic) return null;
    const node = this.mic.node;
    await new Promise<void>((res) => {
      const prev = node.port.onmessage;
      const t = setTimeout(res, 300);
      node.port.onmessage = (e) => {
        prev?.call(node.port, e);
        if (e.data?.done) {
          clearTimeout(t);
          res();
        }
      };
      node.port.postMessage('stop');
    });
    this.flushPending(cap, this.getSong().id);
    await cap.writes;
    this.capture = null;
    const data = concatFloat(cap.parts);
    if (data.length < this.sampleRate * 0.05) return null;
    return { track: cap.track, start: cap.songStart, data, sampleRate: this.sampleRate };
  }

  releaseMic() {
    this.mic?.stream.getTracks().forEach((t) => t.stop());
    this.mic = null;
  }

  // ---------- Calibration ----------

  async calibrate(): Promise<LatencyResult> {
    const ctx = await this.init();
    await this.ensureMic();
    const sr = ctx.sampleRate;
    const click = makeClick(sr);
    const buf = ctx.createBuffer(1, click.length, sr);
    buf.getChannelData(0).set(click.map((v) => v * 0.9));
    const t0 = ctx.currentTime + 0.3;
    const total = 0.3 + CAL_CLICKS * CAL_INTERVAL + 0.4;
    const startFrame = Math.round(t0 * sr);
    const clickFrames: number[] = [];
    for (let k = 0; k < CAL_CLICKS; k++) {
      const s = ctx.createBufferSource();
      s.buffer = buf;
      s.connect(ctx.destination);
      const when = t0 + 0.2 + k * CAL_INTERVAL;
      s.start(when);
      clickFrames.push(Math.round(when * sr) - startFrame);
    }
    const node = this.mic!.node;
    const parts: Float32Array[] = [];
    node.port.onmessage = (e) => {
      const m = e.data;
      if (!m.data) return;
      let d: Float32Array = m.data;
      const drop = startFrame - m.frame;
      if (drop >= d.length) return;
      if (drop > 0) d = d.subarray(drop);
      parts.push(d);
    };
    node.port.postMessage('start');
    await new Promise((r) => setTimeout(r, (t0 - ctx.currentTime + total) * 1000));
    node.port.postMessage('stop');
    await new Promise((r) => setTimeout(r, 100));
    node.port.onmessage = null;
    return measureLatency(concatFloat(parts), clickFrames, click, sr);
  }

  // ---------- Real-time export ----------

  async exportRealtime(end: number, mono: boolean, onProgress: (f: number) => void, signal: AbortSignal): Promise<Blob> {
    const ctx = await this.init();
    const mime = await aacMime(ctx);
    if (!mime) throw new Error('AAC not supported');
    if (this.playing) this.stop();
    const dest = ctx.createMediaStreamDestination();
    if (mono) {
      dest.channelCount = 1;
      dest.channelCountMode = 'explicit';
    }
    this.masterOut.connect(dest);
    const rec = new MediaRecorder(dest.stream, { mimeType: mime, audioBitsPerSecond: mono ? 64000 : 128000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<void>((res) => (rec.onstop = () => res()));
    const monitorWas = this.monitor.gain.value;
    this.monitor.gain.value = 0;
    const prevOnStop = this.onStop;
    let aborted = false;
    try {
      rec.start(1000);
      this.pos = 0;
      const finished = new Promise<void>((res) => {
        this.onStop = () => res();
        signal.addEventListener('abort', () => {
          aborted = true;
          this.stop('interrupted');
        });
      });
      await this.play({ endAt: end, noMetronome: true });
      const iv = setInterval(() => onProgress(Math.min(1, this.position() / end)), 200);
      await finished;
      clearInterval(iv);
      await new Promise((r) => setTimeout(r, 150)); // let the tail reach the recorder
      rec.stop();
      await done;
    } finally {
      this.onStop = prevOnStop;
      this.monitor.gain.value = monitorWas;
      try {
        this.masterOut.disconnect(dest);
      } catch {
        /* ignore */
      }
      this.pos = 0;
    }
    if (aborted || signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
    return new Blob(chunks, { type: mime.split(';')[0] });
  }
}

export function peakLevel(a: AnalyserNode, buf = new Float32Array(a.fftSize)): number {
  a.getFloatTimeDomainData(buf);
  let m = 0;
  for (const v of buf) m = Math.max(m, Math.abs(v));
  return m;
}
