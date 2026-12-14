/** Procedurally synthesized drum kit: no sample downloads, deterministic output. */

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2147483648 - 1;
  };
}

function sweep(sr: number, len: number, f0: number, f1: number, decay: number, amp = 1) {
  const n = Math.floor(sr * len);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = f1 + (f0 - f1) * Math.exp(-t * 30);
    phase += (2 * Math.PI * f) / sr;
    out[i] = Math.sin(phase) * Math.exp(-t / decay) * amp;
  }
  return out;
}

function noise(sr: number, len: number, decay: number, seed: number, hp: boolean) {
  const n = Math.floor(sr * len);
  const out = new Float32Array(n);
  const r = rng(seed);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const x = r();
    out[i] = (hp ? x - prev : x) * Math.exp(-i / sr / decay);
    prev = x;
  }
  return out;
}

function mixInto(a: Float32Array, b: Float32Array, gain: number) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) a[i] += b[i] * gain;
  return a;
}

function fadeOut(a: Float32Array, sr: number) {
  const n = Math.min(a.length, Math.floor(sr * 0.005));
  for (let i = 0; i < n; i++) a[a.length - 1 - i] *= i / n;
  return a;
}

export function synthKit(sr: number): Float32Array[] {
  const kick = sweep(sr, 0.45, 160, 48, 0.12, 1);
  mixInto(kick, noise(sr, 0.01, 0.002, 1, true), 0.3);

  const snare = noise(sr, 0.25, 0.06, 2, false);
  mixInto(snare, sweep(sr, 0.25, 220, 180, 0.05), 0.5);
  for (let i = 0; i < snare.length; i++) snare[i] *= 0.6;

  const ch = noise(sr, 0.06, 0.015, 3, true);
  for (let i = 0; i < ch.length; i++) ch[i] *= 0.35;
  const oh = noise(sr, 0.4, 0.12, 4, true);
  for (let i = 0; i < oh.length; i++) oh[i] *= 0.3;

  const clap = new Float32Array(Math.floor(sr * 0.25));
  for (const [k, d] of [[0, 0.004], [0.012, 0.004], [0.024, 0.05]] as const) {
    const burst = noise(sr, 0.22, d, 5 + k * 1000, true);
    const off = Math.floor(k * sr);
    for (let i = 0; i < burst.length && off + i < clap.length; i++) clap[off + i] += burst[i] * 0.5;
  }

  const tom = sweep(sr, 0.4, 210, 110, 0.12, 0.8);

  return [kick, snare, ch, oh, clap, tom].map((s) => fadeOut(s, sr));
}
