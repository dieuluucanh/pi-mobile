/**
 * Production-emit proof.
 *
 * Test support must never ship from any workspace package: a clean build has
 * no sentinel module, no declaration, no source map and no reference to it.
 * The network-sentinel text checks are core-only; every package is checked for
 * an emitted test-support path and for its declarations. Run after `pnpm build`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORBIDDEN_PATH = 'test-support';
const PACKAGES = [
  {
    name: 'core',
    distDir: path.join(repoRoot, 'packages', 'core', 'dist'),
    // Core owns the network sentinel, so only core is checked for these names.
    forbiddenText: ['network-sentinel', 'installNetworkSentinel', 'test-support'],
  },
  {
    name: 'storage',
    distDir: path.join(repoRoot, 'packages', 'storage', 'dist'),
    forbiddenText: [],
  },
];

/** @returns {string[]} every file path under directory */
function walk(directory) {
  const out = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...walk(absolute));
    else if (entry.isFile()) out.push(absolute);
  }
  return out;
}

const problems = [];
let emittedFiles = 0;

for (const pkg of PACKAGES) {
  if (!fs.existsSync(pkg.distDir)) {
    problems.push(`${pkg.name}: dist is missing at ${pkg.distDir}; run pnpm build first`);
    continue;
  }

  const files = walk(pkg.distDir);
  emittedFiles += files.length;

  for (const absolute of files) {
    const relative = path.relative(pkg.distDir, absolute).split(path.sep).join('/');
    if (relative.includes(FORBIDDEN_PATH)) {
      problems.push(`${pkg.name}: ${relative}: test-support path emitted`);
      continue;
    }
    if (pkg.forbiddenText.length === 0) continue;
    const text = fs.readFileSync(absolute, 'utf8');
    for (const needle of pkg.forbiddenText) {
      if (text.includes(needle)) {
        problems.push(`${pkg.name}: ${relative}: references "${needle}"`);
        break;
      }
    }
  }

  if (!files.some((absolute) => path.basename(absolute) === 'index.d.ts')) {
    problems.push(`${pkg.name}: dist has no index.d.ts; the build did not emit declarations`);
  }
}

if (problems.length > 0) {
  console.error('Production-emit proof failed:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exitCode = 1;
} else {
  console.log(
    `ok    ${emittedFiles} emitted files across ${PACKAGES.length} packages; no test support and no core sentinel reference.`,
  );
}
