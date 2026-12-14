import type { Region, Song } from './types';
import { barDur } from './timing';

const EPS = 0.001; // pieces shorter than 1 ms are dropped

export const newId = () =>
  (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36));

/**
 * Punch a new region into a track: whatever overlaps [start, start+duration)
 * is trimmed or split; nothing outside that range changes.
 */
export function punch(regions: Region[], nr: Region): Region[] {
  const a = nr.start;
  const b = nr.start + nr.duration;
  const out: Region[] = [];
  for (const r of regions) {
    const rs = r.start;
    const re = r.start + r.duration;
    if (re <= a + EPS || rs >= b - EPS) {
      out.push(r);
      continue;
    }
    if (a - rs > EPS) out.push({ ...r, id: newId(), duration: a - rs });
    if (re - b > EPS) out.push({ ...r, id: newId(), start: b, offset: r.offset + (b - rs), duration: re - b });
  }
  out.push(nr);
  return out.sort((x, y) => x.start - y.start);
}

export const regionEnd = (r: Region) => r.start + r.duration;

export function audioEnd(song: Song): number {
  let end = 0;
  for (let i = 1; i < song.tracks.length; i++)
    for (const r of song.tracks[i].regions) end = Math.max(end, regionEnd(r));
  return end;
}

export const hasAudio = (song: Song) => song.tracks.some((t, i) => i > 0 && t.regions.length > 0);

export const MAX_DRUM_BARS = 256;

/** Length of the drum part in seconds (drumBars whole bars). */
export const drumEnd = (song: Song) => song.drumBars * barDur(song.bpm, song.sig);

/** Song end: whichever is later, the last audio region's end or the drum length. */
export function songEnd(song: Song): number {
  return Math.max(audioEnd(song), drumEnd(song));
}

/** All audio ids referenced by current regions (and the undo snapshot). */
export function referencedAudio(song: Song): Set<string> {
  const ids = new Set<string>();
  for (const t of song.tracks) for (const r of t.regions) ids.add(r.audioId);
  if (song.undo) for (const rs of song.undo.regions) for (const r of rs) ids.add(r.audioId);
  return ids;
}
