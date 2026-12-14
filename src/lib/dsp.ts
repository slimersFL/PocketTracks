/** Small pure DSP/data helpers: PCM conversion, peaks, trim, WAV encoding. */

export function floatToInt16(f: Float32Array): Int16Array {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

export function int16ToFloat(i16: Int16Array): Float32Array {
  const out = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) out[i] = i16[i] / (i16[i] < 0 ? 32768 : 32767);
  return out;
}

export function concatFloat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Max-abs peaks at `perSec` buckets per second (for waveform drawing). */
export function computePeaks(data: Float32Array, sr: number, perSec = 100): Float32Array {
  const bucket = Math.max(1, Math.floor(sr / perSec));
  const out = new Float32Array(Math.ceil(data.length / bucket));
  for (let b = 0; b < out.length; b++) {
    let m = 0;
    const end = Math.min(data.length, (b + 1) * bucket);
    for (let i = b * bucket; i < end; i++) {
      const v = Math.abs(data[i]);
      if (v > m) m = v;
    }
    out[b] = m;
  }
  return out;
}

export const dbToGain = (db: number) => Math.pow(10, db / 20);
export const gainToDb = (g: number) => (g <= 0 ? -Infinity : 20 * Math.log10(g));

/**
 * End time (s) after trimming trailing audio below `thresholdDb`, keeping `tail` s.
 * Leading silence is kept. Never exceeds the input length.
 */
export function findTrimEnd(channels: Float32Array[], sr: number, thresholdDb = -60, tail = 0.5): number {
  const thr = dbToGain(thresholdDb);
  const len = channels[0]?.length ?? 0;
  let last = -1;
  for (const ch of channels)
    for (let i = len - 1; i > last; i--)
      if (Math.abs(ch[i]) > thr) {
        last = i;
        break;
      }
  if (last < 0) return 0;
  return Math.min(len / sr, (last + 1) / sr + tail);
}

/** 16-bit PCM WAV, interleaved. */
export function encodeWav(channels: Float32Array[], sr: number): ArrayBuffer {
  const nch = channels.length;
  const n = channels[0].length;
  const buf = new ArrayBuffer(44 + n * nch * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * nch * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, nch, true);
  v.setUint32(24, sr, true);
  v.setUint32(28, sr * nch * 2, true);
  v.setUint16(32, nch * 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * nch * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < nch; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      v.setInt16(o, s < 0 ? s * 32768 : s * 32767, true);
      o += 2;
    }
  return buf;
}

/** Linear resample (used only when stored audio's rate differs from the context's). */
export function resampleLinear(data: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return data;
  const n = Math.round((data.length * to) / from);
  const out = new Float32Array(n);
  const r = from / to;
  for (let i = 0; i < n; i++) {
    const x = i * r;
    const i0 = Math.floor(x);
    const f = x - i0;
    out[i] = (data[i0] ?? 0) * (1 - f) + (data[i0 + 1] ?? data[i0] ?? 0) * f;
  }
  return out;
}

/** Safe export filename: letters, digits, space, . _ - only. */
export function exportFilename(name: string, date: Date, ext: string, dup = 0): string {
  const clean = name.replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim() || 'Song';
  const d = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return `${clean} - ${d}${dup > 1 ? ` (${dup})` : ''}.${ext}`;
}
