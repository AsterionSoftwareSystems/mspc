/**
 * t-589 — what the Stapler's two working actions DO, with every side effect
 * injected, so the rules are testable without Electron (src/main/stapler.ts wires
 * the real window, capturer, transcriber and delivery into these).
 *
 *   mic     audio bytes → Free Flow's Groq transcription → Michael's queue
 *   screen  a PNG of the display under the puck → <hive>/stapler/screenshots → Michael's queue
 *
 * Nothing here reaches the network on its own: the only network call is the
 * injected `transcribe`, and it is not made unless the Stapler is on and a Groq
 * key exists (the same key Free Flow uses).
 *
 * Every failure carries a `code` the puck shows in the user's language (t-589 B,
 * the `stapler.errors.*` keys); `error` keeps the English detail for the log.
 */
import { staplerMessage, screenshotFileName } from '../shared/stapler';

export type StaplerErrorCode =
  | 'off' | 'noKey' | 'noAudio' | 'transcribe' | 'noHive' | 'capture' | 'captureEmpty' | 'save'
  | 'noMichael' | 'noAnswer' | 'noWindow' | 'unknown';

export interface ActionResult { ok: boolean; code?: StaplerErrorCode | string; error?: string; text?: string; path?: string }

export interface StaplerConfigView { staplerEnabled?: boolean; groqApiKey?: string; freeflowModel?: string }

export type Deliver = (body: string) => Promise<{ ok: boolean; code?: string; error?: string }>;

export interface TranscribeDeps {
  config: StaplerConfigView;
  transcribe: (o: { apiKey: string; audio: ArrayBuffer | Uint8Array; mimeType?: string; filename?: string; model?: string }) => Promise<{ ok: boolean; text?: string; error?: string }>;
  deliver: Deliver;
}

/** The puck's dictation: gate, transcribe, hand the text to Michael. Never throws. */
export async function dictateToMichael(arg: unknown, d: TranscribeDeps): Promise<ActionResult> {
  if (d.config.staplerEnabled !== true) return { ok: false, code: 'off', error: 'the Stapler is off' };
  if (!d.config.groqApiKey) return { ok: false, code: 'noKey', error: 'no Groq API key set (Settings → Voice)' };
  const a = (arg ?? {}) as { audio?: unknown; mimeType?: unknown };
  if (!(a.audio instanceof ArrayBuffer) && !(a.audio instanceof Uint8Array)) return { ok: false, code: 'noAudio', error: 'no audio' };
  const mimeType = typeof a.mimeType === 'string' && a.mimeType ? a.mimeType : 'audio/webm';
  let out: { ok: boolean; text?: string; error?: string };
  try {
    out = await d.transcribe({
      apiKey: d.config.groqApiKey,
      audio: a.audio,
      mimeType,
      filename: `stapler.${mimeType.includes('ogg') ? 'ogg' : 'webm'}`,
      model: d.config.freeflowModel || undefined
    });
  } catch (e) {
    return { ok: false, code: 'transcribe', error: e instanceof Error ? e.message : String(e) };
  }
  if (!out.ok || !out.text) return { ok: false, code: 'transcribe', error: out.error || 'transcription failed' };
  const sent = await safeDeliver(d.deliver, staplerMessage({ kind: 'dictation', text: out.text }));
  return sent.ok ? { ok: true, text: out.text } : { ok: false, code: sent.code, error: sent.error, text: out.text };
}

export interface ScreenshotDeps {
  staplerOn: boolean;
  hiveRoot: string | null;
  now: () => Date;
  /** PNG bytes of the display under the puck (empty = nothing captured). */
  capture: () => Promise<Uint8Array>;
  /** Write the PNG and make sure the folder keeps screenshots out of the hive's git. */
  save: (dir: string, name: string, png: Uint8Array) => void;
  join: (...parts: string[]) => string;
  deliver: Deliver;
}

/** The puck's screenshot: capture, save under the hive, attach it to a message to Michael. */
export async function screenshotToMichael(d: ScreenshotDeps): Promise<ActionResult> {
  if (!d.staplerOn) return { ok: false, code: 'off', error: 'the Stapler is off' };
  if (!d.hiveRoot) return { ok: false, code: 'noHive', error: 'no hive is open' };
  let png: Uint8Array;
  try {
    png = await d.capture();
  } catch (e) {
    return { ok: false, code: 'capture', error: `could not capture the screen: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!png || png.byteLength === 0) return { ok: false, code: 'captureEmpty', error: 'the screen capture came back empty' };
  const dir = d.join(d.hiveRoot, 'stapler', 'screenshots');
  const name = screenshotFileName(d.now());
  const path = d.join(dir, name);
  try {
    d.save(dir, name, png);
  } catch (e) {
    return { ok: false, code: 'save', error: `could not save the screenshot: ${e instanceof Error ? e.message : String(e)}` };
  }
  const sent = await safeDeliver(d.deliver, staplerMessage({ kind: 'screenshot', path, name }));
  return sent.ok ? { ok: true, path } : { ok: false, code: sent.code, error: sent.error, path };
}

async function safeDeliver(deliver: Deliver, body: string): Promise<{ ok: boolean; code?: string; error?: string }> {
  try {
    const r = await deliver(body);
    return r.ok ? { ok: true } : { ok: false, code: r.code || 'unknown', error: r.error || 'Michael could not be reached' };
  } catch (e) {
    return { ok: false, code: 'unknown', error: e instanceof Error ? e.message : String(e) };
  }
}
