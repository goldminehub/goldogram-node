'use strict';

/**
 * Exact argv passed to goldogram-core for the desktop full node.
 * Always --fullnode first. --mine only with --reward-address.
 * `--validator` is only added when a keystore exists on disk.
 * `--gateway` is off unless the owner turns the switch on.
 */
function buildNodeArgs({
  datadir,
  validatorAddress,
  mine,
  rewardAddress,
  enableValidator,
  hasKeystore,
  p2pPort,
  gateway,
  gatewayPort,
} = {}) {
  const args = ['--fullnode'];
  if (datadir) args.push('--datadir', String(datadir));
  const port = Number(p2pPort);
  if (Number.isInteger(port) && port > 0 && port < 65536) {
    args.push('--port', String(port));
  }
  const vAddr = validatorAddress && String(validatorAddress).trim();
  const ksOk = !!hasKeystore;
  if (ksOk && (enableValidator || vAddr)) {
    args.push('--validator');
    if (vAddr) args.push('--validator-address', vAddr);
  }
  const reward = rewardAddress && String(rewardAddress).trim();
  if (mine && reward) {
    args.push('--mine', '--reward-address', reward);
  }
  if (gateway) {
    const claim = reward || vAddr;
    if (claim) {
      if (!args.includes('--reward-address') && reward) {
        args.push('--reward-address', reward);
      }
      if (!args.includes('--validator-address') && vAddr && !reward) {
        args.push('--validator-address', vAddr);
      }
      args.push('--gateway');
      const gPort = Number(gatewayPort);
      if (Number.isInteger(gPort) && gPort > 0 && gPort < 65536) {
        args.push('--gateway-port', String(gPort));
      }
    }
  }
  return args;
}

function appVersionEnv(version) {
  const v = String(version || '').trim();
  if (!v) return {};
  return { GOGOGRAM_APP_VERSION: v };
}

function coreLaunchEnv(base, extras) {
  const env = Object.assign({}, base || {}, extras || {});
  env.GOLDOGRAM_MINT_TEST_JWT = '0';
  return env;
}

module.exports = { buildNodeArgs, appVersionEnv, coreLaunchEnv };
