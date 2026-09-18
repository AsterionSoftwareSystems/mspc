'use strict';
// Child-only probe: count executed node:assert calls, not source occurrences.
// Never changes assertion semantics; the parent's success also requires exit 0.
const fs = require('node:fs');
const Module = require('node:module');
const originalLoad = Module._load;
const proof = { assertions: 0, skipped: 0, active: 0 };
const cache = new WeakMap();
function assertionProxy(value, name = '') {
  if (typeof value !== 'function' || ['AssertionError', 'CallTracker'].includes(name)) return value;
  if (cache.has(value)) return cache.get(value);
  const proxy = new Proxy(value, {
    apply(target, receiver, args) { proof.assertions++; return Reflect.apply(target, receiver, args); },
    get(target, key, receiver) {
      const result = Reflect.get(target, key, receiver);
      // Merely binding an assertion is not executing it. Leave inherited
      // Function.prototype.bind/call/apply alone; invoking the proxy still counts.
      return Object.hasOwn(target, key) ? assertionProxy(result, String(key)) : result;
    }
  });
  cache.set(value, proxy);
  return proxy;
}
function testProxy(value, forcedSkip = false) {
  return new Proxy(value, {
    apply(target, receiver, args) {
      const options = args.find(a => a && typeof a === 'object');
      if (forcedSkip || options?.skip) proof.skipped++; else proof.active++;
      return Reflect.apply(target, receiver, args);
    },
    get(target, key, receiver) {
      const result = Reflect.get(target, key, receiver);
      if (key === 'test') return testProxy(result);
      if (key === 'skip') return testProxy(result, true);
      return result;
    }
  });
}
Module._load = function(request, parent, isMain) {
  const value = originalLoad.apply(this, arguments);
  if (['assert', 'node:assert', 'assert/strict', 'node:assert/strict'].includes(request)) return assertionProxy(value);
  if (request === 'node:test') return testProxy(value);
  return value;
};
// THE FORGE DEFENSE IS ORDER, NOT THE TOKEN -- AND IT COVERS A FORGE WRITTEN
// WHILE THE SCRIPT RUNS, NOT ONE WRITTEN FROM A LATER EXIT LISTENER.
// Exit listeners run in REGISTRATION order, and this one is registered at
// --require time, so it runs BEFORE any handler the probed file registers.
// What it therefore defeats is a forge written during module load or test
// execution: this handler runs after that write and overwrites it with the
// true counts (measured: forging with the real token from the script body
// exits red). What it does NOT defeat is a child that writes proof.json from
// its own process.on('exit') -- that handler runs after this one and wins
// (measured: assertions=999, green).
// Ordering cannot fix this, and the reason is structural rather than measured:
// nothing can register last against a file that registers later. A real fix
// needs a channel the child cannot rewrite -- counting over an inherited fd as
// it happens, instead of one file written at exit -- which is a redesign, not
// a comment. This is the SAME boundary the scope note in the test file states,
// seen from the other side: a forging exit listener IS the probed file
// sabotaging the instrumentation, not a second, unrelated hole.
// The token sits in the child's env and stops nothing by itself -- it only
// rules out a proof file left by a different run. Making this write earlier or
// conditional, or "hardening" the token, breaks what protection there is while
// looking like an improvement.
process.on('exit', code => {
  fs.writeFileSync(process.env.T723_PROOF_PATH, JSON.stringify({ ...proof, code, token: process.env.T723_PROOF_TOKEN }));
});
