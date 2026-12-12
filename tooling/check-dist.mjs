/**
 * Production-emit proof.
 *
 * Test support must never ship: a clean build has no sentinel module, no
 * declaration, no source map and no reference to it. Run after `pnpm build`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(repoRoot, 'packages', 'core', 'dist');
const FORBIDDEN_PATH = 'test-support';
const FORBIDDEN_TEXT = ['network-sentinel', 'installNetworkSentinel', 'test-support'];

if (!fs.existsSync(distDir)) {
  console.error(`dist is missing at ${distDir}; run pnpm build first.`);
  process.exit(1);
}

/** @returns {string[]} every file path relative to dist */
function walk(directory) {
  const out = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) out.push(...walk(absolute));
    else if (entry.isFile()) out.push(absolute);
  }
  return out;
}

const files = walk(distDir);
const problems = [];

for (const absolute of files) {
  const relative = path.relative(distDir, absolute).split(path.sep).join('/');
  if (relative.includes(FORBIDDEN_PATH)) {
    problems.push(`${relative}: test-support path emitted`);
    continue;
  }
  const text = fs.readFileSync(absolute, 'utf8');
  for (const needle of FORBIDDEN_TEXT) {
    if (text.includes(needle)) {
      problems.push(`${relative}: references "${needle}"`);
      break;
    }
  }
}

if (!files.some((absolute) => path.basename(absolute) === 'index.d.ts')) {
  problems.push('dist has no index.d.ts; the build did not emit declarations');
}

if (problems.length > 0) {
  console.error('Production-emit proof failed:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exitCode = 1;
} else {
  console.log(`ok    ${files.length} emitted files; no test support and no reference to it.`);
}
