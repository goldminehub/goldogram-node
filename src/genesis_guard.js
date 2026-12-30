'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// Genesis of the mainnet that started on 2027-01-01 00:00 UTC.
// It changes if GENESIS_MESSAGE in the core changes.
const LIVE_GENESIS = 'b50b6acfe8f3d7e1448a080ce06fcdbcc49d71248edf36d6d2162119489d44bb';
const TRIAL_GENESIS = 'a969174bafdc430b28b5511b81b66f3bd19c3f2a2287d06d354bfffcfa4812bd';

function expectedGenesis(env) {
  const e = env || process.env;
  const override = e.GOLDOGRAM_EXPECT_GENESIS && String(e.GOLDOGRAM_EXPECT_GENESIS).trim();
  if (override) return override.toLowerCase();
  return LIVE_GENESIS;
}

function datedAsideName(datadir, now) {
  const d = now || new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = [
    d.getFullYear(),
    pad(d.getMonth() + 1),
    pad(d.getDate()),
    '-',
    pad(d.getHours()),
    pad(d.getMinutes()),
    pad(d.getSeconds()),
  ].join('');
  return datadir + '.moved-' + stamp;
}

function readDatadirGenesis(binaryPath, datadir) {
  if (!datadir || !fs.existsSync(datadir)) return { state: 'empty', hash: '' };
  const blocks = path.join(datadir, 'blocks');
  if (!fs.existsSync(blocks)) return { state: 'empty', hash: '' };
  const r = spawnSync(binaryPath, ['--print-datadir-genesis', '--datadir', datadir], {
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
  const out = String((r && r.stdout) || '') + String((r && r.stderr) || '');
  const m = out.match(/datadir_genesis=([0-9a-fA-F]+|empty)/);
  if (!m) {
    return { state: 'error', hash: '', detail: out.trim() || ('exit ' + (r && r.status)) };
  }
  if (m[1] === 'empty') return { state: 'empty', hash: '' };
  return { state: 'present', hash: m[1].toLowerCase() };
}

/**
 * If the datadir holds another chain, rename it aside. Never delete.
 * Returns { moved: false } or { moved: true, from, to, found, expected }.
 */
function moveAsideIfForeignGenesis({ binaryPath, datadir, env, now }) {
  const expected = expectedGenesis(env);
  const got = readDatadirGenesis(binaryPath, datadir);
  if (got.state === 'empty') return { moved: false, expected, found: '' };
  if (got.state === 'error') {
    return { moved: false, expected, found: '', error: got.detail || 'could not read datadir genesis' };
  }
  if (got.hash === expected) return { moved: false, expected, found: got.hash };
  let dest = datedAsideName(datadir, now);
  let n = 1;
  while (fs.existsSync(dest)) {
    dest = datedAsideName(datadir, now) + '-' + n;
    n += 1;
  }
  fs.renameSync(datadir, dest);
  return { moved: true, from: datadir, to: dest, found: got.hash, expected };
}

module.exports = {
  LIVE_GENESIS,
  TRIAL_GENESIS,
  expectedGenesis,
  datedAsideName,
  readDatadirGenesis,
  moveAsideIfForeignGenesis,
};
