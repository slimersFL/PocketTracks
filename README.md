# 4-Track Voice Notes

A phone web app (PWA) for sketching song ideas: one drum track plus three audio tracks, a simple mixer, and a one-tap export of a small mixed file to email to your band. The full spec is in `plan.md`.

## Run locally

```bash
npm install
npm run dev      # http://localhost:5173 (microphone works on localhost)
npm test         # unit tests
npm run build    # production build in dist/
```

To try it on a phone during development, the page must be served over **HTTPS**, because browsers block the microphone on plain HTTP except on localhost. Deploying to GitHub Pages is the easiest way.

## Deploy to GitHub Pages

1. Push this folder to a GitHub repo, on the `main` branch.
2. In the repo, go to **Settings → Pages → Source** and choose **GitHub Actions**.
3. Each push to `main` runs the tests, builds, and publishes to `https://<you>.github.io/<repo>/`.

All paths are relative (`base: './'`), so the app works from any sub-path.

## Layout

| Path | What |
|---|---|
| `src/lib/` | Pure logic with unit tests: timing, punch-in regions, drums/presets, synthesized kit, DSP (WAV, trim, peaks), latency cross-correlation, song model, IndexedDB |
| `src/audio/graph.ts` | Mixer graph + drum/region scheduling shared by playback, offline render, bounce and export |
| `src/audio/engine.ts` | Live transport, metronome, count-in, mic capture, calibration, real-time AAC export, AAC probe |
| `src/audio/codec.ts` | Opus (WebCodecs) or 16-bit PCM storage, with sample-exact codec-delay correction |
| `public/capture-worklet.js` | AudioWorklet that tags mic samples with their exact frame |
| `src/store.ts` | Takes, crash recovery, undo, clear, bounce, export, audio clean-up |
| `src/ui/` | Song list, Tape/Mixer views, drum editor, sheets |
| `vite.config.ts` | Generates `sw.js` (offline cache) at build time |
