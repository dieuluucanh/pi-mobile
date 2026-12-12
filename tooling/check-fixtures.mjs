#!/usr/bin/env node
/**
 * Fixture guard.
 *
 * Scans every fixture path and payload under `fixtures/**` with the built
 * shared scanner and requires the reviewed exception table to match the
 * findings exactly. Reads are raw-byte, chunked and bounded before buffering
 * or decoding; a link, non-regular file, short read, encoding error or byte
 * overflow is a typed failure, never a scanned prefix.
 *
 * `--verify-index` additionally proves that the stage-0 fixture set, modes and
 * raw blob bytes equal the live worktree, reading the index through
 * `git ls-files -z --stage` and `git cat-file` without mutating it.
 *
 * The in-memory self-test runs first in both modes and prints its lines.
 * The repository is resolved from `--target` (default: the caller's cwd),
 * never from this module's location.
 */

import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { TextDecoder } from 'node:util';

const FIXTURE_ROOT = 'fixtures';
const SECURITY_ROOT = 'fixtures/security/';
const EXCEPTIONS_PATH = 'fixtures/security/exceptions.json';
const SCANNER_PATH = ['packages', 'core', 'dist', 'index.js'];
const PER_FILE_LIMIT = 4 * 1024 * 1024;
const CORPUS_LIMIT = 32 * 1024 * 1024;
const CHUNK_SIZE = 64 * 1024;
const REGULAR_MODES = new Set(['100644', '100755']);
const SCAN_RULES = new Set([
  'scan.credential-header',
  'scan.credential-json',
  'scan.bearer-token',
  'scan.pem-private-key',
  'scan.url-userinfo',
  'scan.known-token-prefix',
  'scan.jwt',
  'scan.key-value-credential',
]);
const GIT_LOCATION_KEYS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'];
const GIT_DISCARDED_KEYS = [
  'GIT_TERMINAL_PROMPT',
  'GIT_PREFIX',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
];

let failures = 0;

class FixtureGuardError extends Error {
  constructor(rule, detail) {
    super(detail);
    this.name = 'FixtureGuardError';
    this.rule = rule;
  }
}

function fail(rule, detail) {
  failures += 1;
  console.log(`FAIL  ${rule}${detail ? `: ${detail}` : ''}`);
}

function summarize(entries) {
  const unique = [...new Set(entries)];
  const shown = unique.slice(0, 5).join(', ');
  return unique.length > 5 ? `${shown} (+${unique.length - 5} more)` : shown;
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

function parseArgs(argv) {
  let target = process.cwd();
  let verifyIndex = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--verify-index') {
      verifyIndex = true;
    } else if (argument === '--target') {
      const value = argv[index + 1];
      if (!value) throw new FixtureGuardError('fixture.arguments', '--target requires a value');
      target = value;
      index += 1;
    } else if (argument.startsWith('--target=')) {
      target = argument.slice('--target='.length);
    } else {
      throw new FixtureGuardError('fixture.arguments', `unknown argument: ${argument}`);
    }
  }
  return { target: path.resolve(target), verifyIndex };
}

/**
 * Read a bounded raw-byte stream. Caps are checked against the declared size
 * and again for every chunk, so nothing over the per-file or corpus budget is
 * ever buffered. A stream shorter than its declared size is incomplete input;
 * a longer one is a changed file, reported the same way.
 */
function readBoundedSource(source, limits, label) {
  const { perFileLimit, corpusLimit, used } = limits;
  if (!Number.isSafeInteger(source.size) || source.size < 0) {
    throw new FixtureGuardError('fixture.incomplete-input', `${label}: unknown size`);
  }
  if (source.size > perFileLimit) {
    throw new FixtureGuardError('fixture.byte-limit', `${label}: per-file cap`);
  }
  if (used.bytes + source.size > corpusLimit) {
    throw new FixtureGuardError('fixture.byte-limit', `${label}: corpus cap`);
  }

  const chunks = [];
  let total = 0;
  for (;;) {
    const remaining = Math.min(perFileLimit - total, corpusLimit - used.bytes - total);
    if (remaining <= 0) {
      if (source.read(1).length > 0) {
        throw new FixtureGuardError('fixture.byte-limit', `${label}: cap`);
      }
      break;
    }
    const chunk = source.read(Math.min(CHUNK_SIZE, remaining));
    if (chunk.length === 0) break;
    total += chunk.length;
    chunks.push(chunk);
  }
  if (total !== source.size) {
    throw new FixtureGuardError('fixture.incomplete-input', `${label}: short or interrupted read`);
  }
  used.bytes += total;
  return Buffer.concat(chunks, total);
}

