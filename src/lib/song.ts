import type { Song, TrackState, TimeSig } from './types';
import { TRACK_COLORS } from './types';
import { emptyPattern, patternFromPreset, PRESETS } from './drums';
import { hasAudio, newId } from './regions';

function track(name: string, color: string): TrackState {
  return { name, color, volumeDb: 0, pan: 0, mute: false, solo: false, nudgeMs: 0, regions: [] };
}

export function newSong(existingNames: string[], now = new Date()): Song {
  const d = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  let n = 1;
  while (existingNames.includes(`Idea ${d} #${n}`)) n++;
  return {
    id: newId(),
    name: `Idea ${d} #${n}`,
    created: now.getTime(),
    updated: now.getTime(),
    bpm: 100,
    sig: '4/4',
    pattern: patternFromPreset(PRESETS[0]),
    drumBars: 4,
    tracks: [
      track('Drums', TRACK_COLORS[0]),
      track('Track 2', TRACK_COLORS[1]),
      track('Track 3', TRACK_COLORS[2]),
      track('Track 4', TRACK_COLORS[3]),
    ],
    undo: null,
    exportMono: false,
    exportTrim: true,
  };
}

export const tempoLocked = (s: Song) => hasAudio(s);

/** Solo rules: if any track is soloed, only soloed tracks play; mute always silences. */
export function audible(s: Song, i: number): boolean {
  const t = s.tracks[i];
  if (t.mute) return false;
  const anySolo = s.tracks.some((x) => x.solo);
  return anySolo ? t.solo : true;
}

/** Snapshot before a destructive action (single-level undo). */
export function snapshot(s: Song, label: string): Song {
  return {
    ...s,
    undo: {
      label,
      regions: s.tracks.map((t) => t.regions.map((r) => ({ ...r }))),
      pattern: { ...s.pattern, steps: s.pattern.steps.map((r) => r.slice()) },
      mix: s.tracks.map((t) => ({ volumeDb: t.volumeDb, pan: t.pan })),
    },
  };
}

export function applyUndo(s: Song): Song {
  const u = s.undo;
  if (!u) return s;
  return {
    ...s,
    pattern: u.pattern,
    tracks: s.tracks.map((t, i) => ({
      ...t,
      regions: u.regions[i],
      ...(u.label === 'bounce' ? u.mix[i] : {}),
    })),
    undo: null,
  };
}

export function changeSig(s: Song, sig: TimeSig): Song {
  return { ...s, sig, pattern: emptyPattern(sig) };
}

export function duplicateSong(s: Song, existingNames: string[]): Song {
  let name = `${s.name} copy`;
  let k = 2;
  while (existingNames.includes(name)) name = `${s.name} copy ${k++}`;
  const now = Date.now();
  return { ...structuredClone(s), id: newId(), name, created: now, updated: now, undo: null };
}
