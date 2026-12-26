'use strict';

/**
 * Exact argv passed to goldogram-core for the desktop full node.
 * Always --fullnode first. --mine only when mining is requested.
 * --reward-address is passed whenever a reward address is set, so mining
 * and the phone gateway can be switched without inventing a second identity.
 * `--validator` is only added when the owner typed a validator address
 * and a keystore exists on disk.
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
  p2pPublicAddress,
} = {}) {
  const args = ['--fullnode'];
  if (datadir) args.push('--datadir', String(datadir));
  const port = Number(p2pPort);
  if (Number.isInteger(port) && port > 0 && port < 65536) {
    args.push('--port', String(port));
  }
  const vAddr = validatorAddress && String(validatorAddress).trim();
  const ksOk = !!hasKeystore;
  if (ksOk && enableValidator && vAddr) {
    args.push('--validator');
    args.push('--validator-address', vAddr);
  }
  const reward = rewardAddress && String(rewardAddress).trim();
  if (reward) {
    args.push('--reward-address', reward);
  }
  if (mine && reward) {
    args.push('--mine');
  }
  if (gateway) {
    const claim = reward || vAddr;
    if (claim) {
      if (!args.includes('--validator-address') && vAddr && !reward) {
        args.push('--validator-address', vAddr);
      }
      args.push('--gateway');
      const gPort = Number(gatewayPort);
      if (Number.isInteger(gPort) && gPort > 0 && gPort < 65536) {
        args.push('--gateway-port', String(gPort));
      }
      const pub = p2pPublicAddress && String(p2pPublicAddress).trim();
      if (pub && pub.includes(':')) {
        const host = pub.slice(0, pub.lastIndexOf(':'));
        const g = Number.isInteger(gPort) && gPort > 0 ? gPort : 18433;
        args.push('--public-address', host + ':' + g);
      }
    }
  }
  const pub = p2pPublicAddress && String(p2pPublicAddress).trim();
  if (pub) args.push('--p2p-public-address', pub);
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
  delete env.GOLDOGRAM_ALLOW_SOLO_MINING;
  return env;
}

module.exports = { buildNodeArgs, appVersionEnv, coreLaunchEnv };