/** Strict UTF-8, no BOM: an undecodable payload is never scanned. */
function decodeFixture(raw, label) {
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    throw new FixtureGuardError('fixture.invalid-encoding', `${label}: BOM`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    throw new FixtureGuardError('fixture.invalid-encoding', `${label}: invalid UTF-8`);
  }
}

function readFixtureFile(root, relativePath, limits) {
  const absolutePath = path.join(root, relativePath);
  let entry;
  try {
    entry = fs.lstatSync(absolutePath);
  } catch {
    throw new FixtureGuardError('fixture.incomplete-input', `${relativePath}: unreadable`);
  }
  if (entry.isSymbolicLink() || !entry.isFile()) {
    throw new FixtureGuardError('fixture.incomplete-input', `${relativePath}: not a regular file`);
  }

  let descriptor;
  try {
    descriptor = fs.openSync(absolutePath, 'r');
  } catch {
    throw new FixtureGuardError('fixture.incomplete-input', `${relativePath}: unreadable`);
  }
  try {
    let opened;
    try {
      opened = fs.fstatSync(descriptor);
    } catch {
      throw new FixtureGuardError('fixture.incomplete-input', `${relativePath}: unreadable`);
    }
    if (!opened.isFile()) {
      throw new FixtureGuardError(
        'fixture.incomplete-input',
        `${relativePath}: not a regular file`,
      );
    }
    const source = {
      size: opened.size,
      read(max) {
        const chunk = Buffer.allocUnsafe(max);
        let read;
        try {
          read = fs.readSync(descriptor, chunk, 0, max, null);
        } catch {
          throw new FixtureGuardError(
            'fixture.incomplete-input',
            `${relativePath}: interrupted read`,
          );
        }
        return chunk.subarray(0, read);
      },
    };
    return readBoundedSource(source, limits, relativePath);
  } finally {
    fs.closeSync(descriptor);
  }
}

function listWorktreeFixtures(root) {
  const found = [];
  const visit = (absoluteDir, relativeDir) => {
    let entries;
    try {
      entries = fs.readdirSync(absoluteDir, { withFileTypes: true });
    } catch {
      throw new FixtureGuardError(
        'fixture.incomplete-input',
        `${relativeDir}: unreadable directory`,
      );
    }
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      const absolute = path.join(absoluteDir, entry.name);
      const relative = `${relativeDir}/${entry.name}`;
      if (entry.isDirectory()) visit(absolute, relative);
      else found.push(relative);
    }
  };
  visit(path.join(root, FIXTURE_ROOT), FIXTURE_ROOT);
  return found;
}

async function loadScanner(root) {
  const modulePath = path.join(root, ...SCANNER_PATH);
  let scannerModule;
  try {
    scannerModule = await import(pathToFileURL(modulePath).href);
  } catch {
    throw new FixtureGuardError(
      'fixture.scanner-unavailable',
      'packages/core/dist/index.js could not be imported',
    );
  }
  if (typeof scannerModule.scanExportText !== 'function') {
    throw new FixtureGuardError(
      'fixture.scanner-unavailable',
      'packages/core/dist/index.js exports no scanExportText',
    );
  }
  return scannerModule.scanExportText;
}

function scanFixture(scanExportText, text, relativePath) {
  const result = scanExportText({ completeness: 'complete', text });
  if (!result.ok) {
    throw new FixtureGuardError('fixture.scan-refused', `${relativePath}: ${result.refusal.code}`);
  }
  if (result.truncated) {
    throw new FixtureGuardError('fixture.scan-truncated', relativePath);
  }
  return result.findings.map((finding) => finding.ruleId);
}

