/**
 * t-589 — the Stapler puck's renderer. Plain DOM, no framework: a small face you
 * can drag by any part of it but its centre (t-598), and click on that centre to
 * open a ring of four actions.
 *
 *   mic     click to record, click again (the face or the mic) to send: the bytes go
 *           to main, which transcribes them and queues the text for Michael
 *   screen  main captures the display under the puck and sends it to Michael
 *   camera  shown, disabled ("soon")
 *   eye     shown, disabled ("soon")
 *
 * No network from here: the page's CSP has connect-src 'none', and the only calls
 * out are the four on `window.stapler`. Every word it shows comes from `tr()` — the
 * user's language, delivered by main in `hello` (t-589 B, ./copy.ts).
 */
import './puck.css';
import { PUCK_ACTIONS, type PuckActionId } from '../../../shared/stapler';
import { makeTr, failureText, type PuckCopy } from './copy';

type Mode = 'idle' | 'recording' | 'busy';

/** Longest dictation before it sends itself (Groq's cap is far above this). */
const MAX_RECORDING_MS = 120_000;

const ICONS: Record<PuckActionId, string> = {
  mic: '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6"/>',
  screen: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>',
  camera: '<path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  eye: '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'
};

let tr = makeTr(null, 'Michael');
let open = false;
let mode: Mode = 'idle';
let recorder: MediaRecorder | null = null;
let stream: MediaStream | null = null;
let chunks: Blob[] = [];
let stopTimer: ReturnType<typeof setTimeout> | null = null;
let noteTimer: ReturnType<typeof setTimeout> | null = null;

const root = document.getElementById('stapler')!;
const stage = el('div', 'stage');
const ring = el('div', 'ring');
const body = el('div', 'body');
const face = el('button', 'face') as HTMLButtonElement;
const note = el('div', 'note');
// t-598b: a pointer cancel, shown while recording. Where the puck cannot take focus
// (Wayland) it gets no keys, so Escape alone would leave "send" as the only way out.
const cancel = el('button', 'cancel') as HTMLButtonElement;
face.type = 'button';
face.innerHTML = '<span class="eye l"></span><span class="eye r"></span><span class="mouth"></span>';
cancel.type = 'button';
cancel.textContent = '✕';
body.append(face);
stage.append(ring, body, cancel, note);
root.append(stage);

