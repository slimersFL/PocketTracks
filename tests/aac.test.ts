import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { looksLikeAacMp4 } from '../src/audio/engine';

describe('AAC detection', () => {
  it('accepts a real AAC .m4a and rejects Opus-in-MP4', () => {
    expect(looksLikeAacMp4(new Uint8Array(readFileSync(new URL('./fixtures/aac.m4a', import.meta.url))))).toBe(true);
    expect(looksLikeAacMp4(new Uint8Array(readFileSync(new URL('./fixtures/opus.mp4', import.meta.url))))).toBe(false);
  });
});
