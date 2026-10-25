'use strict';
// t-2063 (Jim's finding): loaded with Electron's own `-r <this>` (Node's --require, which must precede the
// app's script path in argv — spawnHeadless's Electron flags do this for every caller). Under
// --ozone-platform=headless a FRAMED BrowserWindow crashes Electron 43 (a call through a null function pointer,
// PC=0x0, at window creation); a frameless one works fine. Every require('electron') in the launched app gets a
// view whose BrowserWindow forces frame:false — the app's own code is never touched. Test-only: never loaded
// outside spawnHeadless's own Electron launch path.
//
// Covers CJS apps and fixtures only (every one here is .cjs). An ESM `import { BrowserWindow } from 'electron'`
// is NOT covered by this Module._load hook — such an app would need `webPreferences.offscreen: true` instead.
//
// Kevin (t-2063, 2026-10-24): a SUBCLASS (`class HeadlessBrowserWindow extends real.BrowserWindow`) was tried
// first and does avoid the crash, but it breaks `BrowserWindow.getAllWindows()` -- confirmed by hand: a window
// made through the subclass is NOT destroyed (`isDestroyed()` false, a valid `.id`) yet `getAllWindows()`
// reports it is not there, immediately after construction, every time. Without the subclass (a direct
// `frame: false` window, no shim at all) `getAllWindows()` is correct. Electron's static window-enumeration
// methods apparently key off the REAL BrowserWindow's own identity, which a JS subclass instance does not
// fully satisfy. Fixed with a Proxy `construct` trap instead: the instance it returns IS a genuine, unmodified
// `real.BrowserWindow` (same constructor, same prototype chain), so every static method sees it correctly;
// only the OPTIONS passed to it are touched.
const Module = require('node:module');
const real = require('electron');
const HeadlessBrowserWindow = new Proxy(real.BrowserWindow, {
  construct(target, args) {
    const [opts, ...rest] = args;
    return new target({ ...opts, frame: false }, ...rest);
  },
});
const view = new Proxy(real, { get: (t, k) => (k === 'BrowserWindow' ? HeadlessBrowserWindow : Reflect.get(t, k)) });
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'electron' ? view : load.call(this, request, ...rest);
};
process.stderr.write('t2063 headless shim: active\n');
