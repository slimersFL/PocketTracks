import { defineConfig, type Plugin } from 'vite';
import { createHash } from 'node:crypto';

/** Emits sw.js listing every built file, with a content-hash cache version. */
function serviceWorker(): Plugin {
  return {
    name: 'fourtrack-sw',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = ['./', ...Object.keys(bundle).map((f) => `./${f}`), './capture-worklet.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
      const version = createHash('sha1').update(files.join()).digest('hex').slice(0, 10);
      const sw = `const CACHE='fourtrack-${version}';const FILES=${JSON.stringify(files)};
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES))));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('message',e=>{if(e.data==='skipWaiting')self.skipWaiting();});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;const u=new URL(e.request.url);if(u.origin!==location.origin)return;
e.respondWith(caches.match(e.request,{ignoreSearch:true}).then(r=>r||(e.request.mode==='navigate'?caches.match('./'):null)).then(r=>r||fetch(e.request)));});`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: sw });
    },
  };
}

export default defineConfig({ base: './', server: { port: 5199 }, plugins: [serviceWorker()], build: { target: 'es2022' } });
