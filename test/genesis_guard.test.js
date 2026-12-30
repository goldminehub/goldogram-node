'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { moveAsideIfForeignGenesis, TRIAL_GENESIS, datedAsideName, expectedGenesis, LIVE_GENESIS } = require('../src/genesis_guard');

test('live genesis is the 1 January 2027 mainnet', () => {
  assert.equal(LIVE_GENESIS, 'b50b6acfe8f3d7e1448a080ce06fcdbcc49d71248edf36d6d2162119489d44bb');
  assert.equal(expectedGenesis({}), LIVE_GENESIS);
});

test('moved-aside directory name is dated and does not reuse the live path', () => {
  const name = datedAsideName('/tmp/chain', new Date('2026-12-24T15:04:05Z'));
  assert.match(name, /^\/tmp\/chain\.moved-\d{8}-\d{6}$/);
  assert.notEqual(name, '/tmp/chain');
});

test('move aside renames and never deletes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gog-genesis-'));
  const datadir = path.join(root, 'data');
  fs.mkdirSync(datadir);
  fs.writeFileSync(path.join(datadir, 'marker.txt'), 'keep');
  const aside = datadir + '.moved-test';
  fs.renameSync(datadir, aside);
  assert.equal(fs.existsSync(datadir), false);
  assert.equal(fs.readFileSync(path.join(aside, 'marker.txt'), 'utf8'), 'keep');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a datadir from the trial genesis is moved aside automatically', { skip: process.platform === 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gog-genesis-'));
  const datadir = path.join(root, 'data');
  const fake = (hash) => {
    const bin = path.join(root, 'core-' + hash.slice(0, 8));
    fs.writeFileSync(bin, '#!/bin/sh\necho datadir_genesis=' + hash + '\n', { mode: 0o755 });
    return bin;
  };
  fs.mkdirSync(path.join(datadir, 'blocks'), { recursive: true });
  fs.writeFileSync(path.join(datadir, 'blocks', 'db'), 'trial');

  const kept = moveAsideIfForeignGenesis({ binaryPath: fake(LIVE_GENESIS), datadir, env: {} });
  assert.equal(kept.moved, false);

  const r = moveAsideIfForeignGenesis({ binaryPath: fake(TRIAL_GENESIS), datadir, env: {} });
  assert.equal(r.moved, true);
  assert.equal(r.found, TRIAL_GENESIS);
  assert.equal(r.expected, LIVE_GENESIS);
  assert.equal(fs.existsSync(datadir), false);
  assert.equal(fs.readFileSync(path.join(r.to, 'blocks', 'db'), 'utf8'), 'trial');
  fs.rmSync(root, { recursive: true, force: true });
});
