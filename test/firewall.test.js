'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  addRuleArgs,
  deleteRuleArgs,
  ruleName,
  P2P_RULE,
  GATEWAY_RULE,
  syncFirewall,
} = require('../src/firewall');

describe('firewall rules', () => {
  it('opens the real P2P port, not 8333', () => {
    const args = addRuleArgs(ruleName(P2P_RULE, 18333), 18333);
    assert.equal(args.includes('localport=18333'), true);
    assert.equal(args.includes('localport=8333'), false);
    assert.equal(args.includes('protocol=TCP'), true);
  });

  it('opens the gateway port only as its own rule', () => {
    const args = addRuleArgs(ruleName(GATEWAY_RULE, 18433), 18433);
    assert.equal(args.includes('localport=18433'), true);
    assert.equal(args.includes('name=Goldogram Relaunch Gateway 18433'), true);
  });

  it('syncs P2P always and gateway only when the switch is on', () => {
    const off = syncFirewall({ p2pPort: 18333, gateway: false, gatewayPort: 18433 });
    assert.equal(off.p2pPort, 18333);
    assert.equal(off.gateway, false);
    assert.equal(off.gatewayPort, 18433);
    const on = syncFirewall({ p2pPort: 18342, gateway: true, gatewayPort: 18433 });
    assert.equal(on.p2pPort, 18342);
    assert.equal(on.gateway, true);
    assert.equal(on.gatewayPort, 18433);
    const del = deleteRuleArgs(ruleName(GATEWAY_RULE, 18433));
    assert.equal(del.includes('name=Goldogram Relaunch Gateway 18433'), true);
  });
});
