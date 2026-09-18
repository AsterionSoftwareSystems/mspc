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
process.on('exit', code => {
  fs.writeFileSync(process.env.T723_PROOF_PATH, JSON.stringify({ ...proof, code, token: process.env.T723_PROOF_TOKEN }));
});
