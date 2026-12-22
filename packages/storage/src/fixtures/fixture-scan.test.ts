/// <reference types="node" />
/**
 * Every checked-in storage fixture is UTF-8 text and scans clean.
 *
 * The export scanner is the shared F0 scanner, and the exception table is the
 * reviewed one: a storage fixture may never be authorized through it. The
 * whole `fixtures/storage/**` tree is read here, so a new fixture cannot land
 * unscanned.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isCleanScanResult, scanExportText } from '@pi-mobile/core';
import { describe, expect, it } from 'vitest';

const STORAGE_ROOT = 'fixtures/storage/';
const fixtureRoot = fileURLToPath(new URL('../../../../fixtures/storage', import.meta.url));
const exceptionsPath = fileURLToPath(
  new URL('../../../../fixtures/security/exceptions.json', import.meta.url),
);

function listFiles(directory: string, relative = ''): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const next = relative === '' ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...listFiles(path.join(directory, entry.name), next));
    } else {
      found.push(next);
    }
  }
  return found.sort();
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function exceptionPaths(): string[] {
  const parsed = JSON.parse(readFileSync(exceptionsPath, 'utf8')) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('The exception table is not an array.');
  }
  return parsed
    .filter((entry): entry is { path: string } => {
      return typeof entry === 'object' && entry !== null && 'path' in entry;
    })
    .map((entry) => entry.path);
}

describe('storage fixtures', () => {
  const files = listFiles(fixtureRoot);

  it('contains the documented fixture set', () => {
    expect(files).toEqual(
      expect.arrayContaining([
        'PROVENANCE.md',
        'manifest.json',
        'v1-session.jsonl',
        'v1-store.sqlite.b64',
        'v1-vault-envelope.json',
        'v1-workspace.json',
        'v2-store.idb.json',
        'v2-store.sqlite.b64',
      ]),
    );
  });

  it.each(files)('%s is UTF-8 text and scans clean', (file) => {
    const bytes = readFileSync(path.join(fixtureRoot, file));
    const text = decodeUtf8(bytes);
    const result = scanExportText({ completeness: 'complete', text });
    expect(isCleanScanResult(result), `${file}: ${JSON.stringify(result)}`).toBe(true);
  });

  it('has no reviewed exception entry', () => {
    expect(exceptionPaths().filter((entry) => entry.startsWith(STORAGE_ROOT))).toEqual([]);
  });
});
