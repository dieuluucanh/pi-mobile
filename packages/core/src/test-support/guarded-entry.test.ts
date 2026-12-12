import { describe, expect, it } from 'vitest';

// Core tests have no Node ambient types. Every builtin below is test-only: the
// guard is exercised in fresh processes, never in the portable product graph.
// @ts-expect-error - test-only Node builtin
const { spawnSync } = await import('node:child_process');

// @ts-expect-error - test-only Node global
const execPath: string = process.execPath;

const GUARD_URL = new URL('./network-sentinel.ts', import.meta.url).href;
const DIST_URL = new URL('../../dist/index.js', import.meta.url).href;

function runGuardedScript(script: string) {
  return spawnSync(
    execPath,
    ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script],
    { encoding: 'utf8', timeout: 60_000 },
  );
}

/**
 * The Step 6 smoke moved here: a fresh process installs the same guard, then
 * imports the clean built entry for the first time. A module that performed
 * network I/O at evaluation time would throw before any assertion ran.
 */
const GUARDED_SMOKE = `
import assert from 'node:assert/strict';
const guard = await import(${JSON.stringify(GUARD_URL)});
const restore = guard.installNetworkSentinel();
try {
  const core = await import(${JSON.stringify(DIST_URL)});
  assert.equal(core.FOUNDATION_PACKAGE, '@pi-mobile/core');

  const canonical = core.classifyEndpoint('https://API.OpenAI.COM:443/path?x=1#fragment');
  assert.equal(canonical.kind, 'public');
  assert.equal(canonical.reason, 'public-name');
  assert.equal(canonical.decision, 'allow');
  assert.equal(canonical.origin, 'https://api.openai.com');
  assert.equal(canonical.requiresPeerVerification, true);

  const userinfo = core.classifyEndpoint('https://@api.openai.com');
  assert.equal(userinfo.kind, 'credentials');
  assert.equal(userinfo.reason, 'userinfo');
  assert.equal(userinfo.decision, 'deny');
  assert.equal(userinfo.origin, null);

  for (const malformed of ['not a url', 'https:/example.com']) {
    const refused = core.classifyEndpoint(malformed);
    assert.equal(refused.kind, 'invalid');
    assert.equal(refused.decision, 'deny');
    assert.equal(refused.origin, null);
  }

  assert.equal('canonicalOrigin' in core, false);
} finally {
  restore();
}
console.log('GUARDED_SMOKE_OK');
`;

/**
 * Negative control: a disposable module calls a guarded API at evaluation
 * time. The exact sentinel failure is required, so the run proves refusal
 * rather than a network attempt that happened to fail.
 */
const GUARDED_NEGATIVE = `
import assert from 'node:assert/strict';
const guard = await import(${JSON.stringify(GUARD_URL)});
const restore = guard.installNetworkSentinel();
try {
  const disposable = 'data:text/javascript,' + encodeURIComponent(
    "export const value = await fetch('https://example.invalid/probe');",
  );
  let thrown;
  try {
    await import(disposable);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof guard.NetworkSentinelViolation, 'expected the sentinel, got ' + String(thrown));
  assert.equal(thrown.api, 'fetch');
  assert.equal(thrown.message, guard.NETWORK_SENTINEL_MESSAGE + ' (fetch)');
} finally {
  restore();
}
console.log('GUARDED_NEGATIVE_OK');
`;

describe('guarded built entry', () => {
  it('imports the clean built entry in a fresh guarded process', () => {
    const result = runGuardedScript(GUARDED_SMOKE);
    expect(result.status, `stderr: ${String(result.stderr)}`).toBe(0);
    expect(String(result.stdout)).toContain('GUARDED_SMOKE_OK');
  });

  it('refuses a guarded API called during module evaluation', () => {
    const result = runGuardedScript(GUARDED_NEGATIVE);
    expect(result.status, `stderr: ${String(result.stderr)}`).toBe(0);
    expect(String(result.stdout)).toContain('GUARDED_NEGATIVE_OK');
  });
});
