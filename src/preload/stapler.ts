/**
 * t-589 — the Stapler puck's preload. The puck is a separate, network-less window
 * (src/renderer/puck.html) and this is its ENTIRE reach into the app: four calls
 * to main. It is not the app's preload (src/preload/index.ts, `window.cth`) and
 * exposes none of it — no config, no files, no terminals, no hive.
 *
 * Imports nothing but `electron`: a sandboxed preload cannot load a shared chunk,
 * so the channel names are literals here; test/t589-stapler.test.cjs pins them to
 * STAPLER_PUCK_CHANNELS in src/shared/stapler.ts.
 */
import { contextBridge, ipcRenderer } from 'electron';

export interface PuckResult { ok: boolean; code?: string; error?: string; text?: string; path?: string }

const stapler = {
  /** Who the messages go to, and the puck's words in the user's language (null until
   *  an app window has sent them; the puck then uses its English fallback), the page's
   *  lang/dir for those words, and who places its window (t-598). */
  hello: (): Promise<{ godName: string; copy: Record<string, string> | null; lang?: string; dir?: 'ltr' | 'rtl'; placement?: 'app' | 'compositor' }> => ipcRenderer.invoke('stapler:hello'),
  /** Dictation bytes → main transcribes them and queues the text for Michael. */
  transcribe: (arg: { audio: ArrayBuffer; mimeType: string }): Promise<PuckResult> => ipcRenderer.invoke('stapler:transcribe', arg),
  /** Main captures the display under the puck and sends it to Michael. */
  screenshot: (): Promise<PuckResult> => ipcRenderer.invoke('stapler:screenshot'),
  /** Open/close the ring: main grows/shrinks the window around the puck's centre. */
  setExpanded: (expanded: boolean): Promise<void> => ipcRenderer.invoke('stapler:setExpanded', expanded)
};

contextBridge.exposeInMainWorld('stapler', stapler);

export type StaplerApi = typeof stapler;
