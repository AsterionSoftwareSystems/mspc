/**
 * One place that fetches text over https.
 *
 * Extracted from skills.ts when the hero payload needed the same thing: two
 * copies of redirect-following, timeout and status handling would drift, and the
 * one that drifted would be the one nobody was looking at.
 *
 * https only, by construction — every caller fetches from raw.githubusercontent
 * or a repo URL, and an http: fallback would silently downgrade content the app
 * then renders.
 */
import { request as httpsRequest } from 'node:https';

/**
 * t-762 B2 R2 (Ryan's M2, second half): `maxBytes` stops the body AS IT ARRIVES.
 *
 * The installer's own budget could only count what it had already been handed, so a source that
 * advertised one byte and streamed eight megabytes was buffered whole in main's memory and only then
 * refused — the refusal was honest, the memory was already spent. Counting here, per chunk, and
 * destroying the request the moment the limit is passed is what makes a byte bound a bound: the
 * caller's aggregate check stays, as the thing that adds the files up.
 */
export function getText(url: string, opts: { timeoutMs?: number; maxBytes?: number } = {}): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 12000;
  const maxBytes = opts.maxBytes ?? Infinity;
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { method: 'GET', headers: { 'user-agent': 'munder-difflin' } }, (res) => {
      // Follow a redirect once per hop; raw.githubusercontent does this for
      // branch aliases and the request just fails without it.
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        getText(res.headers.location, opts).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode}`)); return; }
      let body = '';
      let received = 0;
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        received += Buffer.byteLength(c, 'utf8');
        if (received > maxBytes) {
          // Nothing more is read and what arrived is dropped: the caller gets a refusal, not a body.
          body = '';
          res.destroy();
          req.destroy();
          reject(new Error(`response is larger than the ${maxBytes} bytes this fetch will read`));
          return;
        }
        body += c;
      });
      res.on('end', () => resolve(body));
      // A response that errors MID-body emits 'error' on res, not on req — with
      // no listener that is an uncaught exception in main, and 'end' never
      // fires (t-442). Rejecting after resolve is a no-op, so this cannot race.
      res.on('error', (e) => reject(e));
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timed out')));
    req.end();
  });
}