function readExceptions(root) {
  const absolutePath = path.join(root, EXCEPTIONS_PATH);
  let raw;
  try {
    raw = fs.readFileSync(absolutePath);
  } catch {
    throw new FixtureGuardError('fixture.exceptions-invalid', `${EXCEPTIONS_PATH}: unreadable`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new FixtureGuardError('fixture.exceptions-invalid', `${EXCEPTIONS_PATH}: invalid JSON`);
  }
  if (!Array.isArray(parsed)) {
    throw new FixtureGuardError('fixture.exceptions-invalid', `${EXCEPTIONS_PATH}: not an array`);
  }

  const entries = parsed.map((item, index) => {
    const label = `${EXCEPTIONS_PATH}[${index}]`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new FixtureGuardError('fixture.exceptions-invalid', `${label}: not an object`);
    }
    const keys = Object.keys(item).sort();
    if (keys.length !== 3 || keys[0] !== 'path' || keys[1] !== 'rule' || keys[2] !== 'sha256') {
      throw new FixtureGuardError(
        'fixture.exceptions-invalid',
        `${label}: expected exactly path, rule, sha256`,
      );
    }
    const entryPath = item.path;
    if (
      typeof entryPath !== 'string' ||
      entryPath.length <= SECURITY_ROOT.length ||
      !entryPath.startsWith(SECURITY_ROOT) ||
      entryPath.includes('\\') ||
      path.posix.normalize(entryPath) !== entryPath
    ) {
      throw new FixtureGuardError('fixture.exceptions-invalid', `${label}: unsafe path`);
    }
    if (!SCAN_RULES.has(item.rule)) {
      throw new FixtureGuardError('fixture.exceptions-invalid', `${label}: unknown rule`);
    }
    if (typeof item.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(item.sha256)) {
      throw new FixtureGuardError('fixture.exceptions-invalid', `${label}: invalid sha256`);
    }
    return { path: entryPath, rule: item.rule, sha256: item.sha256 };
  });

  const key = (entry) => `${entry.path}\u0000${entry.rule}`;
  for (let index = 1; index < entries.length; index += 1) {
    if (key(entries[index - 1]) >= key(entries[index])) {
      throw new FixtureGuardError(
        'fixture.exceptions-invalid',
        `${EXCEPTIONS_PATH}: entries are not sorted by path then rule, or are duplicated`,
      );
    }
  }
  return entries;
}

function scanWorktree(root, scanExportText) {
  const files = listWorktreeFixtures(root);
  const limits = { perFileLimit: PER_FILE_LIMIT, corpusLimit: CORPUS_LIMIT, used: { bytes: 0 } };
  const observed = [];
  const rawByPath = new Map();
  for (const relativePath of files) {
    const raw = readFixtureFile(root, relativePath, limits);
    const text = decodeFixture(raw, relativePath);
    const sha256 = createHash('sha256').update(raw).digest('hex');
    rawByPath.set(relativePath, raw);
    for (const rule of scanFixture(scanExportText, text, relativePath)) {
      observed.push({ path: relativePath, rule, sha256 });
    }
  }
  return { files, observed, rawByPath, corpusBytes: limits.used.bytes };
}

function compareFindings(expected, observed) {
  const problems = [];
  const expectedByKey = new Map(
    expected.map((entry) => [`${entry.path}\u0000${entry.rule}`, entry]),
  );
  const observedByKey = new Map();
  for (const entry of observed) {
    const key = `${entry.path}\u0000${entry.rule}`;
    if (observedByKey.has(key)) {
      problems.push(`duplicate finding ${entry.path} ${entry.rule}`);
      continue;
    }
    observedByKey.set(key, entry);
  }
  for (const [key, entry] of observedByKey) {
    const expectedEntry = expectedByKey.get(key);
    if (expectedEntry === undefined) {
      const samePath = expected.some((candidate) => candidate.path === entry.path);
      problems.push(`${samePath ? 'unexpected rule' : 'new finding'} ${entry.path} ${entry.rule}`);
    } else if (expectedEntry.sha256 !== entry.sha256) {
      problems.push(`changed hash ${entry.path} ${entry.rule}`);
    }
  }
  for (const [key, entry] of expectedByKey) {
    if (!observedByKey.has(key)) {
      problems.push(`missing expected finding ${entry.path} ${entry.rule}`);
    }
  }
  return problems;
}

function buildGitEnv(target) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_CONFIG_') || GIT_DISCARDED_KEYS.includes(key)) delete env[key];
  }
  env.GIT_TERMINAL_PROMPT = '0';
  for (const key of GIT_LOCATION_KEYS) {
    const value = process.env[key];
    if (value === undefined || value === '') continue;
    const resolved = path.resolve(target, value);
    if (!isInside(target, resolved)) {
      throw new FixtureGuardError('fixture.index-read', `${key} resolves outside --target`);
    }
    env[key] = resolved;
  }
  return env;
}

