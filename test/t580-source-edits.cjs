'use strict';
// t-580: the exact source text the change put into CommandCenterPanel.tsx (the per-agent bar now reads the shared
// usageTokens through totalTokens), shared by the tests that reconstruct an older CommandCenterPanel (t532, t517a).
// `revert` puts back the pre-t-580 lines, so those pins keep proving nothing else in the file moved.
const EDITS = [
  ["import { useFleetTelemetry, isBreakerArmed, fleetTokenTotal, totalTokens } from '@/hooks/useTelemetry';\n",
    "import { useFleetTelemetry, isBreakerArmed, fleetTokenTotal } from '@/hooks/useTelemetry';\n"],
  ["    // t-580: the same helper the breaker's caps count with (via totalTokens).\n"
    + '    const tokens = sample ? totalTokens(sample) : 0;\n',
    '    const tokens = sample ? sample.input + sample.output + sample.cacheRead + sample.cacheCreation : 0;\n']
];
const revert = (s) => EDITS.reduce((acc, [now, before]) => acc.replace(now, before), s);
module.exports = { EDITS, revert };
