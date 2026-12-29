import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { runWithDeadline } from './process-tree.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const MOBILE_DIR = join(ROOT, 'apps', 'mobile');
const CORE_ENTRY = join(ROOT, 'packages', 'core', 'dist', 'index.js');
// The shell builds its label as `${FOUNDATION_PACKAGE}::mobile-shell`, so Metro
// never folds it into one literal. Assert the imported core value and the
// shell-side suffix in the same bundle instead of a string that cannot exist.
const CORE_MARKER = '@pi-mobile/core';
const SHELL_SUFFIX = '::mobile-shell';
const FORBIDDEN_RELEASE_MARKERS = [
  'fake-provider',
  'createFakeProvider',
  'FAKE_PROVIDER',
  '127.0.0.1:8787',
  '127.0.0.1:4173',
  'scenario-protocol-check',
  'pi-mobile-e2e-not-a-secret',
  'fake-saved-provider-secret',
  'fake-session-provider-secret',
];
const CONFIG_DEADLINE_MS = 180_000;
const EXPORT_DEADLINE_MS = 900_000;

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

async function resolveExpoCli() {
  const mobilePackage = JSON.parse(await readFile(join(MOBILE_DIR, 'package.json'), 'utf8'));
  const pinnedExpo = mobilePackage.dependencies?.expo;
  assert.equal(typeof pinnedExpo, 'string', 'apps/mobile/package.json must pin expo');

  const requireFromMobile = createRequire(join(MOBILE_DIR, 'package.json'));
  const expoPackagePath = requireFromMobile.resolve('expo/package.json');
  const expoPackage = JSON.parse(await readFile(expoPackagePath, 'utf8'));
  assert.equal(
    expoPackage.version,
    pinnedExpo,
    `resolved expo ${expoPackage.version} does not match pinned ${pinnedExpo}`,
  );

  const binRelative = expoPackage.bin?.expo;
  assert.equal(typeof binRelative, 'string', 'expo package must expose its CLI bin');
  const cliPath = join(dirname(expoPackagePath), binRelative);
  const cliStat = await stat(cliPath);
  assert.ok(cliStat.isFile(), `resolved expo CLI is not a file: ${cliPath}`);
  return { cliPath, version: expoPackage.version };
}

async function assertCleanCoreEntry() {
  const entryStat = await stat(CORE_ENTRY);
  assert.ok(entryStat.isFile(), `clean core entry missing: ${CORE_ENTRY}`);
  const core = await import(pathToFileURL(CORE_ENTRY).href);
  assert.equal(core.FOUNDATION_PACKAGE, '@pi-mobile/core');
}

async function assertExportedBundle(tempDir) {
  const files = await walk(tempDir);
  const relativeFiles = files.map((file) => relative(tempDir, file).split(sep).join('/'));
  const bundles = relativeFiles.filter((file) =>
    /^_expo\/static\/js\/android\/.+\.(hbc|js)$/.test(file),
  );
  assert.ok(
    bundles.length > 0,
    `no Android Router bundle in export output: ${relativeFiles.join(', ')}`,
  );

  const metadataPath = join(tempDir, 'metadata.json');
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
  const androidBundle = metadata.fileMetadata?.android?.bundle;
  assert.equal(typeof androidBundle, 'string', 'export metadata is missing the Android bundle');
  assert.ok(
    bundles.includes(androidBundle),
    `export metadata bundle ${androidBundle} is not one of ${bundles.join(', ')}`,
  );

  const matched = [];
  for (const bundle of bundles) {
    const bytes = await readFile(join(tempDir, bundle));
    for (const marker of FORBIDDEN_RELEASE_MARKERS) {
      assert.ok(
        !bytes.includes(Buffer.from(marker)),
        `Android bundle ${bundle} contains test-only marker "${marker}"`,
      );
    }
    if (bytes.includes(Buffer.from(CORE_MARKER)) && bytes.includes(Buffer.from(SHELL_SUFFIX))) {
      matched.push(bundle);
    }
  }
  assert.ok(
    matched.length > 0,
    `Android bundle(s) ${bundles.join(', ')} do not contain both ${CORE_MARKER} and ` +
      `${SHELL_SUFFIX}; the shell did not bundle the clean built @pi-mobile/core value`,
  );
  return { bundles, metadata, matched };
}

