'use strict';
// t-582b: the REAL ProPageHeader, transpiled, for the tests that load TasksHeaderRow.tsx directly.
// TasksHeaderRow now imports './ProPageHeader'; its only import is a type (erased on transpile), so it
// loads with the plain require shim. Tests that stub TasksHeaderRow itself do NOT need this.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/ProPageHeader.tsx'), 'utf8');
const out = ts.transpileModule(src, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, require);
module.exports = mod.exports; // { ProPageHeader }
