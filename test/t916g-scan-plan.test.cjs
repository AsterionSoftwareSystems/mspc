'use strict';

/**
 * t-916 TIP 3 — the bounded TCP sweep, planned.
 *
 * Two Windows machines could see and pair with the Linux box but never each other; their announces
 * left (Mint logged 60k of them) and never arrived, which points at inbound UDP dropped while TCP
 * works. A bounded sweep finds exactly the peer multicast cannot.
 *
 * The bounds are Ryan's measurements of LocalSend (t-917). These cases pin the three places we
 * deliberately DIVERGE from it, each because he found the flaw — and those are the cases worth
 * reading first, because copying LocalSend exactly would reproduce the bug we are fixing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  planScan, scanWaves, SCAN_CONCURRENCY_PER_INTERFACE, SCAN_PROBE_TIMEOUT_MS, SCAN_MAX_INTERFACES
} = loadTs('src/main/teamlink/scanPlan.ts');

const PORT = 53318;
const eth = (over = {}) => ({ name: 'eth0', address: '192.168.10.5', netmask: '255.255.255.0', ...over });

test('t916g (1) a /24 sweep is 253 hosts: 1..254 minus ourselves', () => {
  const plan = planScan({ interfaces: [eth()], port: PORT });
  assert.equal(plan.targets.length, 253);
  assert.equal(plan.targets.every((t) => t.port === PORT), true);
});

/** DIVERGENCE 2: .0 and .255 are the network and broadcast addresses. */
test('t916g (2) .0 and .255 are NEVER probed', () => {
  const hosts = planScan({ interfaces: [eth()], port: PORT }).targets.map((t) => t.host);
  assert.equal(hosts.includes('192.168.10.0'), false, 'the network address is not a host');
  assert.equal(hosts.includes('192.168.10.255'), false, 'probing broadcast is noise at best');
  assert.equal(hosts.includes('192.168.10.1'), true);
  assert.equal(hosts.includes('192.168.10.254'), true);
});

test('t916g (3) we never probe ourselves', () => {
  const hosts = planScan({ interfaces: [eth()], port: PORT }).targets.map((t) => t.host);
  assert.equal(hosts.includes('192.168.10.5'), false);
});

test('t916g (4) known peers come FIRST — the cheapest way to re-reach someone', () => {
  const plan = planScan({ interfaces: [eth()], port: PORT,
    knownPeers: [{ host: '192.168.10.196', port: PORT }] });
  assert.equal(plan.targets[0].host, '192.168.10.196');
  assert.equal(plan.targets[0].known, true);
});

/** DIVERGENCE 3, in another costume: a known peer outside our /24 must not be dropped. */
test('t916g (5) a known peer on ANOTHER subnet is still planned', () => {
  const plan = planScan({ interfaces: [eth()], port: PORT,
    knownPeers: [{ host: '10.1.2.3', port: PORT }] });
  assert.equal(plan.targets[0].host, '10.1.2.3',
    'a peer that moved subnets is exactly who we most want to re-reach');
});

test('t916g (6) a known peer inside our range is not probed twice', () => {
  const plan = planScan({ interfaces: [eth()], port: PORT,
    knownPeers: [{ host: '192.168.10.196', port: PORT }] });
  assert.equal(plan.targets.filter((t) => t.host === '192.168.10.196').length, 1);
  assert.equal(plan.targets.length, 253, 'the known one replaces its swept copy, it does not add one');
});

test('t916g (7) at most three interfaces, and the dropped ones are NAMED', () => {
  const plan = planScan({ port: PORT, interfaces: [
    eth({ name: 'a', address: '10.0.1.5' }), eth({ name: 'b', address: '10.0.2.5' }),
    eth({ name: 'c', address: '10.0.3.5' }), eth({ name: 'd', address: '10.0.4.5' })
  ] });
  assert.deepEqual(plan.interfaces, ['a', 'b', 'c']);
  assert.deepEqual(plan.skipped, ['d'], '"we only looked at three" has to be visible, not implied');
  assert.equal(plan.targets.length, 253 * 3);
});