async function main() {
  const failures = [];
  const { cliPath, version } = await resolveExpoCli();
  console.log(`pinned expo ${version} CLI resolved at ${relative(ROOT, cliPath)}`);
  await assertCleanCoreEntry();
  console.log('clean built @pi-mobile/core entry verified');

  const env = {
    ...process.env,
    EXPO_OFFLINE: '1',
    EXPO_NO_TELEMETRY: '1',
  };

  let configExit = 'not-run';
  let exportExit = 'not-run';

  try {
    const configRun = await runWithDeadline({
      executable: process.execPath,
      args: [cliPath, 'config', '--type', 'public', '--json'],
      cwd: MOBILE_DIR,
      env,
      timeoutMs: CONFIG_DEADLINE_MS,
    });
    configExit = `exit=${String(configRun.code)} timedOut=${String(configRun.timedOut)} teardownConfirmed=${String(configRun.teardownConfirmed)}`;
    if (configRun.timedOut || configRun.code !== 0) {
      failures.push(`expo config failed (${configExit})`);
      if (!configRun.teardownConfirmed) {
        failures.push('expo config teardown unconfirmed; failing closed');
      }
      if (configRun.stderr.trim() !== '') {
        console.error(configRun.stderr.trim());
      }
    } else {
      const config = JSON.parse(configRun.stdout);
      assert.equal(config.name, 'Pi-Mobile', 'display name must be Pi-Mobile');
      assert.equal(config.slug, 'pi-mobile', 'slug must be pi-mobile');
      assert.equal(
        config.android?.package,
        'com.dieuluucanh.pimobile',
        'Android package must be com.dieuluucanh.pimobile',
      );
      assert.equal(
        config.ios?.bundleIdentifier,
        'com.dieuluucanh.pimobile',
        'iOS bundle identifier must be com.dieuluucanh.pimobile',
      );
      assert.equal(config.sdkVersion, '54.0.0', 'Expo SDK must resolve to 54.0.0');
      console.log(
        `expo config identity: name=${config.name} slug=${config.slug} android=${config.android.package} ios=${config.ios.bundleIdentifier}`,
      );
    }
  } catch (error) {
    failures.push(`expo config error: ${error.message}`);
  } finally {
    console.log(`expo config ${configExit}`);
  }

  const tempDir = await mkdtemp(join(tmpdir(), 'pi-mobile-expo-export-'));
  let retainTemp = false;
  try {
    const exportRun = await runWithDeadline({
      executable: process.execPath,
      args: [cliPath, 'export', '--platform', 'android', '--output-dir', tempDir],
      cwd: MOBILE_DIR,
      env,
      timeoutMs: EXPORT_DEADLINE_MS,
    });
    exportExit = `exit=${String(exportRun.code)} timedOut=${String(exportRun.timedOut)} teardownConfirmed=${String(exportRun.teardownConfirmed)}`;

    // Teardown must be confirmed before any temporary output is removed.
    if (!exportRun.teardownConfirmed) {
      retainTemp = true;
      failures.push(`expo export teardown unconfirmed; failing closed and retaining ${tempDir}`);
    }
    if (exportRun.timedOut) {
      failures.push(`expo export exceeded its ${EXPORT_DEADLINE_MS}ms deadline`);
    } else if (exportRun.code !== 0) {
      failures.push(`expo export exited ${String(exportRun.code)}`);
    }
    if (exportRun.stderr.trim() !== '' && (exportRun.timedOut || exportRun.code !== 0)) {
      console.error(exportRun.stderr.trim());
    }
    if (!exportRun.timedOut && exportRun.code === 0 && exportRun.teardownConfirmed) {
      try {
        const exported = await assertExportedBundle(tempDir);
        console.log(
          `expo export Android Router bundle: ${exported.matched.join(', ')} ` +
            `(contains ${CORE_MARKER} + ${SHELL_SUFFIX})`,
        );
        console.log(
          `expo export files: ${exported.matched.length} bundle(s), metadata=${exported.metadata.version ?? 'unknown'}`,
        );
      } catch (error) {
        failures.push(`expo export bundle assertion: ${error.message}`);
      }
    }
  } catch (error) {
    failures.push(`expo export error: ${error.message}`);
  } finally {
    console.log(`expo export ${exportExit}`);
    if (retainTemp) {
      console.error(`retained isolated export output for authorized cleanup: ${tempDir}`);
    } else {
      await rm(tempDir, { recursive: true, force: true });
    }
  }

  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`check:expo FAILED: ${failure}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(
    'check:expo passed: config identity + offline Android export from the clean built core',
  );
}

await main();
