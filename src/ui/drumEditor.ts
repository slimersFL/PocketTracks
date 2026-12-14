import { h, sheet, longPress, prompt } from './dom';
import { store } from '../store';
import { DRUM_SOUNDS, presetsFor, patternFromPreset, emptyPattern, toggleStep } from '../lib/drums';
import { stepDur, stepsPerBar, SIG_INFO } from '../lib/timing';
import { MAX_DRUM_BARS } from '../lib/regions';

export function openDrumEditor() {
  const s0 = store.song!;
  const n = stepsPerBar(s0.sig);
  const perBeat = SIG_INFO[s0.sig].stepsPerBeat;
  const cells: HTMLButtonElement[][] = [];

  const grid = h('div', { class: 'drum-grid', style: `--steps:${n}` });
  DRUM_SOUNDS.forEach((name, si) => {
    grid.append(h('div', { class: 'drum-label' }, name));
    cells[si] = [];
    for (let st = 0; st < n; st++) {
      const c = h('button', {
        class: `cell${Math.floor(st / perBeat) % 2 ? ' alt' : ''}`,
        'aria-label': `${name} step ${st + 1}`,
      });
      longPress(
        c,
        () => store.update((s) => ({ ...s, pattern: toggleStep(s.pattern, si, st) })),
        () => store.update((s) => ({ ...s, pattern: toggleStep(s.pattern, si, st, true) })),
      );
      cells[si].push(c);
      grid.append(c);
    }
  });

  const presetSel = h('select', {
    'aria-label': 'Preset',
    onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value;
      if (!v) return;
      store.update((s) => ({
        ...s,
        pattern: v === '__empty' ? emptyPattern(s.sig) : patternFromPreset(presetsFor(s.sig).find((p) => p.name === v)!),
      }));
      (e.target as HTMLSelectElement).value = '';
    },
  },
    h('option', { value: '' }, 'Load preset…'),
    presetsFor(s0.sig).map((p) => h('option', { value: p.name }, p.name)),
    h('option', { value: '__empty' }, 'Empty'));

  const setBars = (n: number) => store.update((s) => ({ ...s, drumBars: Math.min(MAX_DRUM_BARS, Math.max(1, Math.round(n))) }));
  const barsLabel = h('button', { class: 'bars-val', 'aria-label': 'Drum length in bars', onclick: async () => {
    const v = await prompt(`Drum length (1–${MAX_DRUM_BARS} bars)`, String(store.song!.drumBars), 3);
    if (v && !isNaN(+v)) setBars(+v);
  } });
  const bars = h('div', { class: 'bars', title: 'How many bars the drums play. The song ends at the drums or the last recording, whichever is later.' }, 'Length',
    h('button', { class: 'small', 'aria-label': 'Fewer bars', onclick: () => setBars(store.song!.drumBars - 1) }, '−'),
    barsLabel,
    h('button', { class: 'small', 'aria-label': 'More bars', onclick: () => setBars(store.song!.drumBars + 1) }, '+'));

  const body = h('div', { class: 'drum-editor' },
    h('p', { class: 'hint' }, 'Tap a step to toggle it. Long-press for an accent. Length sets how many bars the drums play — tap the number to type it.'), grid);

  let raf = 0;
  const paint = () => {
    const s = store.song;
    if (!s) return;
    s.pattern.steps.forEach((row, si) => row.forEach((v, st) => {
      const c = cells[si]?.[st];
      if (c) c.dataset.v = String(v);
    }));
    barsLabel.textContent = `${s.drumBars} bar${s.drumBars === 1 ? '' : 's'}`;
  };
  const loop = () => {
    const s = store.song;
    if (s && store.engine.playing) {
      const step = Math.floor(store.engine.position() / stepDur(s.bpm, s.sig) + 1e-6) % n;
      grid.querySelectorAll('.cell.now').forEach((c) => c.classList.remove('now'));
      cells.forEach((row) => row[step]?.classList.add('now'));
    }
    raf = requestAnimationFrame(loop);
  };
  const unsub = store.subscribe(paint);
  paint();
  loop();
  sheet('Drums', body, {
    full: true,
    actions: [presetSel, bars],
    onClose: () => {
      unsub();
      cancelAnimationFrame(raf);
    },
  });
}
