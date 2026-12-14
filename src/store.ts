/** App state + persistence + the editing operations that touch audio. */
import type { Song } from './lib/types';
import { db } from './lib/db';
import { punch, newId, referencedAudio, songEnd } from './lib/regions';
import { snapshot, applyUndo } from './lib/song';
import { emptyPattern } from './lib/drums';
import { computePeaks, concatFloat, encodeWav, exportFilename, findTrimEnd, int16ToFloat } from './lib/dsp';
import { encodeAudio } from './audio/codec';
import { Engine, aacMime } from './audio/engine';
import { renderOffline } from './audio/graph';

type Listener = () => void;

class Store {
  song: Song | null = null;
  engine = new Engine(() => this.song!);
  private listeners = new Set<Listener>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  peaks = new Map<string, Float32Array>();

  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  emit() {
    this.listeners.forEach((l) => l());
  }

  /** Replace the song and persist (debounced). */
  update(fn: (s: Song) => Song, immediate = false) {
    if (!this.song) return;
    this.song = { ...fn(this.song), updated: Date.now() };
    this.engine.applyMix();
    this.emit();
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (immediate) void db.putSong(this.song);
    else this.saveTimer = setTimeout(() => this.song && db.putSong(this.song), 400);
  }

  async flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.song) await db.putSong(this.song);
  }

  async open(id: string) {
    const s = await db.getSong(id);
    if (!s) return;
    this.song = s;
    this.engine.pos = 0;
    this.emit();
    const ids = referencedAudio(s);
    for (const id of ids) {
      const p = await db.getPeaks(id);
      if (p) this.peaks.set(id, p);
    }
    this.emit();
    await this.engine.loadAudio(ids).catch(() => {});
    this.emit();
  }

  async close() {
    if (this.engine.playing) this.engine.stop();
    await this.flush();
    this.song = null;
    this.engine.buffers.clear();
    this.emit();
  }

  private async storeAudio(data: Float32Array, sr: number): Promise<string> {
    const a = await encodeAudio(data, sr);
    await db.putAudio(a);
    const p = computePeaks(data, sr);
    await db.putPeaks(a.id, p);
    this.peaks.set(a.id, p);
    this.engine.addBuffer(a.id, data, sr);
    return a.id;
  }

  /** Store a finished take and punch it into its track. */
  async commitTake(take: { track: number; start: number; data: Float32Array; sampleRate: number }, label = 'record') {
    const audioId = await this.storeAudio(take.data, take.sampleRate);
    const region = { id: newId(), start: take.start, offset: 0, duration: take.data.length / take.sampleRate, audioId };
    this.update((s) => {
      const s2 = snapshot(s, label);
      return { ...s2, tracks: s2.tracks.map((t, i) => (i === take.track ? { ...t, regions: punch(t.regions, region) } : t)) };
    }, true);
    await db.clearPending(this.song!.id);
    void this.gc();
  }

  /** Recover takes left in the pending store by a crash/kill. Returns recovered song ids. */
  async recoverPending(): Promise<{ songId: string; at: number }[]> {
    const pend = await db.allPending();
    const groups = new Map<string, typeof pend>();
    for (const c of pend) {
      const k = `${c.songId}|${c.track}|${c.start}`;
      groups.set(k, [...(groups.get(k) ?? []), c]);
    }
    const out: { songId: string; at: number }[] = [];
    for (const [, chunks] of groups) {
      chunks.sort((a, b) => a.seq - b.seq);
      const { songId, track, start, sampleRate } = chunks[0];
      const song = await db.getSong(songId);
      if (!song) {
        await db.clearPending(songId);
        continue;
      }
      const data = concatFloat(chunks.map((c) => int16ToFloat(new Int16Array(c.pcm))));
      const prev = this.song;
      this.song = song;
      await this.commitTake({ track, start, data, sampleRate }, 'record');
      await this.flush();
      this.song = prev;
      out.push({ songId, at: start + data.length / sampleRate });
    }
    return out;
  }

  undo() {
    this.update((s) => applyUndo(s), true);
    void this.gc();
  }

  clearTrack(i: number) {
    this.update((s) => {
      const s2 = snapshot(s, 'clear');
      return {
        ...s2,
        pattern: i === 0 ? emptyPattern(s2.sig) : s2.pattern,
        tracks: s2.tracks.map((t, k) => (k === i ? { ...t, regions: [] } : t)),
      };
    }, true);
    void this.gc();
  }

  async bounce(sources: Set<number>, dest: number) {
    const s = this.song!;
    const end = songEnd(s);
    const sr = this.engine.sampleRate;
    const buf = await renderOffline(s, this.engine.buffers, { to: end, mono: true, only: sources, ignorePan: true, sampleRate: sr });
    const data = buf.getChannelData(0).slice();
    const audioId = await this.storeAudio(data, sr);
    const region = { id: newId(), start: 0, offset: 0, duration: data.length / sr, audioId };
    this.update((cur) => {
      const s2 = snapshot(cur, 'bounce');
      return {
        ...s2,
        pattern: sources.has(0) ? emptyPattern(s2.sig) : s2.pattern,
        tracks: s2.tracks.map((t, i) => {
          if (i === dest) return { ...t, regions: [region], volumeDb: 0, pan: 0, nudgeMs: 0 };
          if (sources.has(i)) return { ...t, regions: [] };
          return t;
        }),
      };
    }, true);
    void this.gc();
  }

  /** Delete stored audio that no song (or undo snapshot) references. */
  async gc() {
    const songs = await db.listSongs();
    const keep = new Set<string>();
    for (const s of songs) referencedAudio(s.id === this.song?.id ? this.song : s).forEach((id) => keep.add(id));
    if (this.song) referencedAudio(this.song).forEach((id) => keep.add(id));
    if ((await db.allPending()).length) return; // never GC mid-recovery
    for (const id of await db.allAudioIds()) if (!keep.has(id)) await db.deleteAudio(id);
  }

  async songSize(s: Song): Promise<number> {
    let n = 0;
    for (const id of referencedAudio(s)) n += await db.audioSize(id);
    return n;
  }

  /** Export the mix. AAC in real time where supported, else WAV via fast offline render. */
  async exportMix(onProgress: (f: number, phase: string) => void, signal: AbortSignal, dupCount = 0) {
    const s = this.song!;
    const mono = s.exportMono;
    let end = songEnd(s);
    const mime = await aacMime(await this.engine.init());
    let analysis: AudioBuffer | null = null;
    if (s.exportTrim || !mime) {
      onProgress(0, 'Preparing…');
      analysis = await renderOffline(s, this.engine.buffers, { to: end, mono, limiter: true, sampleRate: 44100 });
      if (s.exportTrim) {
        const chans = Array.from({ length: analysis.numberOfChannels }, (_, c) => analysis!.getChannelData(c));
        const t = findTrimEnd(chans, analysis.sampleRate);
        if (t > 0) end = Math.min(end, t);
      }
    }
    if (signal.aborted) throw new DOMException('cancelled', 'AbortError');
    const date = new Date();
    if (mime) {
      const blob = await this.engine.exportRealtime(end, mono, (f) => onProgress(f, 'Exporting…'), signal);
      return { blob, filename: exportFilename(s.name, date, 'm4a', dupCount) };
    }
    const n = Math.floor(end * analysis!.sampleRate);
    const chans = Array.from({ length: analysis!.numberOfChannels }, (_, c) => analysis!.getChannelData(c).subarray(0, n));
    const blob = new Blob([encodeWav(chans, analysis!.sampleRate)], { type: 'audio/wav' });
    onProgress(1, 'Done');
    return { blob, filename: exportFilename(s.name, date, 'wav', dupCount) };
  }
}

export const store = new Store();
