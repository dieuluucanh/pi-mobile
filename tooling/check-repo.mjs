#!/usr/bin/env node
/**
 * Repository guard.
 *
 * Inspects the actual Git index and the anchored root ignore rules of an
 * explicit target repository. It resolves the repository from `--target`
 * (default: the caller's cwd), never from this module's location, and reads no
 * Git or file state outside `--target` plus its own module paths.
 *
 * The index is read NUL-safe (`git ls-files -z --stage`), so path names are
 * never re-quoted or split. Only path names, modes, stages and the pinned
 * manifest/authority files are inspected: there is no broad content scan and
 * no private read.
 */

import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const DIRECTOR_SHA256 = '8a735d3daf1bdf2b22e4154269b7670f00c535e1fc210a102b79ea7f982f2138';
const DIRECTOR_BLOB = '99185adc5a04c9163aaabd10609c9b650e51fb92';
const PACKAGE_MANAGER = 'pnpm@10.34.9';
const REGULAR_MODES = new Set(['100644', '100755']);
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

function pass(name) {
  console.log(`ok    ${name}`);
}

function fail(name, detail) {
  failures += 1;
  console.log(`FAIL  ${name}${detail ? `: ${detail}` : ''}`);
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

function parseTarget(argv) {
  let target = process.cwd();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--target') {
      const value = argv[index + 1];
      if (!value) throw new Error('--target requires a value');
      target = value;
      index += 1;
    } else if (argument.startsWith('--target=')) {
      target = argument.slice('--target='.length);
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return path.resolve(target);
}

/**
 * Build a Git environment that cannot be redirected outside the target.
 * Inherited GIT_CONFIG_* and prompt noise is cleared; the three location
 * variables are kept only when they resolve inside the target.
 */
function buildGitEnv(target) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_CONFIG_') || GIT_DISCARDED_KEYS.includes(key)) delete env[key];
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
  env.GIT_CONFIG_GLOBAL = nullDevice;
  env.GIT_CONFIG_SYSTEM = nullDevice;

  for (const key of GIT_LOCATION_KEYS) {
    const value = process.env[key];
    if (value === undefined || value === '') continue;
    const resolved = path.resolve(target, value);
    if (!isInside(target, resolved)) {
      throw new Error(`${key} resolves outside --target`);
    }
    env[key] = resolved;
  }
  return env;
}

