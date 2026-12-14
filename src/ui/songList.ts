import { h, confirmDialog, prompt, fmtBytes, toast } from './dom';
import { store } from '../store';
import { db } from '../lib/db';
import { newSong, duplicateSong } from '../lib/song';
import { songEnd } from '../lib/regions';
import { formatTime } from '../lib/timing';
import { openSettings } from './sheets';

export function songList(onOpen: (id: string) => void): HTMLElement {
  const list = h('ul', { class: 'songs' });
  const total = h('p', { class: 'hint total' });
  const el = h('div', { class: 'song-list' },
    h('header', {}, h('h1', {}, '4-Track'),
      h('button', { class: 'tbtn', 'aria-label': 'Settings', onclick: () => openSettings() }, '⚙'),
      h('button', { class: 'primary big', onclick: async () => {
        const songs = await db.listSongs();
        const s = newSong(songs.map((x) => x.name));
        await db.putSong(s);
        onOpen(s.id);
      } }, '+ New song')),
    list, total);

  async function render() {
    const songs = await db.listSongs();
    const names = songs.map((s) => s.name);
    list.replaceChildren(...(songs.length ? [] : [h('li', { class: 'empty' }, 'No songs yet. Tap "+ New song" to start an idea.')]));
    let sum = 0;
    for (const s of songs) {
      const size = h('span', {}, '…');
      const li = h('li', {},
        h('button', { class: 'song-open', onclick: () => onOpen(s.id) },
          h('strong', {}, s.name),
          h('span', { class: 'meta' }, `${formatTime(songEnd(s))} · ${new Date(s.updated).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · `, size)),
        h('button', { onclick: async () => {
          const n = await prompt('Rename song', s.name);
          if (n) { await db.putSong({ ...s, name: n, updated: Date.now() }); void render(); }
        } }, 'Rename'),
        h('button', { onclick: async () => { await db.putSong(duplicateSong(s, names)); void render(); } }, 'Duplicate'),
        h('button', { class: 'danger', onclick: async () => {
          if (!(await confirmDialog(`Delete "${s.name}"? This can't be undone.`, 'Delete', true))) return;
          await db.deleteSong(s.id);
          await db.clearPending(s.id);
          await store.gc();
          toast('Song deleted');
          void render();
        } }, 'Delete'));
      list.append(li);
      store.songSize(s).then((n) => { size.textContent = fmtBytes(n); sum += n; total.textContent = `Recordings use ${fmtBytes(sum)}.`; });
    }
    const est = await navigator.storage?.estimate?.().catch(() => null);
    if (est?.usage !== undefined && !songs.length) total.textContent = `Storage used: ${fmtBytes(est.usage)}.`;
  }
  void render();
  return el;
}
