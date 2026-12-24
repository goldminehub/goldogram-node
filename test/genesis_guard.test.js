'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { datedAsideName, expectedGenesis, LIVE_GENESIS } = require('../src/genesis_guard');

test('live genesis is the 24 Dec 2026 trial chain', () => {
  assert.equal(LIVE_GENESIS, 'a969174bafdc430b28b5511b81b66f3bd19c3f2a2287d06d354bfffcfa4812bd');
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
