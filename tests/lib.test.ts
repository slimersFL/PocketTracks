import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { punch, songEnd, referencedAudio } from '../src/lib/regions';
import type { Region } from '../src/lib/types';
import { formatBarBeat, formatTime, stepsPerBar, barDur, clampBpm } from '../src/lib/timing';
import { emptyPattern, presetsFor, patternFromPreset, toggleStep, PRESETS, isEmptyPattern } from '../src/lib/drums';
import { synthKit } from '../src/lib/kit';
import { encodeWav, findTrimEnd, computePeaks, floatToInt16, int16ToFloat, exportFilename, resampleLinear } from '../src/lib/dsp';
import { makeClick, measureLatency } from '../src/lib/latency';
import { newSong, audible, snapshot, applyUndo, tempoLocked, changeSig, duplicateSong } from '../src/lib/song';
import { db } from '../src/lib/db';

const R = (start: number, duration: number, audioId = 'a', offset = 0): Region => ({ id: Math.random() + '', start, duration, audioId, offset });

describe('timing', () => {
  it('steps per bar follow time signature', () => {
    expect(stepsPerBar('4/4')).toBe(16);
    expect(stepsPerBar('3/4')).toBe(12);
    expect(stepsPerBar('6/8')).toBe(12);
    expect(stepsPerBar('2/4')).toBe(8);
  });
  it('formats bar:beat and time', () => {
    expect(formatBarBeat(0, 120, '4/4')).toBe('1:1');
    expect(formatBarBeat(0.5, 120, '4/4')).toBe('1:2');
    expect(formatBarBeat(2, 120, '4/4')).toBe('2:1');
    expect(formatBarBeat(1.5, 60, '3/4')).toBe('1:2');
    expect(formatTime(83.9)).toBe('1:23');
    expect(barDur(120, '4/4')).toBe(2);
    expect(clampBpm(500)).toBe(240);
    expect(clampBpm(10)).toBe(40);
  });
});

describe('punch in/out', () => {
  it('records onto empty track', () => {
    const out = punch([], R(1, 2, 'n'));
    expect(out).toHaveLength(1);
  });
  it('splits a region around a punch in the middle', () => {
    const out = punch([R(0, 10, 'old')], R(3, 2, 'new'));
    expect(out.map((r) => [r.audioId, r.start, r.duration, r.offset])).toEqual([
      ['old', 0, 3, 0],
      ['new', 3, 2, 0],
      ['old', 5, 5, 5],
    ]);
  });
  it('trims overlapping edges and removes covered regions', () => {
    const out = punch([R(0, 4, 'a'), R(5, 1, 'b'), R(7, 5, 'c')], R(2, 7, 'n'));
    expect(out.map((r) => [r.audioId, r.start, r.duration, r.offset])).toEqual([
      ['a', 0, 2, 0],
      ['n', 2, 7, 0],
      ['c', 9, 3, 2],
    ]);
  });
  it('leaves regions outside the range alone', () => {
    const a = R(0, 1, 'a');
    const out = punch([a], R(5, 1, 'n'));
    expect(out[0]).toBe(a);
  });
});

describe('song', () => {
  it('song end is the later of the drum length and the last audio', () => {
    const s = newSong([]);
    const bar = barDur(s.bpm, s.sig); // 2.4 s at 100 BPM
    expect(songEnd(s)).toBeCloseTo(4 * bar);
    s.tracks[2].regions = [R(1, 20)];
    expect(songEnd(s)).toBe(21); // audio longer than 4 bars
    expect(tempoLocked(s)).toBe(true);
    s.drumBars = 16; // extend drums past the audio after recording
    expect(songEnd(s)).toBeCloseTo(16 * bar);
    s.drumBars = 1; // shorter drums never cut the audio
    expect(songEnd(s)).toBe(21);
  });
  it('auto-names songs uniquely', () => {
    const d = new Date(2026, 11, 13);
    const a = newSong([], d);
    const b = newSong([a.name], d);
    expect(a.name).toBe('Idea 2026-12-13 #1');
    expect(b.name).toBe('Idea 2026-12-13 #2');
  });
  it('solo/mute rules', () => {
    const s = newSong([]);
    expect([0, 1, 2, 3].map((i) => audible(s, i))).toEqual([true, true, true, true]);
    s.tracks[1].solo = true;
    s.tracks[2].solo = true;
    s.tracks[2].mute = true;
    expect([0, 1, 2, 3].map((i) => audible(s, i))).toEqual([false, true, false, false]);
  });
  it('single-level undo restores regions and pattern', () => {
    let s = newSong([]);
    s.tracks[1].regions = [R(0, 1, 'x')];
    s = snapshot(s, 'clear');
    s.tracks[1].regions = [];
    s.pattern = emptyPattern('4/4');
    expect(referencedAudio(s).has('x')).toBe(true);
    s = applyUndo(s);
    expect(s.tracks[1].regions[0].audioId).toBe('x');
    expect(isEmptyPattern(s.pattern)).toBe(false);
    expect(s.undo).toBeNull();
  });
  it('bounce undo restores mix', () => {
    let s = newSong([]);
    s.tracks[2].volumeDb = -6;
    s = snapshot(s, 'bounce');
    s.tracks[2].volumeDb = 0;
    expect(applyUndo(s).tracks[2].volumeDb).toBe(-6);
  });
  it('time signature change resets the pattern', () => {
    const s = changeSig(newSong([]), '3/4');
    expect(s.pattern.steps[0]).toHaveLength(12);
  });
  it('duplicate gets a new id and name', () => {
    const s = newSong([]);
    const d = duplicateSong(s, [s.name]);
    expect(d.id).not.toBe(s.id);
    expect(d.name).toBe(`${s.name} copy`);
  });
});

