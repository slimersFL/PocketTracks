export type TimeSig = '4/4' | '3/4' | '6/8' | '2/4';

/** A piece of recorded audio placed on a track. Times in seconds. */
export interface Region {
  id: string;
  /** Song time where the region starts. */
  start: number;
  /** Offset into the underlying audio where playback begins. */
  offset: number;
  duration: number;
  audioId: string;
}

export interface TrackState {
  name: string;
  color: string;
  volumeDb: number;
  pan: number; // -1..1
  mute: boolean;
  solo: boolean;
  nudgeMs: number; // -50..50, audio tracks only
  regions: Region[];
}

/** steps[sound][step]: 0 off, 1 on, 2 accent */
export interface DrumPattern {
  sig: TimeSig;
  steps: number[][];
}

export interface UndoState {
  label: string;
  regions: Region[][];
  pattern: DrumPattern;
  mix: { volumeDb: number; pan: number }[];
}

export interface Song {
  id: string;
  name: string;
  created: number;
  updated: number;
  bpm: number;
  sig: TimeSig;
  pattern: DrumPattern;
  /** Song length in bars when there is no audio yet. */
  drumBars: number;
  tracks: TrackState[]; // length 4, index 0 = drums
  undo: UndoState | null;
  exportMono: boolean;
  exportTrim: boolean;
}

export const TRACK_COLORS = ['#e8a33d', '#4fb3d9', '#7bc96f', '#d96fa8', '#9b8cf2', '#e85d5d'];
