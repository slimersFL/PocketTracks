import type { DrumPattern, TimeSig } from './types';
import { stepsPerBar } from './timing';

export const DRUM_SOUNDS = ['Kick', 'Snare', 'Closed Hat', 'Open Hat', 'Clap', 'Tom'] as const;

export function emptyPattern(sig: TimeSig): DrumPattern {
  return { sig, steps: DRUM_SOUNDS.map(() => new Array(stepsPerBar(sig)).fill(0)) };
}

/** Row strings: x = on, X = accent, . = off. Order follows DRUM_SOUNDS. */
interface Preset { name: string; sig: TimeSig; rows: string[] }

export const PRESETS: Preset[] = [
  { name: 'Rock', sig: '4/4', rows: ['x.......x.x.....', '....X.......X...', 'x.x.x.x.x.x.x.x.', '', '', ''] },
  { name: 'Half-time', sig: '4/4', rows: ['x.....x...x.....', '........X.......', 'x.x.x.x.x.x.x.x.', '', '', ''] },
  { name: 'Shuffle', sig: '4/4', rows: ['x.......x.......', '....X.......X...', 'x..xx..xx..xx..x', '', '', ''] },
  { name: 'Funk', sig: '4/4', rows: ['x..x......x..x..', '....X..x.x..X..x', 'XxxxXxxxXxxxXxxx', '', '', ''] },
  { name: 'Ballad', sig: '4/4', rows: ['x.......x.x.....', '....x.......x...', 'x...x...x...x...', '', '', '..............x.'] },
  { name: 'Four-on-the-floor', sig: '4/4', rows: ['X...X...X...X...', '', '', '..x...x...x...x.', '....x.......x...', ''] },
  { name: 'Waltz', sig: '3/4', rows: ['X...........', '....x...x...', 'x.x.x.x.x.x.', '', '', ''] },
  { name: '6/8 Groove', sig: '6/8', rows: ['X.........x.', '......X.....', 'x.x.x.x.x.x.', '', '', ''] },
  { name: 'March', sig: '2/4', rows: ['X...x...', '..x...xx', 'x.x.x.x.', '', '', ''] },
];

export function presetsFor(sig: TimeSig): Preset[] {
  return PRESETS.filter((p) => p.sig === sig);
}

export function patternFromPreset(p: Preset): DrumPattern {
  const n = stepsPerBar(p.sig);
  return {
    sig: p.sig,
    steps: DRUM_SOUNDS.map((_, i) => {
      const row = p.rows[i] ?? '';
      return Array.from({ length: n }, (_, s) => (row[s] === 'X' ? 2 : row[s] === 'x' ? 1 : 0));
    }),
  };
}

export const isEmptyPattern = (p: DrumPattern) => p.steps.every((r) => r.every((v) => v === 0));

/** Cycle a step: off → on → off. Accent is toggled separately. */
export function toggleStep(p: DrumPattern, sound: number, step: number, accent = false): DrumPattern {
  const steps = p.steps.map((r) => r.slice());
  const v = steps[sound][step];
  steps[sound][step] = accent ? (v === 2 ? 1 : 2) : v === 0 ? 1 : 0;
  return { ...p, steps };
}
