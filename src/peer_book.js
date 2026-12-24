'use strict';

const fs = require('fs');
const path = require('path');
const { parseSeedText, normalizeSeed } = require('./seeds');

function bookPath(userData) {
  return path.join(userData, 'peer-book.txt');
}

function readBook(userData) {
  try {
    return parseSeedText(fs.readFileSync(bookPath(userData), 'utf8'));
  } catch (_) {
    return [];
  }
}

function writeBook(userData, peers) {
  fs.mkdirSync(userData, { recursive: true });
  const lines = ['# Saved peer book. One host:port per line.'];
  const seen = new Set();
  for (const p of peers || []) {
    const n = normalizeSeed(p);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    lines.push(n);
  }
  fs.writeFileSync(bookPath(userData), lines.join('\n') + '\n');
  return [...seen];
}

function addPeer(userData, raw) {
  const n = normalizeSeed(raw);
  if (!n) return { ok: false, error: 'Enter a peer as host:port' };
  const cur = readBook(userData);
  if (!cur.includes(n)) cur.push(n);
  writeBook(userData, cur);
  return { ok: true, peer: n, peers: cur };
}

function mergePeers(...lists) {
  const out = [];
  for (const list of lists) {
    for (const raw of list || []) {
      const n = normalizeSeed(raw);
      if (n && !out.includes(n)) out.push(n);
    }
  }
  return out;
}

module.exports = { bookPath, readBook, writeBook, addPeer, mergePeers };
