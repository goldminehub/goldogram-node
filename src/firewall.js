'use strict';

const { spawnSync } = require('child_process');

const P2P_RULE = 'Goldogram Relaunch P2P';
const GATEWAY_RULE = 'Goldogram Relaunch Gateway';

function ruleName(prefix, port) {
  return prefix + ' ' + String(port);
}

function addRuleArgs(name, port) {
  return [
    'advfirewall', 'firewall', 'add', 'rule',
    'name=' + name,
    'dir=in',
    'action=allow',
    'protocol=TCP',
    'localport=' + String(port),
  ];
}

function deleteRuleArgs(name) {
  return ['advfirewall', 'firewall', 'delete', 'rule', 'name=' + name];
}

function runNetsh(args) {
  if (process.platform !== 'win32') return { ok: true, skipped: true };
  const r = spawnSync('netsh', args, { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  return { ok: r.status === 0, status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/**
 * Open the real P2P listen port. When the gateway switch is on, also open
 * the gateway port. When the switch is off, remove the gateway rule.
 */
function syncFirewall({ p2pPort, gateway, gatewayPort } = {}) {
  const p2p = Number(p2pPort) || 18333;
  const gPort = Number(gatewayPort) || 18433;
  const p2pName = ruleName(P2P_RULE, p2p);
  const gwName = ruleName(GATEWAY_RULE, gPort);
  const results = [];
  results.push(runNetsh(deleteRuleArgs(p2pName)));
  results.push(runNetsh(addRuleArgs(p2pName, p2p)));
  results.push(runNetsh(deleteRuleArgs(gwName)));
  if (gateway) {
    results.push(runNetsh(addRuleArgs(gwName, gPort)));
  }
  return { p2pPort: p2p, gateway: !!gateway, gatewayPort: gPort, results };
}

module.exports = {
  P2P_RULE,
  GATEWAY_RULE,
  ruleName,
  addRuleArgs,
  deleteRuleArgs,
  syncFirewall,
};