function runGit(target, env, args) {
  const result = spawnSync('git', ['-C', target, ...args], {
    cwd: target,
    env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    throw new FixtureGuardError('fixture.index-read', 'git could not be executed');
  }
  return result;
}

function readIndexEntries(target, env) {
  const result = runGit(target, env, ['ls-files', '-z', '--stage']);
  if (result.status !== 0) {
    throw new FixtureGuardError('fixture.index-read', 'git ls-files failed');
  }
  const records = [];
  const buffer = result.stdout;
  let start = 0;
  for (let index = 0; index <= buffer.length; index += 1) {
    if (index === buffer.length || buffer[index] === 0) {
      if (index > start) records.push(buffer.subarray(start, index).toString('utf8'));
      start = index + 1;
    }
  }

  const entries = [];
  for (const record of records) {
    const tab = record.indexOf('\t');
    if (tab === -1) {
      throw new FixtureGuardError('fixture.index-read', 'malformed index record');
    }
    const meta = record.slice(0, tab).split(' ');
    if (meta.length !== 3) {
      throw new FixtureGuardError('fixture.index-read', 'malformed index record');
    }
    entries.push({
      mode: meta[0],
      blob: meta[1],
      stage: meta[2],
      path: record.slice(tab + 1),
    });
  }
  return entries;
}

/**
 * Compare the stage-0 fixture entries with the live worktree. The index is
 * only read; nothing is staged, refreshed or written. Blob bytes have their
 * own corpus budget, separate from the worktree scan.
 */
function verifyIndex(target, worktreeRaw) {
  const env = buildGitEnv(target);
  const entries = readIndexEntries(target, env);
  const fixtureEntries = entries.filter(
    (entry) => entry.path === FIXTURE_ROOT || entry.path.startsWith(`${FIXTURE_ROOT}/`),
  );

  const unmerged = fixtureEntries.filter((entry) => entry.stage !== '0');
  if (unmerged.length > 0) {
    fail(
      'fixture.index-unmerged',
      summarize(unmerged.map((entry) => `${entry.path} (stage ${entry.stage})`)),
    );
  } else {
    console.log('ok    index fixture entries are stage 0');
  }

  const nonRegular = fixtureEntries.filter((entry) => !REGULAR_MODES.has(entry.mode));
  if (nonRegular.length > 0) {
    fail(
      'fixture.index-mode',
      summarize(nonRegular.map((entry) => `${entry.path} (mode ${entry.mode})`)),
    );
  } else {
    console.log('ok    index fixture entries are regular files');
  }

  const readable = fixtureEntries.filter(
    (entry) => entry.stage === '0' && REGULAR_MODES.has(entry.mode),
  );
  const indexPaths = new Set(readable.map((entry) => entry.path));
  const worktreePaths = new Set(worktreeRaw.keys());
  const stagedOnly = [...indexPaths].filter((entryPath) => !worktreePaths.has(entryPath));
  const worktreeOnly = [...worktreePaths].filter((entryPath) => !indexPaths.has(entryPath));
  if (stagedOnly.length > 0) fail('fixture.index-staged-only', summarize(stagedOnly));
  if (worktreeOnly.length > 0) fail('fixture.index-worktree-only', summarize(worktreeOnly));
  if (stagedOnly.length === 0 && worktreeOnly.length === 0) {
    console.log('ok    index fixture set equals worktree fixture set');
  }

  const before = failures;
  const used = { bytes: 0 };
  let compared = 0;
  for (const entry of readable) {
    const live = worktreeRaw.get(entry.path);
    if (live === undefined) continue;

    const sizeResult = runGit(target, env, ['cat-file', '-s', entry.blob]);
    if (sizeResult.status !== 0) {
      fail('fixture.index-read', `${entry.path}: size unreadable`);
      continue;
    }
    const size = Number.parseInt(sizeResult.stdout.toString('utf8').trim(), 10);
    if (!Number.isSafeInteger(size) || size < 0) {
      fail('fixture.index-read', `${entry.path}: invalid size`);
      continue;
    }
    if (size > PER_FILE_LIMIT || used.bytes + size > CORPUS_LIMIT) {
      fail('fixture.byte-limit', `${entry.path}: index corpus cap`);
      continue;
    }

    const blobResult = runGit(target, env, ['cat-file', 'blob', entry.blob]);
    if (blobResult.status !== 0) {
      fail('fixture.index-read', `${entry.path}: blob unreadable`);
      continue;
    }
    const blob = blobResult.stdout;
    if (blob.length !== size) {
      fail('fixture.incomplete-input', `${entry.path}: short blob`);
      continue;
    }
    used.bytes += size;
    if (!blob.equals(live)) {
      fail('fixture.index-worktree-mismatch', entry.path);
      continue;
    }
    compared += 1;
  }
  if (failures === before) {
    console.log(
      `ok    index fixture bytes equal worktree bytes (${compared} files, ${used.bytes} bytes)`,
    );
  }
}

function stubSource(chunks, size) {
  let next = 0;
  return {
    size,
    read(max) {
      const chunk = chunks[next] ?? Buffer.alloc(0);
      next += 1;
      return chunk.length > max ? chunk.subarray(0, max) : chunk;
    },
  };
}

function selfTestLimits(perFileLimit, corpusLimit) {
  return { perFileLimit, corpusLimit, used: { bytes: 0 } };
}

/**
 * In-memory self-test with injected tiny budgets and stream stubs. It touches
 * no file and proves the cap, encoding and short-read edges before any corpus
 * is read.
 */
function runSelfTest() {
  let failed = 0;
  const expectRule = (name, action, rule) => {
    try {
      action();
      console.log(`FAIL  self-test: ${name}: no error`);
      failed += 1;
    } catch (error) {
      if (error instanceof FixtureGuardError && error.rule === rule) {
        console.log(`ok    self-test: ${name}`);
      } else {
        console.log(`FAIL  self-test: ${name}: wrong error`);
        failed += 1;
      }
    }
  };
  const expectPass = (name, action) => {
    try {
      action();
      console.log(`ok    self-test: ${name}`);
    } catch {
      console.log(`FAIL  self-test: ${name}`);
      failed += 1;
    }
  };

  expectPass('exact per-file cap', () => {
    const raw = readBoundedSource(
      stubSource([Buffer.alloc(10, 0x61)], 10),
      selfTestLimits(10, 100),
      'self-test',
    );
    if (raw.length !== 10) throw new Error('wrong length');
  });

  expectRule(
    'one byte over per-file cap',
    () =>
      readBoundedSource(
        stubSource([Buffer.alloc(11, 0x61)], 11),
        selfTestLimits(10, 100),
        'self-test',
      ),
    'fixture.byte-limit',
  );

  const sharedLimits = selfTestLimits(10, 15);
  expectPass('aggregate: first file fits', () => {
    readBoundedSource(stubSource([Buffer.alloc(10, 0x61)], 10), sharedLimits, 'self-test:first');
  });
  expectRule(
    'aggregate overflow with individually valid files',
    () =>
      readBoundedSource(stubSource([Buffer.alloc(10, 0x62)], 10), sharedLimits, 'self-test:second'),
    'fixture.byte-limit',
  );

  expectRule(
    'invalid UTF-8',
    () => decodeFixture(Buffer.from([0x66, 0x80]), 'self-test'),
    'fixture.invalid-encoding',
  );
  expectRule(
    'truncated multibyte UTF-8',
    () => decodeFixture(Buffer.from([0x66, 0xc3]), 'self-test'),
    'fixture.invalid-encoding',
  );
  expectRule(
    'short stream with clean partial bytes',
    () =>
      readBoundedSource(
        stubSource([Buffer.from('clean')], 8),
        selfTestLimits(100, 100),
        'self-test',
      ),
    'fixture.incomplete-input',
  );

  return failed;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  let targetStat;
  try {
    targetStat = fs.statSync(options.target);
  } catch {
    throw new FixtureGuardError('fixture.target', '--target is not readable');
  }
  if (!targetStat.isDirectory()) {
    throw new FixtureGuardError('fixture.target', '--target is not a directory');
  }

  failures += runSelfTest();
  if (failures > 0) return;

  const scanExportText = await loadScanner(options.target);
  const exceptions = readExceptions(options.target);
  const scanned = scanWorktree(options.target, scanExportText);
  for (const entry of scanned.observed) {
    console.log(`ok    fixture ${entry.path} ${entry.rule} ${entry.sha256}`);
  }
  console.log(`ok    corpus ${scanned.files.length} files, ${scanned.corpusBytes} bytes`);

  const problems = compareFindings(exceptions, scanned.observed);
  for (const entry of scanned.observed) {
    if (!entry.path.startsWith(SECURITY_ROOT)) {
      problems.push(`positive outside fixtures/security: ${entry.path} ${entry.rule}`);
    }
  }
  if (problems.length === 0) {
    console.log(`ok    exceptions table matches ${scanned.observed.length} finding(s)`);
  }
  for (const problem of problems) fail('fixture.exceptions', problem);

  if (options.verifyIndex) verifyIndex(options.target, scanned.rawByPath);
}

try {
  await main();
} catch (error) {
  if (error instanceof FixtureGuardError) {
    fail(error.rule, error.message);
  } else {
    fail('fixture.guard', error instanceof Error ? error.message : 'unexpected failure');
  }
}

if (failures > 0) {
  console.log(`\n${failures} fixture check(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll fixture checks passed.');
}
