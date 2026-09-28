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

test('a measured Public profile is still reported when discovery names that LAN alias', () => {
  const evaluation = evaluateFirewall({
    oursOk: true,
    appOk: true,
    profilesOk: true,
    ours: [allow('UDP'), allow('TCP')],
    app: [],
    profiles: [{ alias: 'Wi-Fi', category: 'Public' }, { alias: 'VPN', category: 'Public' }]
  }, EXE, ['Wi-Fi'], 53318);

  assert.equal(evaluation.status, 'ok');
  assert.deepEqual(evaluation.publicNetworks, ['Wi-Fi']);
  assert.deepEqual(firewallNotice({ status: evaluation.status, publicNetworks: evaluation.publicNetworks, port: 53318 }), {
    rule: null, attempt: null, publicNetworks: ['Wi-Fi'], port: 53318
  });
});
