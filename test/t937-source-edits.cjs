'use strict';
// t-937: the exact source text this card put in CommandCenterPanel.tsx ([before, after] in
// application order), and undo(), for the harnesses that rebuild an older panel byte for byte
// (t532-card-tail, t517a). GENERATED from the file against its main parent 7dd2eb289 (difflib,
// widened by one line of context until each `after` is unique), never retyped; the generator
// asserted that undo() rebuilds the parent exactly.
//
// WHAT THE EDITS ARE: the older ("legacy") catalog models moved into their own <optgroup> in the
// two model <Select>s — a native select cannot hold a "Show older" button, and the human's rule
// was to fold the old models, never remove them. The label lookups (god model label, agent row
// label, currentModelKnown) are deliberately untouched: they still search the full list.
//
// t-937 is the newest edit to this file, so its undo runs FIRST in both harnesses.
const CCP_EDITS = [
 [
  "      >\n        {modelsForProvider(engineProvider).map((m) => (\n          <option key={m.label} value={m.id ?? ''}>{m.label}</option>\n",
  "      >\n        {modelsForProvider(engineProvider).filter((m) => m.legacy !== true).map((m) => (\n          <option key={m.label} value={m.id ?? ''}>{m.label}</option>\n"
 ],
 [
  "        ))}\n      </Select>\n",
  "        ))}\n        {/* t-937: older models in their own group — a native select cannot hold a button. */}\n        {modelsForProvider(engineProvider).some((m) => m.legacy === true) && (\n          <optgroup label={t('addAgent.olderModelsGroup')}>\n            {modelsForProvider(engineProvider).filter((m) => m.legacy === true).map((m) => (\n              <option key={m.label} value={m.id ?? ''}>{m.label}</option>\n            ))}\n          </optgroup>\n        )}\n      </Select>\n"
 ],
 [
  "          )}\n          {modelProvidersForAgent(a.isGod).map((preset) => (\n            <optgroup key={preset.id} label={engineName(preset, t)}>\n              {modelsForProvider(preset.id).map((model) => {\n                // `defaultModel` is a Claude model id, so it can only mark\n",
  "          )}\n          {modelProvidersForAgent(a.isGod).flatMap((preset) => [false, true].map((older) => {\n            // t-937: per engine, current models first and the older ones in a second group\n            // (optgroups cannot nest, so \"<engine> · older\" is its own group). Nothing removed.\n            const models = modelsForProvider(preset.id).filter((m) => (m.legacy === true) === older);\n            if (older && models.length === 0) return null;\n            return (\n            <optgroup key={`${preset.id}:${older ? 'older' : 'current'}`}\n              label={older ? `${engineName(preset, t)} · ${t('addAgent.olderModelsGroup')}` : engineName(preset, t)}>\n              {models.map((model) => {\n                // `defaultModel` is a Claude model id, so it can only mark\n"
 ],
 [
  "            </optgroup>\n          ))}\n        </Select>\n",
  "            </optgroup>\n            );\n          }))}\n        </Select>\n"
 ]
];
function undo(s) {
  for (const [before, after] of [...CCP_EDITS].reverse()) {
    const n = s.split(after).length - 1;
    if (n !== 1) {
      throw new Error(
        `t937-source-edits: expected exactly 1 occurrence of this card's text, found ${n}. `
        + 'A 0 means the edit was changed or reverted without updating this module; a 2 means it '
        + 'was duplicated. Never loosen this into a skip.'
      );
    }
    s = s.split(after).join(before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