function runGit(target, env, args, input) {
  const result = spawnSync('git', ['-C', target, ...args], {
    cwd: target,
    env,
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error('git could not be executed');
  return result;
}

function parseIndex(output) {
  const entries = [];
  for (const record of output.toString('utf8').split('\0')) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    if (tab === -1) return { entries, malformed: true };
    const meta = record.slice(0, tab).split(' ');
    if (meta.length !== 3) return { entries, malformed: true };
    entries.push({
      mode: meta[0],
      blob: meta[1],
      stage: meta[2],
      path: record.slice(tab + 1),
    });
  }
  return { entries, malformed: false };
}

function isCredentialBasename(name) {
  const lower = name.toLowerCase();
  if (lower === '.env.example') return false;
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  if (lower === 'auth.json') return true;
  if (lower.endsWith('.pem') || lower.endsWith('.key')) return true;
  return lower.startsWith('id_rsa');
}

function main() {
  const target = parseTarget(process.argv.slice(2));

  let targetStat;
  try {
    targetStat = fs.statSync(target);
  } catch {
    fail('target repository exists', '--target is not readable');
    return;
  }
  if (!targetStat.isDirectory()) {
    fail('target repository exists', '--target is not a directory');
    return;
  }
  pass('target repository exists');

  let env;
  try {
    env = buildGitEnv(target);
  } catch (error) {
    fail('git context stays inside --target', error.message);
    return;
  }
  pass('git context stays inside --target');

  const indexResult = runGit(target, env, ['ls-files', '-z', '--stage']);
  if (indexResult.status !== 0) {
    fail('index is readable', 'git ls-files failed');
    return;
  }

  const { entries, malformed } = parseIndex(indexResult.stdout);
  if (malformed) {
    fail('index records are well formed', 'unparseable index record');
  } else {
    pass('index records are well formed');
  }

  // Non-regular modes (symlinks, gitlinks) and unmerged/non-stage-0 entries.
  const nonRegular = entries
    .filter((entry) => !REGULAR_MODES.has(entry.mode) || entry.stage !== '0')
    .map((entry) => `${entry.path} (mode ${entry.mode}, stage ${entry.stage})`);
  if (nonRegular.length > 0) {
    fail('index entries are regular stage-0 files', summarize(nonRegular));
  } else {
    pass('index entries are regular stage-0 files');
  }

  // Private harness roots, case-folded, at any depth (nested lookalikes too).
  const privateRoots = entries
    .filter((entry) => {
      const segments = entry.path.split('/').map((segment) => segment.toLowerCase());
      return segments.includes('.pi') || segments.includes('agent');
    })
    .map((entry) => entry.path);
  if (privateRoots.length > 0) {
    fail('index has no private harness root', summarize(privateRoots));
  } else {
    pass('index has no private harness root');
  }

  // Credential basenames, case-insensitive; intentional fakes only under the
  // exact root fixtures/security/**.
  const credentials = entries
    .filter((entry) => isCredentialBasename(path.posix.basename(entry.path)))
    .filter((entry) => !entry.path.startsWith('fixtures/security/'))
    .map((entry) => entry.path);
  if (credentials.length > 0) {
    fail('index has no credential basename', summarize(credentials));
  } else {
    pass('index has no credential basename');
  }

  const byPath = new Map();
  for (const entry of entries) {
    if (!byPath.has(entry.path)) byPath.set(entry.path, entry);
  }
  const readBlob = (entry) => {
    if (!entry) return null;
    const result = runGit(target, env, ['cat-file', 'blob', entry.blob]);
    return result.status === 0 ? result.stdout : null;
  };

  // Required manifests: regular stage-0 entries with a readable blob.
  const required = ['package.json', 'pnpm-lock.yaml'];
  const missing = required.filter((name) => {
    const entry = byPath.get(name);
    if (!entry || !REGULAR_MODES.has(entry.mode) || entry.stage !== '0') return true;
    return runGit(target, env, ['cat-file', '-e', entry.blob]).status !== 0;
  });
  if (missing.length > 0) {
    fail('required manifests are regular stage-0 blobs', summarize(missing));
  } else {
    pass('required manifests are regular stage-0 blobs');
  }

  // Exact indexed packageManager pin from the stage-0 package.json blob.
  const packageEntry = byPath.get('package.json');
  const packageBlob = readBlob(packageEntry);
  let packageManager;
  if (packageBlob === null) {
    packageManager = undefined;
  } else {
    try {
      packageManager = JSON.parse(packageBlob.toString('utf8')).packageManager;
    } catch {
      packageManager = undefined;
    }
  }
  if (packageManager !== PACKAGE_MANAGER) {
    fail('indexed packageManager pin', `expected ${PACKAGE_MANAGER}`);
  } else {
    pass('indexed packageManager pin');
  }

  // DIRECTOR.md: pinned worktree bytes and pinned stage-0 blob.
  const directorEntry = byPath.get('DIRECTOR.md');
  try {
    const live = fs.readFileSync(path.join(target, 'DIRECTOR.md'));
    const digest = createHash('sha256').update(live).digest('hex');
    if (digest !== DIRECTOR_SHA256) {
      fail('DIRECTOR.md worktree SHA-256 pin', 'mismatch');
    } else {
      pass('DIRECTOR.md worktree SHA-256 pin');
    }
  } catch {
    fail('DIRECTOR.md worktree SHA-256 pin', 'unreadable');
  }
  if (
    !directorEntry ||
    !REGULAR_MODES.has(directorEntry.mode) ||
    directorEntry.stage !== '0' ||
    directorEntry.blob !== DIRECTOR_BLOB ||
    runGit(target, env, ['cat-file', '-e', DIRECTOR_BLOB]).status !== 0
  ) {
    fail('DIRECTOR.md index blob pin', 'mismatch or missing');
  } else {
    pass('DIRECTOR.md index blob pin');
  }

  // Root .gitignore must equal its own stage-0 blob before its rules are trusted.
  const gitignoreEntry = byPath.get('.gitignore');
  const gitignoreBlob = readBlob(gitignoreEntry);
  let gitignoreMatches = false;
  if (
    gitignoreEntry &&
    REGULAR_MODES.has(gitignoreEntry.mode) &&
    gitignoreEntry.stage === '0' &&
    gitignoreBlob
  ) {
    try {
      gitignoreMatches = fs.readFileSync(path.join(target, '.gitignore')).equals(gitignoreBlob);
    } catch {
      gitignoreMatches = false;
    }
  }
  if (!gitignoreMatches) {
    fail('root .gitignore matches its stage-0 blob', 'mismatch or missing');
  } else {
    pass('root .gitignore matches its stage-0 blob');
  }

  // Anchored root ignores, target-scoped: the reporting source must be the
  // target's own root .gitignore, and nested lookalikes must stay visible.
  const candidates = ['.pi/probe', 'agent/probe', 'apps/.pi/x', 'apps/agent/x'];
  const ignoreResult = runGit(
    target,
    env,
    ['check-ignore', '--no-index', '-v', '-z', '--stdin'],
    Buffer.from(candidates.map((candidate) => `${candidate}\0`).join('')),
  );
  if (ignoreResult.status !== 0 && ignoreResult.status !== 1) {
    fail('root ignore rules are queryable', 'git check-ignore failed');
    return;
  }

  const fields = ignoreResult.stdout.toString('utf8').split('\0');
  const records = new Map();
  for (let index = 0; index + 3 < fields.length; index += 4) {
    if (fields[index + 3] === '') continue;
    records.set(fields[index + 3], {
      source: fields[index],
      pattern: fields[index + 2],
    });
  }

  let rootIgnore;
  try {
    rootIgnore = fs.realpathSync(path.join(target, '.gitignore'));
  } catch {
    rootIgnore = null;
  }

  for (const [candidate, expectedPattern] of [
    ['.pi/probe', '/.pi/'],
    ['agent/probe', '/agent/'],
  ]) {
    const record = records.get(candidate);
    if (!record) {
      fail(`ignore ${candidate} is anchored`, 'not ignored');
      continue;
    }
    let source;
    try {
      source = fs.realpathSync(
        path.isAbsolute(record.source) ? record.source : path.resolve(target, record.source),
      );
    } catch {
      source = null;
    }
    if (rootIgnore === null || source !== rootIgnore) {
      fail(`ignore ${candidate} source is the target root .gitignore`, record.source);
      continue;
    }
    if (record.pattern !== expectedPattern) {
      fail(`ignore ${candidate} pattern is ${expectedPattern}`, record.pattern);
      continue;
    }
    pass(`ignore ${candidate} is anchored by ${expectedPattern}`);
  }

  for (const candidate of ['apps/.pi/x', 'apps/agent/x']) {
    const record = records.get(candidate);
    if (record) {
      fail(`nested lookalike ${candidate} is not ignored`, record.pattern);
    } else {
      pass(`nested lookalike ${candidate} is not ignored`);
    }
  }
}

try {
  main();
} catch (error) {
  fail('check:repo', error instanceof Error ? error.message : 'unexpected failure');
}

if (failures > 0) {
  console.log(`\n${failures} repository check(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll repository checks passed.');
}
