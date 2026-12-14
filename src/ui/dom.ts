/** Tiny DOM helpers: element builder, toasts, sheets, confirm, sliders. */

type Attrs = Record<string, unknown> & { class?: string; style?: string };
type Child = Node | string | number | null | undefined | false | Child[];

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (c: Child) => {
    if (Array.isArray(c)) c.forEach(add);
    else if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  };
  children.forEach(add);
  return el;
}

// ---------- Toasts ----------
let toastHost: HTMLElement | null = null;
export function toast(msg: string, action?: { label: string; run: () => void }, ms = 4500) {
  if (!toastHost) {
    toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastHost);
  }
  const t = h('div', { class: 'toast' }, h('span', {}, msg));
  if (action)
    t.append(
      h('button', {
        class: 'toast-action',
        onclick: () => {
          action.run();
          t.remove();
        },
      }, action.label),
    );
  toastHost.append(t);
  setTimeout(() => t.remove(), action ? ms + 2500 : ms);
}

// ---------- Banners (persistent, dismissible) ----------
export function banner(id: string, msg: string, action?: { label: string; run: () => void }) {
  if (document.getElementById(id)) return;
  const host = document.getElementById('banners')!;
  const b = h('div', { class: 'banner', id }, h('span', {}, msg));
  if (action) b.append(h('button', { onclick: () => { action.run(); b.remove(); } }, action.label));
  b.append(h('button', { class: 'banner-x', 'aria-label': 'Dismiss', onclick: () => b.remove() }, '✕'));
  host.append(b);
}
export const removeBanner = (id: string) => document.getElementById(id)?.remove();

// ---------- Sheets (modal panels) ----------
export function sheet(title: string, body: Node, opts: { full?: boolean; onClose?: () => void; actions?: Node[] } = {}) {
  const close = () => {
    wrap.remove();
    opts.onClose?.();
  };
  const panel = h(
    'div',
    { class: `sheet${opts.full ? ' full' : ''}`, role: 'dialog', 'aria-label': title },
    h('header', {}, h('h2', {}, title), ...(opts.actions ?? []), h('button', { class: 'icon', 'aria-label': 'Close', onclick: close }, '✕')),
    h('div', { class: 'sheet-body' }, body),
  );
  const wrap = h('div', { class: 'scrim', onclick: (e: Event) => e.target === wrap && close() }, panel);
  document.body.append(wrap);
  return { close, el: panel };
}

export function confirmDialog(msg: string, okLabel = 'OK', danger = false): Promise<boolean> {
  return new Promise((res) => {
    let done = false;
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      s.close();
      res(v);
    };
    const body = h(
      'div',
      { class: 'confirm' },
      h('p', {}, msg),
      h('div', { class: 'row end' },
        h('button', { onclick: () => finish(false) }, 'Cancel'),
        h('button', { class: danger ? 'danger' : 'primary', onclick: () => finish(true) }, okLabel)),
    );
    const s = sheet('Confirm', body, { onClose: () => finish(false) });
  });
}

export function prompt(title: string, value: string, max = 60): Promise<string | null> {
  return new Promise((res) => {
    let done = false;
    const input = h('input', { type: 'text', value, maxlength: max, class: 'text' });
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      s.close();
      res(v);
    };
    const body = h('form', { class: 'confirm', onsubmit: (e: Event) => { e.preventDefault(); finish(input.value.trim() || null); } },
      input,
      h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => finish(null) }, 'Cancel'), h('button', { class: 'primary', type: 'submit' }, 'Save')));
    const s = sheet(title, body, { onClose: () => finish(null) });
    setTimeout(() => input.select(), 50);
  });
}

// ---------- Slider (fader / pan) ----------
export interface SliderOpts {
  vertical?: boolean;
  value: number; // 0..1
  onInput: (v: number) => void;
  onReset?: () => void;
  label: string;
  className?: string;
}

/** Pointer-driven slider. Double-tap resets. Works the same on iOS and Android. */
export function slider(o: SliderOpts) {
  const thumb = h('div', { class: 'thumb' });
  const fill = h('div', { class: 'fill' });
  const el = h('div', {
    class: `slider ${o.vertical ? 'v' : 'hz'} ${o.className ?? ''}`,
    role: 'slider',
    tabindex: 0,
    'aria-label': o.label,
  }, fill, thumb);
  let value = o.value;
  const set = (v: number) => {
    value = Math.min(1, Math.max(0, v));
    const pct = `${value * 100}%`;
    if (o.vertical) {
      thumb.style.bottom = `calc(${pct} - 14px)`;
      fill.style.height = pct;
    } else {
      thumb.style.left = `calc(${pct} - 14px)`;
      fill.style.width = pct;
    }
    el.setAttribute('aria-valuenow', value.toFixed(2));
  };
  set(value);
  const fromEvent = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    return o.vertical ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
  };
  let lastTap = 0;
  el.addEventListener('pointerdown', (e) => {
    const now = Date.now();
    if (now - lastTap < 300 && o.onReset) {
      o.onReset();
      lastTap = 0;
      return;
    }
    lastTap = now;
    el.setPointerCapture(e.pointerId);
    set(fromEvent(e));
    o.onInput(value);
    const move = (ev: PointerEvent) => {
      set(fromEvent(ev));
      o.onInput(value);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
  el.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 0.02 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -0.02 : 0;
    if (d) {
      set(value + d);
      o.onInput(value);
      e.preventDefault();
    }
  });
  return { el, set };
}

/** Volume fader mapping: gain = 2·p² → p=1 is +6 dB, p≈0.707 is 0 dB, p=0 is silence. */
export const faderToDb = (p: number) => (p <= 0.001 ? -100 : 20 * Math.log10(2 * p * p));
export const dbToFader = (db: number) => (db <= -99 ? 0 : Math.sqrt(Math.pow(10, db / 20) / 2));

export function longPress(el: HTMLElement, onTap: () => void, onLong: () => void, ms = 450) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let fired = false;
  el.addEventListener('pointerdown', () => {
    fired = false;
    timer = setTimeout(() => {
      fired = true;
      onLong();
    }, ms);
  });
  const cancel = () => timer && clearTimeout(timer);
  el.addEventListener('pointerup', () => {
    cancel();
    if (!fired) onTap();
  });
  el.addEventListener('pointerleave', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

export const fmtBytes = (n: number) =>
  n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
