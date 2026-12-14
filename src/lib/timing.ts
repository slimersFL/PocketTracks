import type { TimeSig } from './types';

/** BPM counts the signature's beat: a quarter note for x/4, a dotted quarter for 6/8. */
export const SIG_INFO: Record<TimeSig, { beats: number; stepsPerBeat: number }> = {
  '4/4': { beats: 4, stepsPerBeat: 4 },
  '3/4': { beats: 3, stepsPerBeat: 4 },
  '2/4': { beats: 2, stepsPerBeat: 4 },
  '6/8': { beats: 2, stepsPerBeat: 6 },
};

export const SIGS: TimeSig[] = ['4/4', '3/4', '6/8', '2/4'];
export const MIN_BPM = 40;
export const MAX_BPM = 240;

export const clampBpm = (b: number) => Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(b)));
export const beatDur = (bpm: number) => 60 / bpm;
export const stepsPerBar = (sig: TimeSig) => SIG_INFO[sig].beats * SIG_INFO[sig].stepsPerBeat;
export const stepDur = (bpm: number, sig: TimeSig) => beatDur(bpm) / SIG_INFO[sig].stepsPerBeat;
export const barDur = (bpm: number, sig: TimeSig) => SIG_INFO[sig].beats * beatDur(bpm);

/** 1-based "bar:beat" for a song time. */
export function formatBarBeat(t: number, bpm: number, sig: TimeSig): string {
  const beats = SIG_INFO[sig].beats;
  const totalBeats = Math.floor(Math.max(0, t) / beatDur(bpm) + 1e-6);
  return `${Math.floor(totalBeats / beats) + 1}:${(totalBeats % beats) + 1}`;
}

export function formatTime(t: number): string {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
