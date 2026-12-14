import './style.css';
import { h, toast, banner } from './ui/dom';
import { store } from './store';
import { db } from './lib/db';
import { formatTime } from './lib/timing';
import { songList } from './ui/songList';
import { songView, ui } from './ui/songView';
import { loadLatency, openInstallGuide, isStandalone } from './ui/sheets';
import { wake } from './ui/wake';

const app = document.getElementById('app')!;
let current: { destroy?: () => void } | null = null;

async function showList() {
  current?.destroy?.();
  await store.close();
  ui.armed = -1;
  current = null;
  app.replaceChildren(songList(openSong));
  history.replaceState(null, '', location.pathname);
}

async function openSong(id: string) {
  current?.destroy?.();
  await store.open(id);
  if (!store.song) return showList();
  const v = songView(() => void showList());
  current = v;
  app.replaceChildren(v.el);
  history.replaceState(null, '', `${location.pathname}#song=${id}`);
  warnLongSong();
}

function warnLongSong() {
  const s = store.song!;
  const total = s.tracks.reduce((n, t) => n + t.regions.reduce((m, r) => m + r.duration, 0), 0);
  if (total > 20 * 60) banner('b-long', 'This song has over 20 minutes of audio. Playback may be unreliable on some phones — consider bouncing tracks.');
}

// ---------- Stop handling: finish takes, keep partial takes on interruption ----------
store.engine.onStop = async (reason) => {
  wake.off();
  const take = await store.engine.finishCapture();
  if (take) {
    await store.commitTake(take);
    if (reason === 'interrupted')
      toast(`Recording stopped at ${formatTime(take.start + take.data.length / take.sampleRate)} — take kept.`, { label: 'Undo', run: () => store.undo() }, 8000);
  }
  store.emit();
};

const interrupt = () => {
  if (store.engine.playing) store.engine.stop('interrupted');
};
document.addEventListener('visibilitychange', () => document.hidden && interrupt());
addEventListener('pagehide', () => {
  interrupt();
  void store.flush();
});
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  if (store.engine.ctx) banner('b-device', 'Audio device changed. If recordings sound out of time, recalibrate in Settings ⚙.');
});

// ---------- Boot ----------
async function boot() {
  app.before(h('div', { id: 'banners' }));
  document.body.append(h('div', { class: 'rotate' }, h('div', {}, h('div', { class: 'rotate-icon' }, '⤾'), h('p', {}, 'Rotate your phone to landscape'))));

  const lat = await loadLatency();
  store.engine.latency = ((lat.calMs ?? 0) + lat.manualMs) / 1000;
  store.engine.metronome = (await db.getKV<boolean>('metronome')) ?? false;
  store.engine.countIn = (await db.getKV<boolean>('countIn')) ?? true;

  const recovered = await store.recoverPending().catch(() => []);
  for (const r of recovered) toast(`Recovered an unfinished recording (stopped at ${formatTime(r.at)}).`, { label: 'Undo', run: async () => { await openSong(r.songId); store.undo(); } }, 8000);

  const m = /song=([^&]+)/.exec(location.hash);
  if (m && (await db.getSong(m[1]))) await openSong(m[1]);
  else await showList();

  if (!(await db.getKV('firstRun'))) {
    await db.setKV('firstRun', true);
    if (!isStandalone()) openInstallGuide();
  }
  const persisted = (await navigator.storage?.persisted?.().catch(() => false)) || (await navigator.storage?.persist?.().catch(() => false));
  if (!persisted && !isStandalone())
    banner('b-persist', 'Recordings could be cleared by your browser. Install the app to keep them safe.', { label: 'How', run: openInstallGuide });

  registerSW();
}

function registerSW() {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    const notify = (w: ServiceWorker | null) => {
      if (!w) return;
      w.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller)
          toast('New version ready — it will load next time you open the app.', {
            label: 'Reload now',
            run: () => {
              if (store.engine.capture) return toast('Finish recording first.');
              w.postMessage('skipWaiting');
              location.reload();
            },
          }, 8000);
      });
    };
    notify(reg.installing);
    reg.addEventListener('updatefound', () => notify(reg.installing));
  }).catch(() => {});
}

void boot();