describe('drums', () => {
  it('every preset matches its grid length', () => {
    for (const p of PRESETS) {
      const pat = patternFromPreset(p);
      for (const row of pat.steps) expect(row).toHaveLength(stepsPerBar(p.sig));
      for (const r of p.rows) expect(r.length === 0 || r.length === stepsPerBar(p.sig)).toBe(true);
    }
  });
  it('filters presets by signature', () => {
    expect(presetsFor('4/4').length).toBe(6);
    expect(presetsFor('3/4').map((p) => p.name)).toEqual(['Waltz']);
  });
  it('toggles steps and accents', () => {
    let p = emptyPattern('4/4');
    p = toggleStep(p, 0, 3);
    expect(p.steps[0][3]).toBe(1);
    p = toggleStep(p, 0, 3, true);
    expect(p.steps[0][3]).toBe(2);
    p = toggleStep(p, 0, 3);
    expect(p.steps[0][3]).toBe(0);
  });
  it('kit synthesizes 6 finite, bounded sounds', () => {
    const kit = synthKit(48000);
    expect(kit).toHaveLength(6);
    for (const s of kit) {
      expect(s.length).toBeGreaterThan(100);
      for (const v of s) {
        expect(Number.isFinite(v)).toBe(true);
        expect(Math.abs(v)).toBeLessThanOrEqual(1.5);
      }
    }
  });
});

describe('dsp', () => {
  it('int16 round trip', () => {
    const f = new Float32Array([0, 0.5, -0.5, 1, -1, 2]);
    const back = int16ToFloat(floatToInt16(f));
    expect(back[1]).toBeCloseTo(0.5, 3);
    expect(back[5]).toBe(1);
  });
  it('wav header and size', () => {
    const buf = encodeWav([new Float32Array(100), new Float32Array(100)], 44100);
    const v = new DataView(buf);
    expect(buf.byteLength).toBe(44 + 400);
    expect(String.fromCharCode(...new Uint8Array(buf, 0, 4))).toBe('RIFF');
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(44100);
  });
  it('trim keeps leading silence and a 0.5 s tail', () => {
    const sr = 1000;
    const a = new Float32Array(10 * sr);
    a[2000] = 0.5;
    a[4000] = 0.1;
    a[8000] = 0.0005; // below -60 dBFS
    expect(findTrimEnd([a], sr)).toBeCloseTo(4.501, 3);
    expect(findTrimEnd([new Float32Array(100)], sr)).toBe(0);
  });
  it('peaks', () => {
    const a = new Float32Array(1000);
    a[15] = -0.7;
    const p = computePeaks(a, 1000, 100);
    expect(p).toHaveLength(100);
    expect(p[1]).toBeCloseTo(0.7);
  });
  it('filename is safe', () => {
    expect(exportFilename('My "Riff" #1 / test', new Date(2026, 0, 5), 'm4a')).toBe('My Riff 1 test - 2026-01-05.m4a');
    expect(exportFilename('Riff', new Date(2026, 0, 5), 'wav', 2)).toBe('Riff - 2026-01-05 (2).wav');
  });
  it('resample length', () => {
    expect(resampleLinear(new Float32Array(480), 48000, 44100)).toHaveLength(441);
  });
});

describe('latency calibration', () => {
  const sr = 48000;
  const click = makeClick(sr);
  const frames = [0.2, 0.7, 1.2, 1.7, 2.2].map((t) => Math.round(t * sr));
  function simulate(delayMs: number, noiseAmp: number, jitter = 0) {
    const rec = new Float32Array(3 * sr);
    let seed = 7;
    for (let i = 0; i < rec.length; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      rec[i] = ((seed / 4294967296) * 2 - 1) * noiseAmp;
    }
    frames.forEach((f, k) => {
      const d = Math.round(((delayMs + (k % 2 ? jitter : 0)) / 1000) * sr);
      for (let i = 0; i < click.length; i++) rec[f + d + i] += click[i] * 0.3;
    });
    return rec;
  }
  it('finds a 123 ms delay in noise', () => {
    const r = measureLatency(simulate(123, 0.02), frames, click, sr);
    expect(r.latencyMs).toBeCloseTo(123, 0);
    expect(r.ok).toBe(true);
  });
  it('rejects inconsistent measurements', () => {
    const r = measureLatency(simulate(80, 0.01, 20), frames, click, sr);
    expect(r.ok).toBe(false);
  });
  it('rejects silence', () => {
    const r = measureLatency(new Float32Array(3 * sr), frames, click, sr);
    expect(r.ok).toBe(false);
  });
});

describe('db', () => {
  it('stores songs, audio and pending chunks', async () => {
    const s = newSong([]);
    await db.putSong(s);
    expect((await db.listSongs()).map((x) => x.id)).toContain(s.id);
    await db.putAudio({ id: 'a1', sampleRate: 48000, length: 2, format: 'pcm16', pcm: new Int16Array([1, 2]).buffer });
    expect(await db.audioSize('a1')).toBe(4);
    await db.addPending({ songId: s.id, track: 1, start: 0, skip: 0, sampleRate: 48000, seq: 0, pcm: new ArrayBuffer(4) });
    expect(await db.allPending()).toHaveLength(1);
    await db.clearPending(s.id);
    expect(await db.allPending()).toHaveLength(0);
    await db.deleteAudio('a1');
    expect(await db.getAudio('a1')).toBeUndefined();
  });
});
