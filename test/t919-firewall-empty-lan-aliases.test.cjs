'use strict';

/**
 * t-919 — an empty discovery alias list means "not determined", never "every adapter".
 *
 * The firewall probe and LAN discovery are independent measurements. Windows may return several
 * profiles while discovery returns no eligible LAN interface; treating that empty list as a
 * wildcard invents a Public-network diagnosis and offers to change unrelated adapters.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { evaluateFirewall } = loadTs('src/main/teamlink/firewall.ts');
const { firewallNotice } = loadTs('src/renderer/src/teams/firewallNotice.ts');

const EXE = 'C:\\Program Files\\Michael Scott Paper Company\\app.exe';
const allow = (protocol) => ({
  direction: 'Inbound', enabled: 'True', action: 'Allow', profile: 'Domain, Private',
  protocol, localPort: '53318', program: EXE
});

test('empty LAN aliases are unknown and never diagnose every Public Windows profile', () => {
  const evaluation = evaluateFirewall({
    oursOk: true,
    appOk: true,
    profilesOk: true,
    ours: [allow('UDP'), allow('TCP')],
    app: [],
    profiles: [
      { alias: 'Wi-Fi', category: 'Public' },
      { alias: 'VPN', category: 'Public' },
      { alias: 'Ethernet', category: 'Private' }
    ]
  }, EXE, [], 53318);

  assert.deepEqual(evaluation, {
    status: 'unknown',
    publicNetworks: [],
    probed: true,
    categories: { 'Wi-Fi': 'Public', VPN: 'Public', Ethernet: 'Private' }
  });
  assert.equal(firewallNotice({ status: evaluation.status, publicNetworks: evaluation.publicNetworks, port: 53318 }), null,
    'the sidebar must not invent a Public-network diagnosis without a LAN alias');
});

/**
 * t-940 (god's decision 6) changed what "the rule is fine" means, and this fixture is the case.
 *
 * `allow()` above is the OLD rule — `Domain, Private`. On a Public Wi-Fi it admits nothing, so the
 * verdict was never really `ok`; it said `ok` and then printed a paragraph asking the operator to
 * go and re-categorise their network, which is the contradiction they hit on their own machine.
 * The rule this build creates is `profile=any`, and the verdict is now measured against the
 * profiles the LAN interfaces are actually on. t-919's own finding — an empty alias list must not
 * become a Public diagnosis — is the test above and is untouched.
 */
test('a measured Public profile is reported while the rule does not reach it, and not once it does', () => {
  const evaluation = evaluateFirewall({
    oursOk: true,
    appOk: true,
    profilesOk: true,
    ours: [allow('UDP'), allow('TCP')],
    app: [],
    profiles: [{ alias: 'Wi-Fi', category: 'Public' }, { alias: 'VPN', category: 'Public' }]
  }, EXE, ['Wi-Fi'], 53318);

  assert.equal(evaluation.status, 'missing', 'a Private+Domain rule lets nothing in on a Public LAN');
  assert.deepEqual(evaluation.publicNetworks, ['Wi-Fi']);

  // The same probe with the rule this build writes: covered, and nothing left to say about it.
  const covered = evaluateFirewall({
    oursOk: true, appOk: true, profilesOk: true, app: [],
    ours: [{ ...allow('UDP'), profile: 'Any' }, { ...allow('TCP'), profile: 'Any' }],
    profiles: [{ alias: 'Wi-Fi', category: 'Public' }, { alias: 'VPN', category: 'Public' }]
  }, EXE, ['Wi-Fi'], 53318);
  assert.equal(covered.status, 'ok');
  assert.deepEqual(covered.publicNetworks, []);
  assert.equal(firewallNotice({ status: covered.status, publicNetworks: covered.publicNetworks, port: 53318 }), null);
  assert.deepEqual(firewallNotice({ status: evaluation.status, publicNetworks: evaluation.publicNetworks, port: 53318 }), {
    rule: 'missing', attempt: null, publicNetworks: ['Wi-Fi'], port: 53318
  });
});
