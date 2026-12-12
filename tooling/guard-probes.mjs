#!/usr/bin/env node
/**
 * Guard probes.
 *
 * Proves `check-repo.mjs` and `check-fixtures.mjs --verify-index` on
 * disposable Git repositories only. Every case creates its own `mkdtemp`
 * directory under the OS temp root (outside this checkout), copies just the
 * public pinned bytes it needs, and gives the guard child an environment with
 * every inherited `GIT_*` variable removed and its own
 * `GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE` inside that temp root.
 *
 * The product index, its history and the inherited candidate are never read
 * or written by a probe: all Git commands run with the disposable repository's
 * own environment and an explicit `-C` target.
 */

import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const CHECKOUT = path.resolve(import.meta.dirname, '..');
const REPO_GUARD = path.join(CHECKOUT, 'tooling', 'check-repo.mjs');
const FIXTURES_GUARD = path.join(CHECKOUT, 'tooling', 'check-fixtures.mjs');
const SCANNER_DIST = path.join(CHECKOUT, 'packages', 'core', 'dist');
const ZOD_MODULE = path.join(CHECKOUT, 'node_modules', 'zod');

let failures = 0;

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

function copyFile(relative, destinationRoot) {
  const destination = path.join(destinationRoot, relative);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(path.join(CHECKOUT, relative), destination);
}

function copyTree(relative, destinationRoot) {
  const destination = path.join(destinationRoot, relative);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(path.join(CHECKOUT, relative), destination, { recursive: true });
}

/**
 * The guard child environment: all inherited GIT_* variables are removed and
 * only the disposable repository's own location variables are set.
 */
function childGitEnv(target) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_')) env[key] = value;
  }
  env.GIT_DIR = path.join(target, '.git');
  env.GIT_WORK_TREE = target;
  env.GIT_INDEX_FILE = path.join(target, '.git', 'index');
  return env;
}

function runProcess(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.error) throw new Error(`${command} could not be executed: ${result.error.message}`);
  return result;
}

function setupRepository(target, needsScanner) {
  const init = runProcess('git', ['-C', target, 'init', '-q'], { cwd: target });
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);

  const env = childGitEnv(target);
  const git = (args, input) => {
    // -c keeps the probe independent of an ambient autocrlf setting.
    const result = runProcess(
      'git',
      ['-C', target, '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...args],
      { cwd: target, env, input },
    );
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
    }
    return result.stdout;
  };

  copyFile('DIRECTOR.md', target);
  copyFile('pnpm-lock.yaml', target);
  copyFile('.gitignore', target);
  copyTree('fixtures/security', target);
  copyFile('fixtures/contracts/config/valid/global.json', target);
  fs.writeFileSync(
    path.join(target, 'package.json'),
    `${JSON.stringify(
      {
        name: 'disposable-guard-probe',
        private: true,
        type: 'module',
        packageManager: 'pnpm@10.34.9',
      },
      null,
      2,
    )}\n`,
  );

  if (needsScanner) {
    fs.cpSync(SCANNER_DIST, path.join(target, 'packages', 'core', 'dist'), { recursive: true });
    fs.cpSync(ZOD_MODULE, path.join(target, 'node_modules', 'zod'), { recursive: true });
  }

  git(['add', '-A']);

  const hashObject = (content) => git(['hash-object', '-w', '--stdin'], content).trim();
  const write = (relative, content) => {
    const absolute = path.join(target, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  };
  const remove = (relative) => fs.rmSync(path.join(target, relative), { force: true });

  return { target, env, git, hashObject, write, remove };
}

