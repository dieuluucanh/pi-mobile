/**
 * Effective-config negatives.
 *
 * Proves the flat ESLint config actually refuses the guarded network entry
 * points and the purity bans, instead of trusting that a rule object is right.
 * Every case is disposable: snippets are linted in memory against the real
 * config, so nothing is written to the repository.
 */

import { ESLint } from 'eslint';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @type {Array<{name: string, filePath: string, code: string, expect: 'error' | 'clean'}>} */
const cases = [
  {
    name: 'core: window.fetch is refused',
    filePath: 'packages/core/src/negatives/fetch-member.ts',
    code: "export const value = window.fetch('/probe');\n",
    expect: 'error',
  },
  {
    name: 'core: globalThis["fetch"] is refused',
    filePath: 'packages/core/src/negatives/fetch-bracket.ts',
    code: "export const value = globalThis['fetch']('/probe');\n",
    expect: 'error',
  },
  {
    name: 'core: navigator.sendBeacon is refused',
    filePath: 'packages/core/src/negatives/beacon.ts',
    code: "export const value = navigator.sendBeacon('/probe');\n",
    expect: 'error',
  },
  {
    name: 'core: self["WebSocket"] is refused',
    filePath: 'packages/core/src/negatives/socket.ts',
    code: "export const value = self['WebSocket'];\n",
    expect: 'error',
  },
  {
    name: 'core: bare fetch is refused',
    filePath: 'packages/core/src/negatives/bare-fetch.ts',
    code: "export const value = fetch('/probe');\n",
    expect: 'error',
  },
  {
    name: 'core: node builtin import is refused',
    filePath: 'packages/core/src/negatives/node-import.ts',
    code: "import fs from 'node:fs';\nexport const value = fs;\n",
    expect: 'error',
  },
  {
    name: 'core: React import is refused',
    filePath: 'packages/core/src/negatives/react-import.ts',
    code: "import * as React from 'react';\nexport const value = React;\n",
    expect: 'error',
  },
  {
    name: 'core: process global is refused',
    filePath: 'packages/core/src/negatives/process.ts',
    code: 'export const value = process.env.PROBE;\n',
    expect: 'error',
  },
  {
    name: 'core: portable module is clean',
    filePath: 'packages/core/src/negatives/clean.ts',
    code: 'export const value = { ok: true } as const;\n',
    expect: 'clean',
  },
  {
    name: 'core: product import of test-support is refused',
    filePath: 'packages/core/src/pi/test-support-import.ts',
    code: "import { installNetworkSentinel } from '../test-support/network-sentinel.js';\nexport const value = installNetworkSentinel;\n",
    expect: 'error',
  },
  {
    name: 'core: test-support itself is exempt',
    filePath: 'packages/core/src/test-support/negatives/probe.ts',
    code: "export const value = globalThis['fetch'];\n",
    expect: 'clean',
  },
  {
    name: 'web: React import is allowed',
    filePath: 'apps/web/src/negatives/react.tsx',
    code: "import * as React from 'react';\nexport const value = React;\n",
    expect: 'clean',
  },
  {
    name: 'web: globalThis.fetch is refused',
    filePath: 'apps/web/src/negatives/fetch.tsx',
    code: "export const value = globalThis.fetch('/probe');\n",
    expect: 'error',
  },
  {
    name: 'web: window["EventSource"] is refused',
    filePath: 'apps/web/src/negatives/events.tsx',
    code: "export const value = window['EventSource'];\n",
    expect: 'error',
  },
  {
    name: 'mobile: navigator.sendBeacon is refused',
    filePath: 'apps/mobile/src/negatives/beacon.tsx',
    code: "export const value = navigator.sendBeacon('/probe');\n",
    expect: 'error',
  },
];

const eslint = new ESLint({ cwd: repoRoot });
let failures = 0;

for (const testCase of cases) {
  const results = await eslint.lintText(testCase.code, {
    filePath: path.join(repoRoot, testCase.filePath),
  });
  const errors = results
    .flatMap((result) => result.messages)
    .filter((message) => message.severity === 2);
  const passed = testCase.expect === 'error' ? errors.length > 0 : errors.length === 0;
  if (!passed) {
    failures += 1;
    console.error(`FAIL  ${testCase.name}`);
    for (const error of errors) {
      console.error(`      line ${error.line}: ${error.ruleId} ${error.message}`);
    }
  } else {
    console.log(`ok    ${testCase.name}`);
  }
}

if (failures > 0) {
  console.error(`\n${failures} effective-config negative(s) failed.`);
  process.exitCode = 1;
} else {
  console.log(`\nAll ${cases.length} effective-config negatives passed.`);
}
