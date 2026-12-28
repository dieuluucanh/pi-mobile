import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { scanDirectory, scanText } from './check-artifact.mjs';

const benignJavaScript = `
const schema = { credentials: { apiKey: schema.optional(), api_key: schema.optional() } };
const flag = { credentials: { apiKey: !0 } };
const choose = protocol => protocol === "anthropic" ? "x-api-key" : "authorization";
const next = { ...provider, credentials: { apiKey: t } };
`;

test('retains all raw findings and classifies only proven non-literal code contexts', () => {
  const result = scanText(benignJavaScript, 'benign.js');
  assert.equal(result.rawFindings.length, 5);
  assert.equal(result.benign.length, 5);
  assert.deepEqual(result.unresolved, []);
  assert.equal(
    result.benign.filter((finding) => finding.classification === 'benign-header-name-selection')
      .length,
    1,
  );
});

test('keeps literal credentials, header values, tokens and code-like assignments unresolved', () => {
  const cases = [
    ['literal.js', 'const config = { credentials: { apiKey: "synthetic-secret-value" } };'],
    [
      'header.js',
      'const config = { headers: { authorization: "Bearer synthetic-secret-value" } };',
    ],
    [
      'conditional.js',
      'const choose = protocol => protocol === "anthropic" ? "x-api-key" : "synthetic-secret-value";',
    ],
    ['raw.js', 'apiKey=syntheticsecretvalue'],
    ['call.js', 'const config = { credentials: { apiKey: makeKey("synthetic-secret-value") } };'],
    ['identifier.js', 'const config = { credentials: { apiKey: actualSecretVariable } };'],
    [
      'pem.js',
      'const pem = "-----BEGIN PRIVATE KEY-----\\nsynthetic\\n-----END PRIVATE KEY-----";',
    ],
    ['jwt.js', 'const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123";'],
  ];
  for (const [file, text] of cases) {
    const result = scanText(text, file);
    assert.ok(result.rawFindings.length > 0, file);
    assert.ok(result.unresolved.length > 0, file);
    assert.equal(result.benign.length, 0, file);
  }
});

test('fails closed for parse errors, private paths and export-looking files', () => {
  assert.ok(scanText('const =', 'bad.js').unresolved.length > 0);
  assert.ok(scanText('C:\\Users\\synthetic\\private.txt', 'private.txt').unresolved.length > 0);
  assert.ok(scanText('ordinary text', 'export.zip').unresolved.length > 0);
  assert.deepEqual(scanText('const total = { tokens: 1200 };', 'clean.js').unresolved, []);
});

test('scans disposable caches and removes only the synthetic negative control', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-mobile-artifact-test-'));
  try {
    const clean = path.join(directory, 'clean.json');
    const negative = path.join(directory, 'negative.json');
    fs.writeFileSync(clean, '{"totalTokens":1200}');
    fs.writeFileSync(negative, '{"apiKey":"synthetic-secret-value"}');
    const rejected = scanDirectory(directory);
    assert.equal(rejected.clean, false);
    assert.ok(rejected.unresolved.length > 0);
    fs.rmSync(negative);
    const accepted = scanDirectory(directory);
    assert.equal(accepted.clean, true);
    assert.equal(accepted.rawFindingCount, 0);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
