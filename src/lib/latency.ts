/** Loopback latency calibration: play a click train, record it, cross-correlate. */

export const CAL_CLICKS = 5;
export const CAL_INTERVAL = 0.5; // s between clicks
export const CAL_MAX_LATENCY = 0.5; // s search window
export const CAL_MAX_SPREAD_MS = 5;

/** A 3 ms windowed noise burst — broadband, so correlation peaks sharply. */
export function makeClick(sr: number): Float32Array {
  const n = Math.max(16, Math.floor(sr * 0.003));
  const out = new Float32Array(n);
  let s = 12345;
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    out[i] = ((s / 4294967296) * 2 - 1) * w;
  }
  return out;
}

export interface LatencyResult {
  latencyMs: number;
  spreadMs: number;
  ok: boolean;
  lagsMs: number[];
}

/**
 * `recorded` starts at the same moment as frame 0 of the schedule; clicks were
 * scheduled at `clickFrames`. Returns the median delay between schedule and capture.
 */
export function measureLatency(recorded: Float32Array, clickFrames: number[], click: Float32Array, sr: number): LatencyResult {
  const maxLag = Math.floor(CAL_MAX_LATENCY * sr);
  const lags: number[] = [];
  let weak = 0;
  for (const cf of clickFrames) {
    let best = -Infinity;
    let bestLag = 0;
    let energySum = 0;
    let count = 0;
    for (let lag = 0; lag <= maxLag; lag++) {
      const base = cf + lag;
      if (base + click.length > recorded.length) break;
      let c = 0;
      for (let k = 0; k < click.length; k++) c += recorded[base + k] * click[k];
      c = Math.abs(c);
      energySum += c;
      count++;
      if (c > best) {
        best = c;
        bestLag = lag;
      }
    }
    if (count === 0) continue;
    // Peak must stand well above the average correlation level.
    if (best <= 1e-4 || best < (energySum / count) * 8) weak++;
    lags.push((bestLag / sr) * 1000);
  }
  if (lags.length === 0) return { latencyMs: 0, spreadMs: Infinity, ok: false, lagsMs: [] };
  const sorted = [...lags].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const spread = sorted[sorted.length - 1] - sorted[0];
  return {
    latencyMs: median,
    spreadMs: spread,
    ok: weak === 0 && spread <= CAL_MAX_SPREAD_MS && lags.length === clickFrames.length,
    lagsMs: lags,
  };
}
