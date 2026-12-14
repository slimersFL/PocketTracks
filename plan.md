# 4-Track Voice Notes — Specification

## 1. Purpose

A phone app for capturing song ideas quickly and getting them to bandmates easily. You lay down up to three audio parts over a simple drum beat, mix them, and export one small mixed audio file that is easy to email.

**Guiding rule:** if a feature makes the basic flow (open, record, export) slower or more confusing, it doesn't go in.

---

## 2. Platform and stack

| Decision | Choice |
|---|---|
| App type | Progressive Web App (PWA). One codebase for iPhone and Android, with no app store. |
| Hosting | GitHub Pages (static HTTPS). Works fully offline once loaded, through a service worker. |
| Language/build | TypeScript + Vite. A lightweight UI layer (Preact or vanilla) with no heavy framework. |
| Audio | Web Audio API. Mic capture uses an `AudioWorklet`. Export uses `MediaRecorder` (AAC) or `OfflineAudioContext` (WAV fallback). |
| Storage | IndexedDB for projects and audio. Call `navigator.storage.persist()` on first run. |
| Target browsers | iOS Safari 17+ (installed to the Home Screen) and Android Chrome (current). Desktop browsers work, but they are not a design target. |
| Orientation | Landscape only. The manifest sets `orientation: landscape`. iOS ignores this, so in portrait the app shows a full-screen "Rotate your phone" overlay. |

---

## 3. Core concepts

- **Song (project):** a name, a tempo, a time signature, a drum pattern, 4 tracks, mixer settings and export settings.
- **Tracks:**
  - **Track 1 is always Drums:** a step sequencer. It can't record audio and can't be armed.
  - **Tracks 2–4 are Audio:** mono recordings from the mic.
- **Timeline:** linear, with no length cap, like a tape 4-track. Recording starts wherever the playhead is.
- **Song end:** the end of the last audio region on any track. With no audio yet, the song is 4 bars of drums (adjustable). Playback stops at the song end, unless you are recording.
- **Region:** one recorded piece of audio placed at a start time on a track. A track is a list of regions that don't overlap.

---

## 4. Global transport

Always visible across the top bar:

- **Back to start** (⏮), **Play/Pause**, **Stop** (stopping also returns to where playback started), **Record** (●).
- **Position counter:** `bar:beat` as the main display, with `m:ss` smaller next to it.
- **Tempo:** 40–240 BPM. Tap it to type a value, or use +/− buttons.
- **Time signature:** 4/4, 3/4, 6/8 or 2/4.
- **Metronome** toggle: a click during playback and recording, accented on the downbeat. It is never exported.
- **Count-in** toggle (on by default): plays 1 bar of clicks before recording starts.

**Tempo lock:** once any audio track has a region, tempo and time signature lock and show a 🔒 icon. Tapping the lock explains why. They unlock again when every audio track is empty. Recorded audio is never time-stretched.

---

## 5. Recording

### 5.1 Flow
1. Tap **Arm** on one audio track. Only one track can be armed at a time, and arming a new one disarms the old.
2. Move the playhead anywhere (or leave it at the start).
3. Tap **Record**. The count-in plays, if it's on, and recording begins at the playhead.
4. You hear every unmuted track (including drums) and the metronome, if it's on. **The live mic is not played back to you.** Echoing it with browser latency would be distracting.
5. Tap **Stop** or **Record** again to finish.

### 5.2 Punch in/out
- Recording always replaces whatever is on the armed track from the punch-in point to the punch-out point. Earlier regions are trimmed or split around the new one, and nothing outside that range changes.
- Recording onto an empty track, from anywhere, works the same way.
- Recording past the current song end extends the song.

### 5.3 Mic settings
- Request the mic with `echoCancellation: false`, `noiseSuppression: false`, `autoGainControl: false` (music, not speech). iOS may partly ignore these.
- Mono capture at the device sample rate (usually 48 kHz).
- **Input meter** on the armed track, with peak hold and a red clip indicator.

### 5.4 Headphones
- On first record, a one-time tip appears: "Use wired headphones so the backing doesn't bleed into your recording."
- **Bluetooth headphones are not supported for overdubbing** (an extra 150–300 ms of latency that varies). The tip says so plainly.