/** DIVERGENCE 3: a fixed /24 is a bound, never a claim of coverage. */
test('t916g (8) a wider netmask is reported as NOT fully covered', () => {
  const plan = planScan({ interfaces: [eth({ netmask: '255.255.0.0' })], port: PORT });
  assert.equal(plan.coversWholeSubnet.eth0, false,
    'calling a /16 covered would promise completeness we do not have');
});

test('t916g (9) a /24 is reported as covered, and an UNKNOWN mask claims nothing', () => {
  assert.equal(planScan({ interfaces: [eth()], port: PORT }).coversWholeSubnet.eth0, true);
  assert.equal(planScan({ interfaces: [eth({ netmask: undefined })], port: PORT }).coversWholeSubnet.eth0, false,
    'not knowing is not the same as covering');
});

test('t916g (10) a narrower mask (/25 and below) still counts as covered by a /24 sweep', () => {
  assert.equal(planScan({ interfaces: [eth({ netmask: '255.255.255.128' })], port: PORT })
    .coversWholeSubnet.eth0, true);
});

test('t916g (11) non-IPv4 interfaces are skipped rather than crashing the plan', () => {
  const plan = planScan({ port: PORT, interfaces: [
    eth({ name: 'v6', address: 'fe80::1' }), eth({ name: 'ok', address: '192.168.1.9' })
  ] });
  assert.deepEqual(plan.interfaces, ['ok']);
  assert.equal(plan.targets.length, 253);
});

test('t916g (12) no interfaces at all is an empty plan, not an exception', () => {
  const plan = planScan({ interfaces: [], port: PORT });
  assert.deepEqual(plan.targets, []);
  assert.deepEqual(plan.interfaces, []);
});

test('t916g (13) the bounds are the ones Ryan measured, not invented here', () => {
  assert.equal(SCAN_CONCURRENCY_PER_INTERFACE, 50);
  assert.equal(SCAN_PROBE_TIMEOUT_MS, 500);
  assert.equal(SCAN_MAX_INTERFACES, 3);
});

test('t916g (14) waves are capped, so a sweep never looks like a port scan', () => {
  const plan = planScan({ interfaces: [eth()], port: PORT });
  const waves = scanWaves(plan.targets);
  assert.equal(waves.every((w) => w.length <= SCAN_CONCURRENCY_PER_INTERFACE), true);
  assert.equal(waves.reduce((n, w) => n + w.length, 0), 253, 'every target is in exactly one wave');
  assert.equal(waves.length, Math.ceil(253 / SCAN_CONCURRENCY_PER_INTERFACE));
});

test('t916g (15) the FIRST wave is the known peers — they are probed before the sweep', () => {
  const plan = planScan({ interfaces: [eth()], port: PORT,
    knownPeers: [{ host: '192.168.10.196', port: PORT }, { host: '10.1.2.3', port: PORT }] });
  const first = scanWaves(plan.targets)[0];
  assert.equal(first[0].known, true);
  assert.equal(first[1].known, true);
});

/**
 * DIVERGENCE 1, and the one that matters most: LocalSend stops scanning once ANY peer confirms,
 * which "optimizes finding something, not finding every device" (t-917). The case this whole card
 * exists for is a SECOND, TCP-only peer that a first answer would hide. The plan is therefore a
 * complete list computed up front, with nothing in it that lets an early answer truncate it.
 */
test('t916g (16) the plan is complete up front — no early-exit knob for a first confirmation', () => {
  const plan = planScan({ interfaces: [eth()], port: PORT,
    knownPeers: [{ host: '192.168.10.196', port: PORT }] });
  assert.equal(plan.targets.length, 253);
  assert.equal(plan.targets.filter((t) => !t.known).length, 252,
    'every other host is still planned even though a known peer leads');
  assert.equal('stopOnFirst' in plan, false, 'there is deliberately no such switch to turn on');
});
