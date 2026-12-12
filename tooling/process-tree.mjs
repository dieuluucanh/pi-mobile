import { Buffer } from 'node:buffer';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { clearTimeout, setTimeout as refTimeout } from 'node:timers';
import { performance } from 'node:perf_hooks';

const IS_WINDOWS = process.platform === 'win32';
const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const KILL_GRACE_MS = 5_000;
const DEATH_POLL_MS = 100;
const DEATH_CONFIRM_MS = 15_000;

/**
 * Single cancellation mechanism for deadline races: one ref'ed one-shot timer
 * plus an explicit `clear()`.
 *
 * The handle is deliberately ref'ed (no `.unref()`): while a race is pending it
 * must keep the event loop alive, and the caller clears it in a `finally` the
 * instant the race settles, so no timer can outlive `runWithDeadline`. An
 * unref'd timer would let the loop drain before a pending race resolved, which
 * turns a timeout into a silent early exit instead of a result.
 */
function createRaceTimer(ms, value) {
  let handle;
  const promise = new Promise((resolve) => {
    handle = refTimeout(() => resolve(value), ms);
  });
  return {
    promise,
    clear: () => {
      clearTimeout(handle);
    },
  };
}

/** Races `racePromise` against one timer and always clears the timer on settle. */
async function raceWithTimer(racePromise, timer) {
  try {
    return await Promise.race([racePromise, timer.promise]);
  } finally {
    timer.clear();
  }
}

/**
 * Bounded child-process runner with whole-tree termination.
 *
 * - Windows: `taskkill /PID <pid> /T /F` reaps the PID-scoped tree.
 * - POSIX: the child gets its own process group (`detached: true`) and the
 *   group receives SIGTERM, then SIGKILL, so descendants are reaped too.
 *
 * `teardownConfirmed` is only true after the process has closed AND the root
 * PID (plus the POSIX process group) is observed dead. Callers must not delete
 * temporary output until it is true.
 */
export async function runWithDeadline(options) {
  const {
    executable,
    args = [],
    cwd,
    env,
    timeoutMs,
    maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
    onStdoutLine,
  } = options;

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('runWithDeadline requires a finite positive timeoutMs');
  }

  const started = performance.now();
  const stdout = [];
  const stderr = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let timedOut = false;
  let killResult = null;
  let lineBuffer = '';

  const child = spawn(executable, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !IS_WINDOWS,
    windowsHide: true,
  });

  const append = (chunks, chunk, current, truncated) => {
    const remaining = maxOutputBytes - current;
    if (remaining <= 0) {
      return { bytes: current, truncated: true };
    }
    const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
    chunks.push(slice);
    return { bytes: current + slice.length, truncated: truncated || chunk.length > remaining };
  };

  child.stdout.on('data', (chunk) => {
    const next = append(stdout, chunk, stdoutBytes, stdoutTruncated);
    stdoutBytes = next.bytes;
    stdoutTruncated = next.truncated;
    if (onStdoutLine !== undefined) {
      lineBuffer += chunk.toString('utf8');
      let newline = lineBuffer.indexOf('\n');
      while (newline !== -1) {
        const line = lineBuffer.slice(0, newline).replace(/\r$/, '');
        lineBuffer = lineBuffer.slice(newline + 1);
        onStdoutLine(line);
        newline = lineBuffer.indexOf('\n');
      }
    }
  });
  child.stderr.on('data', (chunk) => {
    const next = append(stderr, chunk, stderrBytes, stderrTruncated);
    stderrBytes = next.bytes;
    stderrTruncated = next.truncated;
  });

  let spawnError = null;
  child.on('error', (error) => {
    spawnError = error;
  });

  const closed = new Promise((resolve) => {
    child.on('close', (code, signal) => {
      resolve({ code, signal });
    });
  });

  let closeOutcome = null;
  const deadline = createRaceTimer(timeoutMs, 'deadline');

  try {
    for (;;) {
      const winner = await raceWithTimer(
        closed.then((outcome) => ({ kind: 'close', outcome })),
        deadline,
      );
      if (winner !== 'deadline' && winner.kind === 'close') {
        closeOutcome = winner.outcome;
        break;
      }
      if (winner === 'deadline') {
        timedOut = true;
        killResult = await terminateProcessTree(child.pid);
        const afterKill = await raceWithTimer(
          closed,
          createRaceTimer(DEATH_CONFIRM_MS, 'still-open'),
        );
        if (afterKill === 'still-open') {
          // Escalate once more; the caller gets teardownConfirmed: false.
          killResult = await terminateProcessTree(child.pid, { force: true });
          const finalWait = await raceWithTimer(
            closed,
            createRaceTimer(DEATH_CONFIRM_MS, 'still-open'),
          );
          if (finalWait !== 'still-open') {
            closeOutcome = finalWait;
          }
          break;
        }
        closeOutcome = afterKill;
        break;
      }
    }
  } finally {
    deadline.clear();
  }

  const rootAlive = child.pid === undefined ? false : await isProcessAlive(child.pid);
  const groupAlive = IS_WINDOWS
    ? false
    : child.pid !== undefined && (await isGroupAlive(child.pid));
  const teardownConfirmed = closeOutcome !== null && !rootAlive && !groupAlive;

  return {
    pid: child.pid,
    code: closeOutcome === null ? null : closeOutcome.code,
    signal: closeOutcome === null ? null : closeOutcome.signal,
    stdout: Buffer.concat(stdout).toString('utf8'),
    stderr: Buffer.concat(stderr).toString('utf8'),
    stdoutTruncated,
    stderrTruncated,
    timedOut,
    killResult,
    teardownConfirmed,
    spawnError,
    durationMs: Math.round(performance.now() - started),
  };
}

