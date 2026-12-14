/** Minimal promise wrapper around IndexedDB. */
import type { Song } from './types';

export interface StoredAudio {
  id: string;
  sampleRate: number;
  length: number; // samples
  format: 'pcm16' | 'opus';
  /** pcm16: one ArrayBuffer. opus: encoded chunks. */
  pcm?: ArrayBuffer;
  chunks?: { data: ArrayBuffer; timestamp: number; duration: number }[];
}

export interface PendingChunk {
  key?: number;
  songId: string;
  track: number;
  /** Song time of the punch-in. */
  start: number;
  /** Samples to drop from the start (latency offset). */
  skip: number;
  sampleRate: number;
  seq: number;
  pcm: ArrayBuffer; // int16 mono
}

const DB_NAME = 'fourtrack';
const VERSION = 1;
let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('projects', { keyPath: 'id' });
      db.createObjectStore('audio', { keyPath: 'id' });
      db.createObjectStore('peaks');
      const p = db.createObjectStore('pending', { keyPath: 'key', autoIncrement: true });
      p.createIndex('song', 'songId');
      db.createObjectStore('kv');
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
  return dbp;
}

/** For tests. */
export function resetDbHandle() {
  dbp = null;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function store(name: string, mode: IDBTransactionMode = 'readonly') {
  return (await open()).transaction(name, mode).objectStore(name);
}

export const db = {
  async listSongs(): Promise<Song[]> {
    const all = (await req((await store('projects')).getAll())) as Song[];
    return all.sort((a, b) => b.updated - a.updated);
  },
  async getSong(id: string): Promise<Song | undefined> {
    return req((await store('projects')).get(id));
  },
  async putSong(s: Song) {
    await req((await store('projects', 'readwrite')).put(s));
  },
  async deleteSong(id: string) {
    await req((await store('projects', 'readwrite')).delete(id));
  },
  async getAudio(id: string): Promise<StoredAudio | undefined> {
    return req((await store('audio')).get(id));
  },
  async putAudio(a: StoredAudio) {
    await req((await store('audio', 'readwrite')).put(a));
  },
  async deleteAudio(id: string) {
    await req((await store('audio', 'readwrite')).delete(id));
    await req((await store('peaks', 'readwrite')).delete(id));
  },
  async allAudioIds(): Promise<string[]> {
    return (await req((await store('audio')).getAllKeys())) as string[];
  },
  async audioSize(id: string): Promise<number> {
    const a = await this.getAudio(id);
    if (!a) return 0;
    return a.pcm ? a.pcm.byteLength : (a.chunks ?? []).reduce((n, c) => n + c.data.byteLength, 0);
  },
  async getPeaks(id: string): Promise<Float32Array | undefined> {
    return req((await store('peaks')).get(id));
  },
  async putPeaks(id: string, p: Float32Array) {
    await req((await store('peaks', 'readwrite')).put(p, id));
  },
  async addPending(c: PendingChunk) {
    await req((await store('pending', 'readwrite')).add(c));
  },
  async allPending(): Promise<PendingChunk[]> {
    return req((await store('pending')).getAll());
  },
  async clearPending(songId: string) {
    const s = await store('pending', 'readwrite');
    const keys = await req(s.index('song').getAllKeys(songId));
    const s2 = await store('pending', 'readwrite');
    await Promise.all(keys.map((k) => req(s2.delete(k))));
  },
  async getKV<T>(k: string): Promise<T | undefined> {
    return req((await store('kv')).get(k));
  },
  async setKV(k: string, v: unknown) {
    await req((await store('kv', 'readwrite')).put(v, k));
  },
};