function guardRun(context, guard, extraArgs) {
  const script = guard === 'repo' ? REPO_GUARD : FIXTURES_GUARD;
  const result = runProcess(process.execPath, [script, '--target', context.target, ...extraArgs], {
    cwd: context.target,
    env: context.env,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function cleanup(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    // Reported below as a retained path.
  }
  if (fs.existsSync(target)) {
    failures += 1;
    console.log(`FAIL  cleanup could not be confirmed; retained ${target}`);
  }
}

const CASES = [
  {
    name: 'clean positive control',
    targetClass: 'repo-index + fixtures-index',
    needsScanner: true,
    run(context, expect) {
      expect('positive repo guard', guardRun(context, 'repo', []), { pass: true });
      expect('positive fixture guard', guardRun(context, 'fixtures', ['--verify-index']), {
        pass: true,
      });
    },
  },
  {
    name: 'new fake finding in fixtures/security',
    targetClass: 'fixtures-index',
    needsScanner: true,
    run(context, expect) {
      const source = fs.readFileSync(
        path.join(CHECKOUT, 'fixtures/security/credential-header.txt'),
      );
      context.write('fixtures/security/new-finding.txt', source);
      context.git(['add', '--', 'fixtures/security/new-finding.txt']);
      expect('new finding', guardRun(context, 'fixtures', ['--verify-index']), {
        includes: ['new finding fixtures/security/new-finding.txt scan.credential-header'],
      });
    },
  },
  {
    name: 'changed fake finding (hash mismatch)',
    targetClass: 'fixtures-index',
    needsScanner: true,
    run(context, expect) {
      const relative = 'fixtures/security/credential-header.txt';
      const original = fs.readFileSync(path.join(context.target, relative), 'utf8');
      context.write(relative, original.replace('1234567890', '0987654321'));
      context.git(['add', '--', relative]);
      expect('changed hash', guardRun(context, 'fixtures', ['--verify-index']), {
        includes: [`changed hash ${relative} scan.credential-header`],
      });
    },
  },
  {
    name: 'missing expected finding',
    targetClass: 'fixtures-index',
    needsScanner: true,
    run(context, expect) {
      const relative = 'fixtures/security/jwt.txt';
      context.git(['rm', '--cached', '-q', '--', relative]);
      context.remove(relative);
      expect('missing finding', guardRun(context, 'fixtures', ['--verify-index']), {
        includes: [`missing expected finding ${relative} scan.jwt`],
      });
    },
  },
  {
    name: 'indexed-only bad path',
    targetClass: 'repo-index',
    needsScanner: false,
    run(context, expect) {
      const blob = context.hashObject('{"token":"fake"}\n');
      context.git(['update-index', '--add', '--cacheinfo', `100644,${blob},secrets/auth.json`]);
      expect('indexed-only credential', guardRun(context, 'repo', []), {
        includes: ['index has no credential basename', 'secrets/auth.json'],
      });
    },
  },
  {
    name: 'nested .pi/agent lookalike root',
    targetClass: 'repo-index',
    needsScanner: false,
    run(context, expect) {
      const blob = context.hashObject('lookalike\n');
      for (const relative of ['apps/.pi/x', 'apps/agent/x']) {
        context.git(['update-index', '--add', '--cacheinfo', `100644,${blob},${relative}`]);
      }
      expect('nested lookalike blocked', guardRun(context, 'repo', []), {
        includes: [
          'index has no private harness root',
          'apps/.pi/x',
          'apps/agent/x',
          'ok    nested lookalike apps/.pi/x is not ignored',
          'ok    nested lookalike apps/agent/x is not ignored',
        ],
      });
    },
  },
  {
    name: 'wrong staged DIRECTOR.md/packageManager pin with healthy live manifest',
    targetClass: 'repo-index',
    needsScanner: false,
    run(context, expect) {
      const pinnedDirector = fs.readFileSync(path.join(context.target, 'DIRECTOR.md'));
      const wrongDirector = Buffer.concat([pinnedDirector, Buffer.from('\n')]);
      const directorBlob = context.hashObject(wrongDirector);
      context.git(['update-index', '--cacheinfo', `100644,${directorBlob},DIRECTOR.md`]);

      const manifest = JSON.parse(
        fs.readFileSync(path.join(context.target, 'package.json'), 'utf8'),
      );
      manifest.packageManager = 'pnpm@0.0.0';
      const manifestBlob = context.hashObject(`${JSON.stringify(manifest, null, 2)}\n`);
      context.git(['update-index', '--cacheinfo', `100644,${manifestBlob},package.json`]);

      expect('staged pin mismatch', guardRun(context, 'repo', []), {
        includes: [
          'indexed packageManager pin',
          'DIRECTOR.md index blob pin',
          'ok    DIRECTOR.md worktree SHA-256 pin',
        ],
      });
    },
  },
  {
    name: 'missing lock entry',
    targetClass: 'repo-index',
    needsScanner: false,
    run(context, expect) {
      context.git(['rm', '--cached', '-q', '--', 'pnpm-lock.yaml']);
      expect('missing lock', guardRun(context, 'repo', []), {
        includes: ['required manifests are regular stage-0 blobs', 'pnpm-lock.yaml'],
      });
    },
  },
  {
    name: 'unmerged index entry (stages 1/2/3)',
    targetClass: 'repo-index',
    needsScanner: false,
    run(context, expect) {
      const stages = ['one\n', 'two\n', 'three\n'].map((content) => context.hashObject(content));
      const input = stages
        .map((blob, index) => `100644 ${blob} ${index + 1}\tconflicted.txt\n`)
        .join('');
      context.git(['update-index', '--index-info'], input);
      expect('unmerged entry', guardRun(context, 'repo', []), {
        includes: [
          'index entries are regular stage-0 files',
          'conflicted.txt (mode 100644, stage 1)',
          'conflicted.txt (mode 100644, stage 2)',
          'conflicted.txt (mode 100644, stage 3)',
        ],
      });
    },
  },
  {
    name: 'index/worktree fixture divergence',
    targetClass: 'fixtures-index',
    needsScanner: true,
    run(context, expect) {
      const relative = 'fixtures/contracts/config/valid/global.json';
      fs.appendFileSync(path.join(context.target, relative), '\n');
      expect('divergent fixture', guardRun(context, 'fixtures', ['--verify-index']), {
        includes: [`fixture.index-worktree-mismatch: ${relative}`],
      });
    },
  },
  {
    name: '.env blocked while .env.example is allowed in the same directory',
    targetClass: 'repo-index',
    needsScanner: false,
    run(context, expect) {
      const envBlob = context.hashObject('FAKE_SECRET=not-a-real-value\n');
      const exampleBlob = context.hashObject('FAKE_SECRET=\n');
      context.git(['update-index', '--add', '--cacheinfo', `100644,${envBlob},config/.env`]);
      context.git([
        'update-index',
        '--add',
        '--cacheinfo',
        `100644,${exampleBlob},config/.env.example`,
      ]);
      expect('dotenv blocked', guardRun(context, 'repo', []), {
        includes: ['index has no credential basename', 'config/.env'],
        excludes: ['config/.env.example'],
      });
      context.git(['update-index', '--force-remove', 'config/.env']);
      expect('dotenv example allowed', guardRun(context, 'repo', []), { pass: true });
    },
  },
  {
    name: 'non-regular (symlink) index entry',
    targetClass: 'repo-index',
    needsScanner: false,
    run(context, expect) {
      const blob = context.hashObject('target\n');
      context.git(['update-index', '--add', '--cacheinfo', `120000,${blob},link-to-nowhere`]);
      expect('symlink entry', guardRun(context, 'repo', []), {
        includes: [
          'index entries are regular stage-0 files',
          'link-to-nowhere (mode 120000, stage 0)',
        ],
      });
    },
  },
];

for (const testCase of CASES) {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-guard-probe-'));
  try {
    if (isInside(CHECKOUT, target)) {
      throw new Error('disposable repository is inside the product checkout');
    }
    const context = setupRepository(target, testCase.needsScanner);
    const expect = (label, result, options) => {
      const { pass = false, includes = [], excludes = [] } = options;
      const problems = [];
      if (pass ? result.status !== 0 : result.status === 0) {
        problems.push(`expected exit ${pass ? '0' : 'non-zero'}, observed ${result.status}`);
      }
      for (const token of includes) {
        if (!result.output.includes(token)) problems.push(`missing token: ${token}`);
      }
      for (const token of excludes) {
        if (result.output.includes(token)) problems.push(`unexpected token: ${token}`);
      }
      if (problems.length > 0) {
        throw new Error(`${label}: ${problems.join('; ')}\n--- guard output ---\n${result.output}`);
      }
      console.log(
        `ok    probe ${label}: exit=${result.status} rule=${includes[0] ?? 'clean'} target=${testCase.targetClass}`,
      );
    };
    testCase.run(context, expect);
    console.log(`ok    case ${testCase.name}`);
  } catch (error) {
    failures += 1;
    console.log(
      `FAIL  case ${testCase.name}: ${error instanceof Error ? error.message : 'failed'}`,
    );
  } finally {
    cleanup(target);
  }
}

if (failures > 0) {
  console.log(`\n${failures} guard probe(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll guard probes passed.');
}
