'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { checkAsar } = require('../scripts/asar_resolve_test');

const broken = process.env.GOLDOGRAM_ASAR_210
  || '/tmp/gog-win-210/app/resources/app.asar';

test('2.1.0 app.asar fails require resolution', { skip: !fs.existsSync(broken) }, () => {
  const missing = checkAsar(broken);
  assert.ok(missing.length > 0, '2.1.0 must fail because runtime modules are missing');
  const specs = missing.map((m) => m.spec);
  assert.ok(specs.includes('fs-extra'), '2.1.0 is missing fs-extra: ' + specs.join(','));
});