/** PID-scoped whole-tree termination. Returns {attempted, ok, detail}. */
export async function terminateProcessTree(pid, { force = false } = {}) {
  if (pid === undefined) {
    return { attempted: false, ok: false, detail: 'missing pid' };
  }
  if (IS_WINDOWS) {
    return new Promise((resolve) => {
      execFile(
        'taskkill',
        ['/PID', String(pid), '/T', '/F'],
        { windowsHide: true },
        (error, stdout, stderr) => {
          const detail = `${stdout ?? ''}${stderr ?? ''}`.trim();
          resolve({
            attempted: true,
            ok: error === null || !isProcessAliveSync(pid),
            detail,
          });
        },
      );
    });
  }

  const groupPid = -pid;
  try {
    process.kill(groupPid, force ? 'SIGKILL' : 'SIGTERM');
  } catch (error) {
    if (error.code !== 'ESRCH') {
      return { attempted: true, ok: false, detail: `SIGTERM failed: ${error.code}` };
    }
  }
  const deadline = Date.now() + KILL_GRACE_MS;
  while (Date.now() < deadline) {
    if (!(await isGroupAlive(pid)) && !(await isProcessAlive(pid))) {
      return { attempted: true, ok: true, detail: 'process group exited' };
    }
    await delay(DEATH_POLL_MS);
  }
  try {
    process.kill(groupPid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') {
      return { attempted: true, ok: false, detail: `SIGKILL failed: ${error.code}` };
    }
  }
  const hardDeadline = Date.now() + KILL_GRACE_MS;
  while (Date.now() < hardDeadline) {
    if (!(await isGroupAlive(pid)) && !(await isProcessAlive(pid))) {
      return { attempted: true, ok: true, detail: 'process group exited after SIGKILL' };
    }
    await delay(DEATH_POLL_MS);
  }
  return { attempted: true, ok: false, detail: 'process group still alive after SIGKILL' };
}

export async function isProcessAlive(pid) {
  if (IS_WINDOWS) {
    return isProcessAliveSync(pid);
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export async function isGroupAlive(pid) {
  if (IS_WINDOWS) {
    return false;
  }
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function isProcessAliveSync(pid) {
  try {
    const output = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], {
      windowsHide: true,
      encoding: 'utf8',
    });
    return output.includes(`"${pid}"`);
  } catch {
    return false;
  }
}
