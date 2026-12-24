'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { addPeer, readBook, mergePeers } = require('../src/peer_book');

test('add peer saves host:port and drops duplicates', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gog-peers-'));
  const a = addPeer(dir, '10.0.0.8:18333');
  assert.equal(a.ok, true);
  addPeer(dir, '10.0.0.8:18333');
  assert.deepEqual(readBook(dir), ['10.0.0.8:18333']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('mergePeers keeps bundled seeds, book, and typed peers', () => {
  assert.deepEqual(
    mergePeers(['a.example:18333'], ['10.0.0.8'], ['10.0.0.8:18333', 'b.example:18333']),
    ['a.example:18333', '10.0.0.8:18333', 'b.example:18333'],
  );
});
