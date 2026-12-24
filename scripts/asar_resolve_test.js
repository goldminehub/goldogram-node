'use strict';

/**
 * Unpack an app.asar and fail if any runtime require reachable from main or
 * preload cannot be resolved inside the package (Electron and Node builtins
 * excepted). Used to catch a package that ships electron-updater without
 * fs-extra and the rest of its dependency tree.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const BUILTIN = new Set([
  'assert', 'buffer', 'child_process', 'cluster', 'console', 'constants', 'crypto',
  'dgram', 'dns', 'domain', 'events', 'fs', 'http', 'http2', 'https', 'module',
  'net', 'os', 'path', 'perf_hooks', 'process', 'punycode', 'querystring',
  'readline', 'stream', 'string_decoder', 'timers', 'tls', 'tty', 'url', 'util',
  'v8', 'vm', 'worker_threads', 'zlib', 'electron',
]);

function isBuiltin(name) {
  if (!name) return true;
  if (name.startsWith('node:')) return true;
  const top = name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0];
  return BUILTIN.has(name) || BUILTIN.has(top);
}

function findAsarCli() {
  const candidates = [
    path.join(__dirname, '..', 'node_modules', '.bin', 'asar'),
    path.join(__dirname, '..', 'node_modules', '@electron', 'asar', 'bin', 'asar.js'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('asar CLI not found; run npm ci in the app worktree');
}

function extractAsar(asarPath, dest) {
  const cli = findAsarCli();
  fs.mkdirSync(dest, { recursive: true });
  if (cli.endsWith('.js')) {
    execFileSync(process.execPath, [cli, 'extract', asarPath, dest], { stdio: 'pipe' });
  } else {
    execFileSync(cli, ['extract', asarPath, dest], { stdio: 'pipe' });
  }
}

function readRequires(file) {
  const text = fs.readFileSync(file, 'utf8');
  const out = [];
  const re = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(text))) {
    // Optional requires sit in try/catch (debug -> supports-color). A missing
    // optional module does not stop launch. Unconditional requires still fail.
    const before = text.slice(Math.max(0, m.index - 400), m.index);
    if (/try\s*\{[^}]*$/.test(before)) continue;
    out.push(m[1]);
  }
  return out;
}

function resolveFrom(fromFile, spec, root) {
  if (spec.startsWith('.')) {
    const base = path.resolve(path.dirname(fromFile), spec);
    const tries = [base, base + '.js', base + '.json', path.join(base, 'index.js')];
    for (const t of tries) {
      if (fs.existsSync(t) && fs.statSync(t).isFile()) return t;
    }
    return null;
  }
  if (isBuiltin(spec)) return 'builtin';
  // Walk node_modules from the requiring file up to the asar root.
  let dir = path.dirname(fromFile);
  const parts = spec.split('/');
  while (true) {
    const candidate = path.join(dir, 'node_modules', ...parts);
    const tries = [candidate, candidate + '.js', path.join(candidate, 'index.js')];
    // package.json main
    const pkg = path.join(candidate, 'package.json');
    if (fs.existsSync(pkg)) {
      try {
        const main = JSON.parse(fs.readFileSync(pkg, 'utf8')).main;
        if (main) tries.unshift(path.join(candidate, main));
      } catch (_) {}
    }
    for (const t of tries) {
      if (fs.existsSync(t) && fs.statSync(t).isFile()) return t;
    }
    if (dir === root || dir === path.dirname(dir)) break;
    dir = path.dirname(dir);
  }
  return null;
}

function walkRequires(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const entries = [path.join(root, pkg.main || 'src/main.js')];
  const preload = path.join(root, 'src', 'preload.js');
  if (fs.existsSync(preload)) entries.push(preload);

  const missing = [];
  const seen = new Set();
  const queue = entries.filter((f) => fs.existsSync(f));
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.js') && !file.endsWith('.cjs') && !file.endsWith('.mjs')) continue;
    let reqs;
    try {
      reqs = readRequires(file);
    } catch (e) {
      missing.push({ from: path.relative(root, file), spec: '(unreadable)', error: e.message });
      continue;
    }
    for (const spec of reqs) {
      const resolved = resolveFrom(file, spec, root);
      if (!resolved) {
        missing.push({ from: path.relative(root, file), spec });
        continue;
      }
      if (resolved !== 'builtin' && !seen.has(resolved)) queue.push(resolved);
    }
  }
  return missing;
}

function checkAsar(asarPath) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gog-asar-resolve-'));
  try {
    extractAsar(asarPath, tmp);
    return walkRequires(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const asarPath = process.argv[2];
  if (!asarPath) {
    console.error('usage: node scripts/asar_resolve_test.js <app.asar>');
    process.exit(2);
  }
  const missing = checkAsar(asarPath);
  if (missing.length) {
    console.error('FAIL unresolved requires in ' + asarPath);
    for (const m of missing) console.error('  ' + m.from + ' requires ' + m.spec);
    process.exit(1);
  }
  console.log('PASS every require reachable from main and preload resolves in ' + asarPath);
}

if (require.main === module) main();

module.exports = { checkAsar, walkRequires };