const buttons = new Map<PuckActionId, HTMLButtonElement>();
const soonBadges: HTMLElement[] = [];
for (const a of PUCK_ACTIONS) {
  const b = el('button', `act act-${a.id}`) as HTMLButtonElement;
  b.type = 'button';
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[a.id]}</svg>`;
  b.disabled = !a.enabled;
  if (!a.enabled) { const s = el('span', 'soon'); soonBadges.push(s); b.append(s); }
  b.addEventListener('click', () => { void act(a.id); });
  buttons.set(a.id, b);
  ring.append(b);
}
label();

face.addEventListener('click', () => {
  if (mode === 'recording') { stopRecording(); return; }
  if (mode === 'busy') return;
  void setOpen(!open);
});
cancel.addEventListener('click', () => { if (mode === 'recording') cancelRecording(); });
// A right-click on the face cancels too (and never opens a menu).
face.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (mode === 'recording') cancelRecording();
});
// Escape, where the window takes keys (it is focusable everywhere but Wayland).
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (mode === 'recording') cancelRecording();
  else if (mode === 'idle') void setOpen(false);
});

void window.stapler.hello().then((h: { godName: string; copy: PuckCopy | null; lang?: string; dir?: string; placement?: string }) => {
  tr = makeTr(h.copy, h.godName || 'Michael');
  // t-598: the page takes the language and direction of its words (ar → rtl). Only the
  // text follows it: the ring is placed with physical offsets and never mirrors.
  if (h.lang) document.documentElement.lang = h.lang;
  if (h.dir === 'rtl' || h.dir === 'ltr') document.documentElement.dir = h.dir;
  // Where the compositor places the window, it grows from its top-left: puck.css then
  // keeps the face in that corner and opens the ring toward the bottom-right.
  if (h.placement === 'compositor') stage.dataset.placement = 'compositor';
  label();
}).catch(() => { /* keep the English fallback */ });

async function act(id: PuckActionId): Promise<void> {
  if (id === 'mic') {
    if (mode === 'recording') stopRecording();
    else if (mode === 'idle') await startRecording();
    return;
  }
  if (id === 'screen' && mode === 'idle') {
    setMode('busy');
    show(tr('shotTaking'));
    const r = await window.stapler.screenshot().catch(() => ({ ok: false, code: 'unknown' }));
    setMode('idle');
    result(r.ok, r.ok ? tr('shotSent') : failureText(tr, r));
  }
}

async function startRecording(): Promise<void> {
  setMode('busy');
  show(tr('opening'));
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    setMode('idle');
    const denied = e instanceof DOMException && e.name === 'NotAllowedError';
    result(false, tr(denied ? 'errors.micDenied' : 'errors.micFailed'));
    return;
  }
  chunks = [];
  const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
  try {
    recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  } catch {
    releaseMic();
    setMode('idle');
    result(false, tr('errors.recordUnsupported'));
    return;
  }
  recorder.ondataavailable = (ev) => { if (ev.data.size > 0) chunks.push(ev.data); };
  recorder.onstop = () => { void send(); };
  recorder.start();
  setMode('recording');
  show(tr('listening'), 0);
  stopTimer = setTimeout(stopRecording, MAX_RECORDING_MS);
}

function stopRecording(): void {
  if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
  if (recorder && recorder.state !== 'inactive') recorder.stop();
}

function cancelRecording(): void {
  if (!recorder) return;
  recorder.onstop = null;
  stopRecording();
  recorder = null;
  chunks = [];
  releaseMic();
  setMode('idle');
  show(tr('cancelled'));
}

async function send(): Promise<void> {
  const type = recorder?.mimeType || 'audio/webm';
  recorder = null;
  releaseMic();
  const blob = new Blob(chunks, { type });
  chunks = [];
  if (blob.size === 0) { setMode('idle'); result(false, tr('errors.nothingRecorded')); return; }
  setMode('busy');
  show(tr('transcribing'), 0);
  const r = await window.stapler.transcribe({ audio: await blob.arrayBuffer(), mimeType: type.split(';')[0] })
    .catch(() => ({ ok: false, code: 'unknown' }));
  setMode('idle');
  result(r.ok, r.ok ? tr('sent') : failureText(tr, r));
}

function releaseMic(): void {
  try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* already stopped */ }
  stream = null;
}

async function setOpen(v: boolean): Promise<void> {
  if (v === open) return;
  open = v;
  if (v) await window.stapler.setExpanded(true).catch(() => undefined);
  stage.classList.toggle('open', v);
  if (!v) {
    note.textContent = '';
    await window.stapler.setExpanded(false).catch(() => undefined);
  }
}

function setMode(m: Mode): void {
  mode = m;
  stage.dataset.mode = m;
  buttons.get('mic')!.classList.toggle('on', m === 'recording');
  for (const [id, b] of buttons) {
    const enabled = PUCK_ACTIONS.find((a) => a.id === id)?.enabled === true;
    b.disabled = !enabled || (m === 'busy') || (m === 'recording' && id !== 'mic');
  }
}

/** Put a short line under the puck; `ms` = 0 keeps it until the next one. */
function show(text: string, ms = 2500): void {
  if (noteTimer) { clearTimeout(noteTimer); noteTimer = null; }
  note.textContent = text;
  if (ms > 0) noteTimer = setTimeout(() => { note.textContent = ''; }, ms);
}

function result(ok: boolean, text: string): void {
  stage.dataset.result = ok ? 'ok' : 'error';
  show(text, ok ? 2500 : 6000);
  setTimeout(() => { delete stage.dataset.result; if (ok && mode === 'idle') void setOpen(false); }, ok ? 2500 : 6000);
}

/** Every label and tooltip, in the user's language. */
function label(): void {
  for (const [id, b] of buttons) { const text = tr(id); b.title = text; b.setAttribute('aria-label', text); }
  for (const s of soonBadges) s.textContent = tr('soon');
  body.title = tr('drag');
  face.setAttribute('aria-label', tr('face'));
  cancel.title = tr('cancel');
  cancel.setAttribute('aria-label', tr('cancel'));
}

function el(tag: string, cls: string): HTMLElement {
  const n = document.createElement(tag);
  n.className = cls;
  return n;
}
