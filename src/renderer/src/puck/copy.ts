/**
 * t-589 B — the puck's words. The puck has no i18n of its own: an app window resolves
 * them with the app's i18n (the user's language, the orchestrator's live name) and
 * main hands them over in `hello`. PUCK_FALLBACK is only what shows until that
 * arrives; it is en.json's `stapler` section, flattened — test/t589-stapler.test.cjs
 * pins the two equal, so this copy cannot drift from the real one.
 */
export type PuckCopy = Record<string, string>;

export const PUCK_FALLBACK: PuckCopy = {
  face: 'Stapler',
  drag: 'Drag to move',
  mic: 'Dictate to {{godName}}',
  screen: 'Send a screenshot to {{godName}}',
  camera: 'Camera — soon',
  eye: 'Eye — soon',
  soon: 'soon',
  opening: 'Opening the microphone…',
  listening: 'Listening — click to send to {{godName}}',
  transcribing: 'Transcribing…',
  sent: 'Sent to {{godName}}',
  cancelled: 'Cancelled',
  cancel: 'Cancel the recording',
  shotTaking: 'Taking the screenshot…',
  shotSent: 'Screenshot sent to {{godName}}',
  'errors.micDenied': 'Microphone permission denied',
  'errors.micFailed': 'Could not open the microphone',
  'errors.recordUnsupported': 'Recording is not supported here',
  'errors.nothingRecorded': 'Nothing was recorded',
  'errors.off': 'The Stapler is off',
  'errors.noKey': 'No Groq API key yet (Settings → Voice)',
  'errors.noAudio': 'No audio arrived',
  'errors.transcribe': 'Transcription failed',
  'errors.noHive': 'No hive is open',
  'errors.capture': 'Could not capture the screen',
  'errors.captureEmpty': 'The screen capture came back empty',
  'errors.save': 'Could not save the screenshot',
  'errors.noMichael': '{{godName}} is not on this floor',
  'errors.noAnswer': "Couldn't confirm the delivery (it may still have been queued)",
  'errors.noWindow': 'No app window is open',
  'errors.unknown': 'Something went wrong'
};

/** A lookup over the delivered words, falling back to English, with the live name filled in. */
export function makeTr(copy: PuckCopy | null | undefined, godName: string): (key: string) => string {
  return (key) => ((copy && copy[key]) || PUCK_FALLBACK[key] || PUCK_FALLBACK['errors.unknown']).replace(/\{\{godName\}\}/g, godName);
}

/** What the puck says about a failed action: the code in the user's language; only a
 *  transcription failure keeps its detail (it is Groq's own message, e.g. a bad key). */
export function failureText(tr: (key: string) => string, r: { code?: string; error?: string }): string {
  if (!r.code) return tr('errors.unknown');
  const text = tr(`errors.${r.code}`);
  return r.code === 'transcribe' && r.error ? `${text}: ${r.error}` : text;
}
