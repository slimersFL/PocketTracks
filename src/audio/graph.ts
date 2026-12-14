/**
 * Graph building and scheduling shared by live playback, offline render
 * (WAV export, trim analysis, bounce) and real-time export.
 */
import type { Song } from '../lib/types';
import { audible } from '../lib/song';
import { stepDur, stepsPerBar } from '../lib/timing';
import { dbToGain } from '../lib/dsp';
import { synthKit } from '../lib/kit';

export interface TrackChain {
  gain: GainNode;
  pan: StereoPannerNode;
  meter: AnalyserNode;
}

export function makeLimiter(ctx: BaseAudioContext): DynamicsCompressorNode {
  const l = ctx.createDynamicsCompressor();
  l.threshold.value = -3;
  l.knee.value = 0;
  l.ratio.value = 20;
  l.attack.value = 0.002;
  l.release.value = 0.1;
  return l;
}

export function makeTrackChains(ctx: BaseAudioContext, dest: AudioNode, n = 4): TrackChain[] {
  return Array.from({ length: n }, () => {
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    const meter = ctx.createAnalyser();
    meter.fftSize = 512;
    gain.connect(pan).connect(dest);
    pan.connect(meter);
    return { gain, pan, meter };
  });
}

export function applyMix(song: Song, chains: TrackChain[], opts: { ignorePan?: boolean; only?: Set<number> } = {}) {
  song.tracks.forEach((t, i) => {
    const on = audible(song, i) && (!opts.only || opts.only.has(i));
    chains[i].gain.gain.value = on ? dbToGain(t.volumeDb) : 0;
    chains[i].pan.pan.value = opts.ignorePan ? 0 : t.pan;
  });
}

const kitCache = new WeakMap<BaseAudioContext, AudioBuffer[]>();
export function kitFor(ctx: BaseAudioContext): AudioBuffer[] {
  let k = kitCache.get(ctx);
  if (!k) {
    k = synthKit(ctx.sampleRate).map((d) => {
      const b = ctx.createBuffer(1, d.length, ctx.sampleRate);
      b.getChannelData(0).set(d);
      return b;
    });
    kitCache.set(ctx, k);
  }
  return k;
}

/**
 * Schedule audio regions overlapping [from, to) song time. Song time `from`
 * plays at context time `when0`. `skipTrack` is not scheduled (the armed track while recording).
 */
export function scheduleRegions(
  ctx: BaseAudioContext,
  song: Song,
  buffers: Map<string, AudioBuffer>,
  chains: TrackChain[],
  from: number,
  to: number,
  when0: number,
  skipTrack = -1,
): AudioBufferSourceNode[] {
  const out: AudioBufferSourceNode[] = [];
  for (let i = 1; i < song.tracks.length; i++) {
    if (i === skipTrack) continue;
    const t = song.tracks[i];
    const nudge = t.nudgeMs / 1000;
    for (const r of t.regions) {
      const buf = buffers.get(r.audioId);
      if (!buf) continue;
      let rs = r.start + nudge;
      let offset = r.offset;
      let dur = r.duration;
      if (rs < 0) {
        offset -= rs;
        dur += rs;
        rs = 0;
      }
      const re = rs + dur;
      if (re <= from || rs >= to) continue;
      const s0 = Math.max(rs, from);
      const s1 = Math.min(re, to);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(chains[i].gain);
      src.start(when0 + (s0 - from), offset + (s0 - rs), s1 - s0);
      out.push(src);
    }
  }
  return out;
}

/** Schedule drum steps whose time lies in [from, to). Returns created sources. */
export function scheduleDrums(
  ctx: BaseAudioContext,
  song: Song,
  dest: AudioNode,
  from: number,
  to: number,
  when0: number,
  songEndTime = Infinity,
): AudioBufferSourceNode[] {
  const kit = kitFor(ctx);
  const sd = stepDur(song.bpm, song.sig);
  const n = stepsPerBar(song.sig);
  const pat = song.pattern.sig === song.sig ? song.pattern : null;
  const out: AudioBufferSourceNode[] = [];
  if (!pat) return out;
  let k = Math.ceil(from / sd - 1e-9);
  for (; k * sd < to && k * sd < songEndTime; k++) {
    const step = k % n;
    const t = when0 + (k * sd - from);
    for (let s = 0; s < pat.steps.length; s++) {
      const v = pat.steps[s][step];
      if (!v) continue;
      const src = ctx.createBufferSource();
      src.buffer = kit[s];
      const g = ctx.createGain();
      g.gain.value = v === 2 ? 1 : 0.6;
      src.connect(g).connect(dest);
      src.start(Math.max(t, 0));
      out.push(src);
    }
  }
  return out;
}

/** A short metronome click (not routed through master: never exported). */
export function scheduleClick(ctx: BaseAudioContext, dest: AudioNode, t: number, accent: boolean) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.frequency.value = accent ? 1600 : 1000;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(accent ? 0.5 : 0.3, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
  o.connect(g).connect(dest);
  o.start(t);
  o.stop(t + 0.05);
}

export interface RenderOpts {
  from?: number;
  to: number;
  mono?: boolean;
  limiter?: boolean;
  /** Only these track indexes (default: all). */
  only?: Set<number>;
  ignorePan?: boolean;
  sampleRate?: number;
}

/** Fast offline mixdown of the song with current mixer settings. */
export async function renderOffline(song: Song, buffers: Map<string, AudioBuffer>, o: RenderOpts): Promise<AudioBuffer> {
  const from = o.from ?? 0;
  const sr = o.sampleRate ?? 44100;
  const len = Math.max(1, Math.ceil((o.to - from) * sr));
  const ctx = new OfflineAudioContext(o.mono ? 1 : 2, len, sr);
  const sum = ctx.createGain();
  const out: AudioNode = o.limiter ? sum.connect(makeLimiter(ctx)) : sum;
  out.connect(ctx.destination);
  const chains = makeTrackChains(ctx, sum);
  applyMix(song, chains, { ignorePan: o.ignorePan || o.mono, only: o.only });
  if (!o.only || o.only.has(0)) scheduleDrums(ctx, song, chains[0].gain, from, o.to, 0, o.to);
  scheduleRegions(ctx, song, buffers, chains, from, o.to, 0);
  return ctx.startRendering();
}