### 5.5 Latency compensation
- **Auto calibration**, under Settings → Calibrate. It runs on first record and whenever the user asks. The phone plays a short click train through its speaker, records it through the mic, and measures the round-trip delay by cross-correlation. The result is stored per device.
  - It must be done with the speaker, not headphones. The screen tells the user this.
  - If the measurement isn't consistent (5 clicks, spread over 5 ms), ask the user to retry in a quieter room.
- **Manual fine-tune:** a global offset slider (±100 ms around the calibrated value) with a "test" loop that plays a recorded click against the drums, so you can align it by ear.
- **Per-track nudge:** ±50 ms in 1 ms steps, in the track's options, to fix a single take.
- The offset is applied when a take is stored (the region's start time is shifted), so playback and export always line up.
- If the audio output device changes (a `devicechange` event), show a banner suggesting recalibration.

### 5.6 Interruptions (call, lock screen, app switch, iOS audio interruption)
- Audio is saved to IndexedDB in **1-second chunks** while recording, so a crash or interruption loses at most about 1 s.
- On `visibilitychange` (hidden), `pagehide`, or the `AudioContext` entering `interrupted`/`suspended`: stop the transport and **keep the partial take** as a region, using the normal punch-replace rules up to the point of interruption.
- On return, show a toast: "Recording stopped at 1:23 — take kept. [Undo]".
- On launch, if a project holds an unfinished chunk set (the app was killed), finish it into a region and show the same toast.
- A **Screen Wake Lock** is held during playback, recording and export.

---

## 6. Drum sequencer (Track 1)

- **Kit:** 6 sounds: Kick, Snare, Closed Hat, Open Hat, Clap/Rim, Tom. These are short bundled mono samples, under 150 KB in total, cached offline.
- **One pattern, 1 bar long,** looping for the whole song.
- **Grid steps follow the time signature:** 16 for 4/4, 12 for 3/4, 12 for 6/8, 8 for 2/4.
- **Each step is on or off**, with an optional accent (long-press a step to toggle). There is no per-step velocity beyond that.
- **Presets** (pick one, then edit it freely): Rock, Half-time, Shuffle, Funk, Ballad, Four-on-the-floor, Waltz (3/4), 6/8 Groove, plus **Empty**. A preset only appears if it matches the current time signature.
- **Editor:** tap the drum track's lane to open a full-screen grid sheet. Playback keeps running while you edit, and changes are heard immediately.
- **Track controls:** volume, pan, mute and solo, the same as audio tracks.

---

## 7. Mixer and track controls

Each track has:

| Control | Notes |
|---|---|
| Name | Defaults: Drums, Track 2, Track 3, Track 4. Tap to rename (max 12 characters). |
| Color | 6 preset colors, used for the header and waveform. |
| Arm | Audio tracks only. |
| Mute / Solo | Standard rules: any solo mutes all non-soloed tracks. Several tracks can be soloed. |
| Volume | 0 to +6 dB, with a fader. Double-tap resets it to 0 dB. |
| Pan | Full left to full right. Double-tap resets it to center. |
| Meter | Playback level. On the armed track it shows the input level while recording. |

**Master bus:** a fixed **auto limiter** (ceiling −1 dBFS, fast attack). It is always on during playback **and** export, so what you hear is what gets exported. A small master meter sits next to the transport.

---

## 8. Screens and layout (landscape)

### 8.1 Song list (home)
- A list of songs: name, length, last edited, and storage size.
- Actions: **New**, **Rename**, **Duplicate**, **Delete** (with confirmation).
- New songs are auto-named "Idea YYYY-MM-DD #n" and open immediately.
- The total storage used is shown at the bottom.

### 8.2 Song screen, **Tape view** (default)
- Top bar: back to the song list, the song name, and the transport (section 4).
- 4 lanes. Each has a compact header on the left (color, name, Arm, M, S) and a **waveform** lane on the right. The drum lane shows a stylized pattern strip instead.
- **Tap or drag on the timeline ruler or a lane to seek.** Lanes scroll horizontally and follow the playhead during playback. Pinch zooms the timeline.
- Track options (⋯): rename, color, nudge, clear track, bounce.

### 8.3 Song screen, **Mixer view**
- A toggle in the top bar switches Tape ↔ Mixer.
- 4 vertical channel strips side by side, like a hardware 4-track: name, pan knob, meter, fader, M/S/Arm.
- The transport stays visible.

### 8.4 Export sheet
See section 10.

### 8.5 Settings
Latency calibration and fine-tune, install guide, storage info, and About.

### 8.6 UI rules
- Touch targets are at least 44 × 44 pt. The UI fits a 360 pt-tall landscape screen (small Android phones) without scrolling the transport.
- Dark theme by default, high contrast, and clear record-armed (red) states.
- Every destructive action asks for confirmation **or** can be undone. Never neither.

---

## 9. Editing

- **Undo (single level):** reverts the most recent destructive action: record, punch, interruption-kept take, clear track or bounce. The replaced audio is kept until the next destructive action, then deleted.
- **Clear track:** removes all regions on an audio track, or resets the drum pattern to Empty on Track 1. Asks for confirmation and can also be undone.
- **Bounce:**
  - Choose any source tracks, **including Drums**, and a destination track from 2–4. The destination must be one of the sources or empty.
  - The bounce is rendered offline (fast) using the current volume and mute settings and summed to **mono**, since tracks are mono. Pan is ignored, and the dialog says so.
  - Afterwards the source tracks are cleared (the drum pattern resets to Empty) and the destination holds the bounced audio at 0 dB with pan centered.
  - The tempo stays locked, because the bounced audio contains the drums.
  - Can be undone.

---

## 10. Export

### 10.1 Behavior
- Renders a **single mixed file** using the current volume, pan, mute, solo and limiter settings.
- **Range:** the whole song.
- **Options:**
  - **Trim silence** (on by default): cut trailing audio below −60 dBFS, keeping a 0.5 s tail. Leading silence is kept, so the timing feel is preserved.
  - **Mono** (off by default): about half the file size.
- **Filename:** `<Song name> - YYYY-MM-DD.m4a` (or `.wav`). Characters that aren't safe in filenames are stripped.
- **Delivery:** saved as a download. On iOS this opens the system file preview, where the user can choose Save to Files, Mail and so on. On Android it goes to Downloads. No share sheet is used for now.

### 10.2 Format and encoding
| Path | When | How | Size |
|---|---|---|---|
| **AAC/M4A** (primary) | `MediaRecorder.isTypeSupported('audio/mp4;codecs=mp4a.40.2')` | **Real-time render**: the mix plays into a `MediaStreamAudioDestinationNode` (with output to the speaker muted), which `MediaRecorder` captures. 128 kbps stereo or 64 kbps mono. | ~1 MB/min (stereo), ~0.5 MB/min (mono) |
| **WAV** (fallback) | No AAC support (some Android browsers) | Offline render (seconds), 16-bit, 44.1 kHz | ~10 MB/min (stereo), ~5 MB/min (mono). Mono is suggested automatically. |

- Real-time export shows a progress bar and a **Cancel** button, and says "Keep the app open — exporting takes as long as the song." The wake lock is held. If the app is backgrounded, the export is cancelled with a message, and no corrupt file is produced.
- Before a long AAC export, the estimated file size and time are shown.

---

## 11. Storage

- **IndexedDB layout:** `projects` (JSON metadata, the drum pattern, mixer settings, and region lists), `audio` (blobs keyed by region ID), `peaks` (waveform data per region), `pending` (in-progress recording chunks).
- **Region audio format:**
  - Preferred: compressed with **WebCodecs `AudioEncoder`** (Opus ~48 kbps mono, about 0.35 MB/min) where supported, decoded with `AudioDecoder`.
  - Fallback: **16-bit PCM mono** (~5.6 MB/min at 48 kHz).
  - The format is recorded per region, so mixed formats in one song are fine.
- **Waveform peaks** are computed when a take is stored (about 100 peaks/s), so lanes draw instantly without decoding audio.
- **Memory:** to play a song, every region is decoded into memory as mono Float32 (~11.5 MB per track-minute). Above about 20 minutes of total audio in one song, show a warning that playback may be unreliable on this phone. No hard cap.
- **Persistence:**
  - On first run, show an **"Add to Home Screen" guide** for the platform (iOS Share → Add to Home Screen; the Android install prompt) and call `navigator.storage.persist()`.
  - If the app isn't installed or persistence is denied, keep a dismissible banner: "Recordings could be cleared by your browser. Install the app to keep them safe."
  - Low storage (`navigator.storage.estimate()` reports less than 100 MB free): warn before recording.

---

## 12. Edge cases

| Case | Behavior |
|---|---|
| Mic permission denied | Record is disabled and a banner explains how to re-enable it in Settings for that platform. |
| No track armed when Record is tapped | Auto-arm the first empty audio track, or Track 2 if none are empty, and show a hint. |
| Record tapped with the drum track "armed" | Not possible: Track 1 has no Arm button. |
| Solo on a track with no audio | Allowed (silence). |
| Song with only drums | Export renders the drum length (default 4 bars, set in the drum editor). |
| Export of an empty song | The Export button is disabled. |
| Tempo change attempted while locked | The lock explanation appears, with a "Clear audio tracks to change tempo" hint. |
| Time signature change (unlocked) | The drum pattern is reset to the matching-length Empty pattern, after confirmation. |
| Headphones plugged in or removed mid-session | Playback continues and the recalibration banner appears. |
| App killed mid-recording | Recovered on next launch (section 5.6). |
| App update (service worker) | Updates only apply between sessions, never during recording or export. A "New version ready" toast appears. |
| Duplicate song names | Allowed. The filename gets a `(2)` suffix on export. |

---

## 13. Risks and tradeoffs

1. **Overdub timing in the browser (highest risk).** Latency differs by device and output route. Mitigation: AudioWorklet capture (sample-accurate start), auto calibration plus a manual fine-tune, per-track nudge, and no Bluetooth. **Do a feasibility spike first** on at least one iPhone and one mid-range Android.
2. **iOS PWA audio quirks.** The AudioContext is suspended on lock or background, `getUserMedia` constraints may be ignored, and downloads behave differently in standalone mode. Test early on a real device, not a simulator.
3. **AAC export availability on Android.** Chrome's MediaRecorder support for `audio/mp4` varies by version. The WAV fallback is the price of not shipping a large encoder.
4. **Real-time export is slow** (a 4-min song takes 4 min). This was an accepted tradeoff for a small app. Future option: WebCodecs `AudioEncoder` (AAC) + an MP4 muxer for fast export where supported.
5. **WebCodecs support for compressed storage** isn't universal. Where it's missing, the PCM fallback uses about 15× more space.
6. **Storage eviction** if the app isn't installed. Mitigated by the install guide and persistence request, but not guaranteed.
7. **Memory with long songs** (no cap). A warning is shown, not a block.
8. **Landscape-only on iOS** can only be enforced with an overlay, not a system lock.

---

## 14. Out of scope (v1)

Share sheet / direct email, exporting separate stems or the project for collaboration, multiple drum patterns or song sections, a list of takes, time-stretching, effects (reverb, EQ), live input monitoring, importing audio, cloud sync or accounts, loop regions, exporting a range, portrait layout.

---

## 15. Milestones

1. **Spike:** AudioWorklet recording + playback alignment + calibration on a real iPhone and Android phone. Confirm AAC `MediaRecorder` support and WebCodecs availability. *Go/no-go for the PWA approach.*
2. **Core engine:** transport, tempo/time signature, metronome, count-in, 3 audio tracks, regions, punch-in, IndexedDB chunked storage, interruption handling.
3. **Drums:** sequencer, kit, presets, grid editor.
4. **Mixer + UI:** Tape and Mixer views, waveforms, seek/zoom, meters, limiter, song list.
5. **Export:** AAC real-time path, WAV fallback, trim, mono, filename/download.
6. **Editing:** undo, clear, bounce.
7. **PWA polish:** offline caching, install guide, persistence, update flow, rotate overlay, edge cases.
8. **Device testing:** iPhone (2 models, iOS 17+) and Android (one flagship, one budget). Measure alignment, record for 10 minutes, interrupt during recording, and export a 5-minute song.

## 16. Acceptance criteria

- From opening a new song to an emailable file in under 60 seconds for a 20-second idea (not counting playing time).
- An overdub recorded on the test devices lines up with the drums within ±10 ms after calibration.
- A 3-minute stereo AAC export is ≤ 3.5 MB, and ≤ 1.8 MB in mono.
- Locking the screen mid-take keeps everything recorded up to that point.
- What you hear in the app matches the exported file (same levels, pan, mutes and limiter).

---

## 17. Implementation status (2026-12-13)

Verified with 28 unit tests and automated runs in headless Chrome on phone-sized landscape screens (667×375, 780×360, 844×390), using a fake microphone. **Nothing has been tested on a real iPhone or Android phone yet** (see Milestone 8).

### Milestone 1: Spike
- [x] AudioWorklet capture, with each block tagged by its exact context frame
- [x] Opus storage through WebCodecs. The codec delay is measured once per device (312 samples in Chrome), and test impulses come back at exactly 0 samples error.
- [x] AAC detection by **probing real output**, not `isTypeSupported`. *Found during testing:* Chrome accepts `audio/mp4` but writes Opus into it. The app now records 0.3 s once and checks the file for an AAC (`mp4a`) entry, and falls back to WAV otherwise.
- [x] Calibration algorithm (cross-correlation; checks a 123 ms delay in noise, and rejects silence and readings with jitter)
- [ ] **Go/no-go on real devices**: overdub alignment, whether AAC export works on Android Chrome, and iOS interruption behavior

### Milestone 2: Core engine
- [x] Transport: play/pause, stop (returns to start), back to start, seek, bar:beat + m:ss counter
- [x] Tempo 40–240, time signatures 4/4, 3/4, 6/8, 2/4, tempo lock once audio exists
- [x] Metronome (not exported) and 1-bar count-in
- [x] Recording with punch-in (splits and trims existing regions), auto-arm, latency compensation, per-track nudge
- [x] Saved in 1-second chunks while recording. An interrupted take is kept (tested: switching away from the app keeps the take and shows a toast). A killed app's take is recovered on the next launch (tested).

### Milestone 3: Drums
- [x] 6-sound kit, 9 presets filtered by time signature, grid editor with accents (long-press) and a playing-step highlight
- [x] Drum-only song length setting

### Milestone 4: Mixer + UI
- [x] Tape view: waveform lanes, tap to seek, drag the ruler to scrub, drag to scroll, pinch or buttons to zoom, playhead follow
- [x] Mixer view: pan, fader (−∞ to +6 dB), meters with clip hold, M/S/Arm
- [x] Master limiter on both playback and export, plus a master meter
- [x] Song list: new, rename, duplicate, delete, size, total storage

### Milestone 5: Export
- [x] Real-time AAC render, with progress, cancel, and cancel when the app is backgrounded
- [x] WAV fallback (fast offline render), with Mono pre-ticked
- [x] Trim silence (−60 dBFS, 0.5 s tail), mono, safe filename, download

### Milestone 6: Editing
- [x] Single-level undo (record / punch / interrupted take / clear / bounce)
- [x] Clear track / clear pattern
- [x] Bounce, drums included, to mono, with undo
- [x] Unused audio is deleted, checked across all songs, since duplicated songs share audio

### Milestone 7: PWA polish
- [x] Manifest (landscape), icons, service worker generated at build time. The app loads fully offline (tested).
- [x] Install guide on first run, persistent-storage request and banner
- [x] Portrait "rotate your phone" overlay, wake lock, notice when the audio device changes, warning for songs over 20 minutes, low-storage warning, mic-blocked banner
- [x] "New version ready" toast. A new version never applies mid-recording.

### Milestone 8: Device testing
- [ ] iPhone (2 models, iOS 17+) and Android (flagship + budget): alignment within ±10 ms, a 10-minute recording, screen lock mid-take, a 5-minute export, real AAC output size

### Deviations from the spec
- **Drum kit is synthesized in code** instead of bundled samples, so there's nothing to download.
- **No fine-tune "test loop."** The manual fine-tune slider has written guidance instead (late → move right, early → move left).
- **Narrow screens hide some top-bar buttons:**
  - Under 760 px wide: tempo −/+ (tap the BPM to type a value) and the master meter.
  - Under 700 px wide: count-in and undo. Count-in and metronome are also in Settings, and undo is on every destructive-action toast.
- **The song name sits above the track headers**, not in the top bar.
- **Toasts appear at the top** of the screen so they don't cover the controls.
- **The limiter is approximated** with a DynamicsCompressor (−3 dB threshold, 20:1 ratio, 2 ms attack), not a true −1 dBFS brickwall.
- **In 6/8, BPM counts dotted quarters.**
