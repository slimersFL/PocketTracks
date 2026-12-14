/**
 * Region audio storage: Opus via WebCodecs where supported (~0.35 MB/min),
 * else 16-bit PCM (~5.6 MB/min). Encoder priming delay is measured once per
 * device with an impulse round-trip and removed on decode, so timing stays exact.
 */
import type { StoredAudio } from '../lib/db';
import { floatToInt16, int16ToFloat, concatFloat } from '../lib/dsp';
import { newId } from '../lib/regions';

const BITRATE = 48000;
let opusOk: Promise<boolean> | null = null;
let priming: number | null = null;

export function opusSupported(sr: number): Promise<boolean> {
  if (!opusOk) {
    opusOk = (async () => {
      try {
        if (typeof AudioEncoder === 'undefined' || typeof AudioDecoder === 'undefined') return false;
        const e = await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate: sr, numberOfChannels: 1, bitrate: BITRATE });
        const d = await AudioDecoder.isConfigSupported({ codec: 'opus', sampleRate: sr, numberOfChannels: 1 });
        if (!e.supported || !d.supported) return false;
        priming = await measurePriming(sr);
        return priming !== null;
      } catch {
        return false;
      }
    })();
  }
  return opusOk;
}

async function rawEncode(data: Float32Array, sr: number): Promise<StoredAudio['chunks']> {
  const chunks: NonNullable<StoredAudio['chunks']> = [];
  let err: unknown = null;
  const enc = new AudioEncoder({
    output: (c) => {
      const buf = new ArrayBuffer(c.byteLength);
      c.copyTo(buf);
      chunks.push({ data: buf, timestamp: c.timestamp, duration: c.duration ?? 0 });
    },
    error: (e) => (err = e),
  });
  enc.configure({ codec: 'opus', sampleRate: sr, numberOfChannels: 1, bitrate: BITRATE });
  const block = sr; // 1 s blocks
  for (let i = 0; i < data.length; i += block) {
    const part = data.subarray(i, Math.min(data.length, i + block));
    const ad = new AudioData({
      format: 'f32-planar',
      sampleRate: sr,
      numberOfFrames: part.length,
      numberOfChannels: 1,
      timestamp: Math.round((i / sr) * 1e6),
      data: part.slice(),
    });
    enc.encode(ad);
    ad.close();
  }
  await enc.flush();
  enc.close();
  if (err) throw err;
  return chunks;
}

async function rawDecode(chunks: NonNullable<StoredAudio['chunks']>, sr: number): Promise<Float32Array> {
  const parts: Float32Array[] = [];
  let err: unknown = null;
  const dec = new AudioDecoder({
    output: (ad) => {
      const f = new Float32Array(ad.numberOfFrames);
      ad.copyTo(f, { planeIndex: 0, format: 'f32-planar' });
      parts.push(f);
      ad.close();
    },
    error: (e) => (err = e),
  });
  dec.configure({ codec: 'opus', sampleRate: sr, numberOfChannels: 1 });
  for (const c of chunks) dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: c.timestamp, duration: c.duration, data: c.data }));
  await dec.flush();
  dec.close();
  if (err) throw err;
  return concatFloat(parts);
}

/** Encode an impulse, decode, and find where it lands: that is the codec delay. */
async function measurePriming(sr: number): Promise<number | null> {
  const n = sr;
  const sig = new Float32Array(n);
  const at = Math.floor(sr * 0.25);
  sig[at] = 0.9;
  const back = await rawDecode((await rawEncode(sig, sr))!, sr);
  let best = 0;
  let idx = -1;
  for (let i = 0; i < back.length; i++)
    if (Math.abs(back[i]) > best) {
      best = Math.abs(back[i]);
      idx = i;
    }
  if (idx < 0 || best < 0.1) return null;
  return idx - at;
}

export async function encodeAudio(data: Float32Array, sr: number): Promise<StoredAudio> {
  const id = newId();
  if (await opusSupported(sr)) {
    try {
      const chunks = await rawEncode(data, sr);
      return { id, sampleRate: sr, length: data.length, format: 'opus', chunks };
    } catch {
      /* fall through to PCM */
    }
  }
  return { id, sampleRate: sr, length: data.length, format: 'pcm16', pcm: floatToInt16(data).buffer as ArrayBuffer };
}

export async function decodeAudio(a: StoredAudio): Promise<Float32Array> {
  if (a.format === 'pcm16') return int16ToFloat(new Int16Array(a.pcm!));
  await opusSupported(a.sampleRate);
  const raw = await rawDecode(a.chunks!, a.sampleRate);
  const skip = Math.max(0, priming ?? 0);
  const out = new Float32Array(a.length);
  out.set(raw.subarray(skip, skip + a.length));
  return out;
}

export const codecPriming = () => priming;
