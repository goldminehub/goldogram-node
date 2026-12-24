'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildNodeArgs, appVersionEnv, coreLaunchEnv } = require('../src/node_args');

test('mine-on-this-node argv is --fullnode then --mine (never miner-only)', () => {
  const args = buildNodeArgs({
    datadir: '/home/goldogram/.goldogram',
    mine: true,
    rewardAddress: 'Go8c5p5yTestRewardAddress000',
  });
  assert.deepEqual(args, [
    '--fullnode',
    '--datadir',
    '/home/goldogram/.goldogram',
    '--mine',
    '--reward-address',
    'Go8c5p5yTestRewardAddress000',
  ]);
  assert.equal(args[0], '--fullnode');
  assert.ok(!args.includes('node'));
  assert.ok(args.indexOf('--fullnode') < args.indexOf('--mine'));
});

test('without mine flag there is no --mine', () => {
  const args = buildNodeArgs({ datadir: 'C:\\Users\\x\\.goldogram' });
  assert.deepEqual(args, ['--fullnode', '--datadir', 'C:\\Users\\x\\.goldogram']);
});

test('mine without reward address does not add --mine', () => {
  const args = buildNodeArgs({ datadir: '/data', mine: true, rewardAddress: '  ' });
  assert.ok(!args.includes('--mine'));
});

test('address alone does not add --validator without keystore', () => {
  const args = buildNodeArgs({
    datadir: '/data',
    enableValidator: true,
    validatorAddress: 'GoValAddr',
    hasKeystore: false,
  });
  assert.ok(!args.includes('--validator'));
  assert.ok(!args.includes('--validator-address'));
});

test('keystore + address adds --validator without --stake', () => {
  const args = buildNodeArgs({
    datadir: '/data',
    enableValidator: true,
    validatorAddress: 'GoValAddr',
    hasKeystore: true,
  });
  assert.ok(args.includes('--validator'));
  assert.ok(args.includes('--validator-address'));
  assert.equal(args[args.indexOf('--validator-address') + 1], 'GoValAddr');
  assert.ok(!args.includes('--stake'));
});

test('app version env is the desktop version the Hello advertises', () => {
  assert.deepEqual(appVersionEnv('1.2.35'), { GOGOGRAM_APP_VERSION: '1.2.35' });
  assert.deepEqual(appVersionEnv('  '), {});
});

test('node and miner launch env forces the QA mint listener off', () => {
  const env = coreLaunchEnv(
    { PATH: '/usr/bin', GOLDOGRAM_MINT_TEST_JWT: '1' },
    { SEED_NODES: '192.168.1.249:8333', GOLDOGRAM_MINT_TEST_JWT: '1', MINER_ADDRESS: 'GoX' },
  );
  assert.equal(env.GOLDOGRAM_MINT_TEST_JWT, '0');
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.SEED_NODES, '192.168.1.249:8333');
  assert.equal(env.MINER_ADDRESS, 'GoX');
  assert.equal(coreLaunchEnv({}, {}).GOLDOGRAM_MINT_TEST_JWT, '0');
});

test('gateway switch adds --gateway and its port only with a claim address', () => {
  const off = buildNodeArgs({ datadir: '/data', gateway: false, rewardAddress: 'GoReward' });
  assert.ok(!off.includes('--gateway'));
  const on = buildNodeArgs({
    datadir: '/data',
    gateway: true,
    gatewayPort: 18433,
    rewardAddress: 'GoReward',
  });
  assert.ok(on.includes('--gateway'));
  assert.equal(on[on.indexOf('--gateway-port') + 1], '18433');
});

test('p2p port is passed as --port', () => {
  const args = buildNodeArgs({ datadir: '/data', p2pPort: 18444 });
  assert.equal(args[args.indexOf('--port') + 1], '18444');
});
