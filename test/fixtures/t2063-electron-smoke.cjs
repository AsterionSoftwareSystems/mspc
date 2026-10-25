'use strict';
// t-2063: a minimal real Electron app, used ONLY by t2063-headless-preflight.test.cjs's own end-to-end proof
// that spawnHeadlessElectron's flags + shim actually boot a window headless. `frame: true` is asked for
// EXPLICITLY, on purpose -- Jim's finding is that exactly this crashes Electron (PC=0x0) under headless Ozone
// with no shim at all; the shim's whole job is to override it, without touching app code. The observable proof
// here is simply that this does NOT crash and produces a real result -- frame state itself is not reliably
// queryable through the public API after construction (and headless Ozone draws no OS-level window chrome at
// all, so bounds would not differ either way), and the shim's own construct trap (a Proxy, not a named
// subclass -- see t2063-headless-shim.cjs's own doc for why) leaves BrowserWindow.name unchanged too.
const { app, BrowserWindow } = require('electron');
// t-567: isolate BEFORE anything else touches userData, same as every other real-Electron fixture here.
require('./isolatedElectronUserData.cjs').isolateFixtureUserData('t2063-smoke');
const out = {};
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 320, height: 200, frame: true, show: true, webPreferences: { sandbox: false } });
  await w.loadURL('data:text/html,<title>t2063-smoke</title>hello');
  out.title = w.getTitle();
  console.log('T2063-SMOKE ' + JSON.stringify(out));
  app.exit(0);
});
setTimeout(() => {
  console.log('T2063-SMOKE ' + JSON.stringify({ ...out, error: 'timeout' }));
  app.exit(2);
}, 15_000);
process.on('uncaughtException', (e) => {
  console.log('T2063-SMOKE ' + JSON.stringify({ ...out, error: String(e) }));
  app.exit(3);
});
