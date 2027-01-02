/**
 * t-2160: the fs-facing half of the screen-capture mechanism. screenClassify.ts (shared/,
 * pure) decides WHAT a screen tail means; this writes it to disk as `<agentDir>/screen.txt` —
 * sanitized (redactSecrets, the same main-side gate the voice read-layer uses before a
 * message body crosses IPC) and atomic (reflect.ts's temp→fsync→rename, so a kill mid-write
 * never leaves a half-written file for god to misread).
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from './reflect';
import { redactSecrets } from './hive';
import { screenText } from '../shared/submitVerify';
import { classifyScreen, type ScreenClassification } from '../shared/screenClassify';

export interface ScreenCaptureResult extends ScreenClassification {
  trigger: string;
  capturedAt: number;
}

/** Sanitize, classify and atomically write `rawTail` (the PTY's own tail(), ANSI and all) to
 *  `<agentDir>/screen.txt`, headed with when and why it was taken. */
export function writeScreenCapture(agentDir: string, trigger: string, rawTail: string, now: number): ScreenCaptureResult {
  const clean = screenText(rawTail);
  const c = classifyScreen(clean, now);
  const header = `# screen-capture ${new Date(now).toISOString()} trigger=${trigger} reason=${c.reason}\n\n`;
  mkdirSync(agentDir, { recursive: true });
  atomicWrite(join(agentDir, 'screen.txt'), header + redactSecrets(clean));
  return { ...c, trigger, capturedAt: now };
}
