import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isProcessAlive, runWithDeadline } from './process-tree.mjs';

const PARENT_SCRIPT = `import { spawn } from 'node:child_process';\n\nconst descendant = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {\n  stdio: 'ignore',\n});\n\nprocess.stdout.write(JSON.stringify({ descendant: descendant.pid }) + '\\n');\nsetInterval(() => {}, 1000);\n`;

const deadlineMs = 2_000;

// The fast case's inner deadline is intentionally far larger than the outer
// wall-clock cap: a leaked (still ref'ed) inner timer would keep the fast-case
// child alive, so the outer cap fails its assertion quickly instead of hanging.
const FAST_CASE_FLAG = '--fast-case';
const FAST_INNER_DEADLINE_MS = 600_000;
const FAST_OUTER_CAP_MS = 30_000;

async function runFastCase() {
  const result = await runWithDeadline({
    executable: process.execPath,
    // Exits 0 immediately; only a leaked deadline timer can keep it alive.
    args: ['-e', 'process.exit(0)'],
    env: process.env,
    timeoutMs: FAST_INNER_DEADLINE_MS,
  });

  console.log(
    `fast child: timedOut=${String(result.timedOut)} code=${String(result.code)} durationMs=${result.durationMs}`,
  );
  assert.equal(result.timedOut, false, 'an immediate exit must not hit the deadline');
  assert.equal(result.code, 0, 'an immediate exit must report code 0');

  // After the call returns, runWithDeadline must have cleared its deadline
  // timer; a leftover Timeout would keep this process from exiting on its own.
  const retainedTimeouts = process.getActiveResourcesInfo().filter((name) => name === 'Timeout');
  assert.deepEqual(retainedTimeouts, [], 'no Timeout handle may outlive runWithDeadline');

  console.log('fast-case-ok: immediate exit returned with code 0 and no retained Timeout');
}

// Second layer: run the fast case in a child process with a hard wall-clock cap
// well below the inner deadline, so a regression fails fast instead of hanging.
async function proveFastExit() {
  const outer = await runWithDeadline({
    executable: process.execPath,
    args: [fileURLToPath(import.meta.url), FAST_CASE_FLAG],
    env: process.env,
    timeoutMs: FAST_OUTER_CAP_MS,
  });

  console.log(
    `fast outer: timedOut=${String(outer.timedOut)} code=${String(outer.code)} durationMs=${outer.durationMs}`,
  );
  if ((outer.timedOut || outer.code !== 0) && outer.stderr.trim() !== '') {
    console.error(outer.stderr.trim());
  }
  if (outer.stdout.trim() !== '') {
    console.log(outer.stdout.trim());
  }
  assert.equal(
    outer.timedOut,
    false,
    `fast case exceeded its ${FAST_OUTER_CAP_MS}ms wall-clock cap`,
  );
  assert.equal(outer.code, 0, 'the fast-case child must exit 0');
  assert.match(outer.stdout, /fast-case-ok/, 'the fast-case child must report its own success');
  console.log('fast-exit-verified: no timer outlived runWithDeadline');
}

async function main() {
  const tempDir = await mkdtemp(join(tmpdir(), 'pi-mobile-process-tree-probe-'));
  const parentScript = join(tempDir, 'parent.mjs');
  await writeFile(parentScript, PARENT_SCRIPT, 'utf8');

  let descendantPid = null;
  const result = await runWithDeadline({
    executable: process.execPath,
    args: [parentScript],
    env: process.env,
    timeoutMs: deadlineMs,
    onStdoutLine: (line) => {
      try {
        const parsed = JSON.parse(line);
        if (Number.isInteger(parsed.descendant)) {
          descendantPid = parsed.descendant;
        }
      } catch {
        // Ignore non-JSON diagnostic lines.
      }
    },
  });

  console.log(
    `host probe (${process.platform}): timedOut=${String(result.timedOut)} rootPid=${String(result.pid)} descendantPid=${String(descendantPid)}`,
  );
  console.log(`kill outcome: ${JSON.stringify(result.killResult)}`);

  assert.equal(result.timedOut, true, 'the probe must exercise the finite-deadline timeout path');
  assert.ok(Number.isInteger(result.pid), 'probe must observe the root PID');
  assert.ok(Number.isInteger(descendantPid), 'probe must observe the descendant PID');

  if (!result.teardownConfirmed) {
    console.error(
      `probe FAILED: teardown unconfirmed; retaining ${tempDir} for authorized cleanup`,
    );
    process.exitCode = 1;
    return;
  }
  console.log('teardown-confirmed: root and process group are dead');
  console.log('descendant-observed: descendant PID captured before termination');

  assert.equal(await isProcessAlive(result.pid), false, 'root PID must be dead');
  assert.equal(await isProcessAlive(descendantPid), false, 'descendant PID must be dead');
  console.log('timeout-reap-verified: both PIDs are gone');

  // Cleanup happens only after teardown is confirmed above.
  await rm(tempDir, { recursive: true, force: true });
  console.log('temp-cleanup: disposable probe directory removed after confirmed teardown');

  await proveFastExit();
}

try {
  if (process.argv[2] === FAST_CASE_FLAG) {
    await runFastCase();
  } else {
    await main();
  }
} catch (error) {
  console.error(`probe FAILED: ${error.message}`);
  process.exitCode = 1;
}
