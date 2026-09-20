'use strict';

/**
 * t-771, Ryan H1 at the only seam that settles it: a REAL WebhookServer, on a real
 * loopback port, with a real POST carrying the real secret.
 *
 * The targeted tests could show that the decision REPORTS a failed stop. They could
 * not show the thing the operator actually cares about — that after a revoke whose
 * teardown failed, the old secret STOPS BEING ACCEPTED. That is a property of the
 * live socket, so it needs a live socket. Ryan's H1 was precisely that the fix
 * reported the failure without fully protecting against it.
 *
 * The test binds the HTTP listener directly rather than calling `start()`, because
 * `start()` then reaches for a public tunnel: this needs the security boundary, not
 * the network. Nothing here leaves 127.0.0.1, and the server is always torn down.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const loadTs = require('./load-ts.cjs');

const { WebhookServer } = loadTs('src/main/webhook.ts');
const { reconcileWebhooks } = loadTs('src/main/webhookReconcile.ts');

const SECRET = 'a-very-real-shared-secret';
const ENDPOINT = { id: 'alpha', secret: SECRET, enabled: true, mode: 'strict', name: 'alpha' };

function post(port, id, secret) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ message: 'hello' }); // `message` is the one field the router requires
    const req = http.request(
      { host: '127.0.0.1', port, path: `/${id}`, method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-md-webhook-secret': secret } },
      (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }
    );
    req.on('error', reject);
    req.end(body);
  });
}

/** A live server on an ephemeral loopback port, counting what it dispatches. */
async function liveServer(t) {
  const dispatched = [];
  const srv = new WebhookServer({
    port: 0,
    endpoints: [ENDPOINT],
    onMessage: (msg, ref) => { dispatched.push(ref.id); return { token: 'tok' }; },
    lookupStatus: () => null
  });
  await srv.listen();
  t.after(() => { try { srv.server?.close(); } catch { /* already gone */ } });
  return { srv, dispatched, port: srv.server.address().port };
}

test('t771 RYAN H1 (live socket): the old secret stops being accepted even when the stop fails', async (t) => {
  const { srv, dispatched, port } = await liveServer(t);

  // Before: the endpoint is real and the secret really works.
  assert.equal(await post(port, 'alpha', SECRET), 200, 'the endpoint answers its own secret');
  assert.deepEqual(dispatched, ['alpha'], 'and the POST really reached the hive side');

  // The revoke, with a socket that refuses to close — the exact case Ryan raised.
  const realClose = srv.server.close.bind(srv.server);
  srv.server.close = () => { throw new Error('EBUSY: handle is wedged'); };
  let reported = null;
  try {
    reconcileWebhooks({
      endpoints: () => [],
      server: () => srv,
      stop: () => srv.stop(),
      start: () => { throw new Error('must not start anything here'); }
    });
  } catch (e) { reported = e; }

  // The two halves, together: the failure is NOT hidden…
  assert.ok(reported, 'a stop that failed is reported, not swallowed');
  assert.match(String(reported.message), /may still be listening/);

  // …and the socket really is still up, which is what makes the next line matter.
  srv.server.close = realClose;
  assert.ok(srv.listening(), 'the socket outlived the revoke, as the failure said it might');

  // THE POINT: the old secret is refused anyway, because authorization was withdrawn
  // before the teardown. Without that order this is a 200 and a dispatched message.
  assert.equal(await post(port, 'alpha', SECRET), 401, 'the revoked endpoint no longer accepts its secret');
  assert.deepEqual(dispatched, ['alpha'], 'nothing further was dispatched');
});

test('t771 (live socket, positive control): an untouched endpoint keeps working', async (t) => {
  const { srv, dispatched, port } = await liveServer(t);
  const other = { id: 'beta', secret: 'beta-secret-value', enabled: true, mode: 'strict', name: 'beta' };

  srv.setEndpoints([ENDPOINT, other]);
  // Revoking alpha must not disturb beta: the server is re-pointed, never restarted.
  reconcileWebhooks({
    endpoints: () => [other],
    server: () => srv,
    stop: () => { throw new Error('must not stop: the list is not empty'); },
    start: () => { throw new Error('must not start: the server is already up'); }
  });

  assert.equal(await post(port, 'alpha', SECRET), 401, 'the revoked one is gone');
  assert.equal(await post(port, 'beta', other.secret), 200, "and every other caller's URL still works");
  assert.deepEqual(dispatched, ['beta']);
});
