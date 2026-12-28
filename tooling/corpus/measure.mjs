#!/usr/bin/env node
/**
 * Corpus page measurement (F1 step 22).
 *
 * Opens the first generated artifact (`artifacts/corpus/corpus.sqlite`),
 * unlocks the corpus vault with the documented public fake passphrase, times
 * `SessionRepository.listSessionsPage`, the pure visible-window computation,
 * and a bounded local search over every synthetic session body, and prints one
 * Markdown record with the session count, the artifact bytes, the elapsed
 * milliseconds, the page size and the reference device/runtime.
 *
 * The tool only reads the artifact. It never writes into
 * `docs/acceptance/F1.md`: the row records the printed block in the packet so
 * repeated measurements cannot duplicate or rewrite acceptance evidence.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const artifactPath = path.join(repoRoot, 'artifacts/corpus/corpus.sqlite');
const manifestPath = path.join(here, 'manifest.json');
const storageDist = path.join(repoRoot, 'packages/storage/dist');
const coreDist = path.join(repoRoot, 'packages/core/dist');

const importDist = (packageDir, entry) => import(pathToFileURL(path.join(packageDir, entry)).href);

const { SESSION_PAGE_SIZE, createVault, createRepositorySearchCorpus } = await importDist(
  storageDist,
  'index.js',
);
const { createNodeSqliteDriver } = await importDist(storageDist, 'node.js');
const { AAD_DOMAIN, encodeAad, createWebCryptoCryptoPort, createWebCryptoKdfPort } =
  await importDist(storageDist, 'web.js');
const { createSqliteStore } = await importDist(storageDist, 'store/sqlite-store.js');
const { computeVisibleWindow, runLocalSearch } = await importDist(coreDist, 'index.js');

/**
 * Public fake passphrase. It is a documented non-secret code constant, the
 * same one the corpus generator uses; it is never written into an artifact.
 */
const CORPUS_PASSPHRASE = 'corpus-passphrase-public-not-secret';

/** Fixed reference window inputs, printed with the measurement. */
const WINDOW_INPUT = {
  viewportHeight: 800,
  rowHeight: 64,
  scrollTop: 0,
  overscan: 4,
};

const PAGE_QUERY_RUNS = 5;
const WINDOW_RUNS = 1000;
const SEARCH_RUNS = 3;
// This single term occurs in synthetic assistant bodies, not in titles or
// workspace names (the workspace name deliberately contains "Corpus").
const SEARCH_QUERY = 'generated';

function elapsedMs(start) {
  return Number(process.hrtime.bigint() - start) / 1e6;
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function formatMs(value, digits = 3) {
  return `${value.toFixed(digits)} ms`;
}

function referenceRuntime(sqliteVersion) {
  return `${os.type()} ${os.release()} ${process.arch} · Node ${process.version} · SQLite ${sqliteVersion}`;
}

function readManifest() {
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

/** Independently verify `updatedAt DESC, id ASC` over the returned page. */
function assertDocumentedOrder(items) {
  for (let index = 1; index < items.length; index += 1) {
    const previous = items[index - 1];
    const current = items[index];
    const ordered =
      previous.updatedAt > current.updatedAt ||
      (previous.updatedAt === current.updatedAt && previous.id < current.id);
    if (!ordered) {
      throw new Error(
        `session order is not updatedAt DESC, id ASC at index ${String(index)}: ${previous.id} before ${current.id}`,
      );
    }
  }
}

if (!fs.existsSync(artifactPath)) {
  throw new Error(
    `missing corpus artifact ${path.relative(repoRoot, artifactPath)}; run \`corepack pnpm corpus:generate\` first`,
  );
}

const manifest = readManifest();
if (manifest.pageSize !== SESSION_PAGE_SIZE) {
  throw new Error(
    `manifest page size ${String(manifest.pageSize)} does not match the exported page size ${String(
      SESSION_PAGE_SIZE,
    )}`,
  );
}

const artifactBytes = fs.statSync(artifactPath).size;
const driver = createNodeSqliteDriver(artifactPath);
await driver.open();

try {
  const vaultRow = await driver.get('SELECT envelope, version FROM vault WHERE vault_id = 1');
  if (vaultRow === undefined) {
    throw new Error('the corpus artifact has no vault envelope');
  }
  const persistence = {
    envelope: vaultRow.envelope,
    version: vaultRow.version,
    async readEnvelope() {
      return this.envelope;
    },
    async writeEnvelope(envelope, version) {
      this.envelope = envelope;
      this.version = version;
    },
    async clear() {
      this.envelope = undefined;
      this.version = undefined;
    },
  };
  const vault = createVault({
    crypto: createWebCryptoCryptoPort({
      randomBytes: (length) => new Uint8Array(randomBytes(length)),
    }),
    kdf: createWebCryptoKdfPort(),
    persistence,
  });
  await vault.unlock({ keySource: 'passphrase', passphrase: CORPUS_PASSPHRASE });

  const store = createSqliteStore({
    driver,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });

  const workspaces = await store.list();
  if (workspaces.length === 0) {
    throw new Error('the corpus artifact has no workspaces');
  }
  // `WorkspaceRepository.list` orders by workspace id, so the choice is stable.
  const workspace = workspaces[0].document;

  const pageDurations = [];
  let page;
  for (let run = 0; run < PAGE_QUERY_RUNS; run += 1) {
    const start = process.hrtime.bigint();
    page = await store.listSessionsPage(workspace.workspace_id, {
      offset: 0,
      limit: SESSION_PAGE_SIZE,
    });
    pageDurations.push(elapsedMs(start));
  }

  const expectedPageLength = Math.min(SESSION_PAGE_SIZE, page.total);
  if (page.items.length !== expectedPageLength) {
    throw new Error(
      `first page returned ${String(page.items.length)} sessions, expected ${String(
        expectedPageLength,
      )}`,
    );
  }
  if (page.total !== manifest.counts.sessionsPerWorkspace) {
    throw new Error(
      `workspace holds ${String(page.total)} sessions, manifest records ${String(
        manifest.counts.sessionsPerWorkspace,
      )}`,
    );
  }
  if (page.hasMore !== page.total > SESSION_PAGE_SIZE) {
    throw new Error('hasMore does not match the corpus page boundary');
  }
  assertDocumentedOrder(page.items);

  const searchDurations = [];
  let searchOutcome;
  for (let run = 0; run < SEARCH_RUNS; run += 1) {
    const corpus = createRepositorySearchCorpus({
      workspaces: store,
      sessions: store,
      workspaceIds: workspaces.map((stored) => stored.document.workspace_id),
    });
    const start = process.hrtime.bigint();
    searchOutcome = await runLocalSearch({
      query: SEARCH_QUERY,
      includeArchived: true,
      corpus,
    });
    searchDurations.push(elapsedMs(start));
  }
  if (
    searchOutcome.status !== 'completed' ||
    searchOutcome.partial ||
    searchOutcome.scannedSessions !== manifest.counts.sessions ||
    searchOutcome.scannedBodies !== manifest.counts.sessions ||
    searchOutcome.matchedTotal !== manifest.counts.sessions ||
    searchOutcome.results.length !== searchOutcome.limit ||
    !searchOutcome.truncated
  ) {
    throw new Error('the 500-session local search did not meet its bounded-scan expectations');
  }

  const windowInput = { total: page.total, ...WINDOW_INPUT };
  const windowStart = process.hrtime.bigint();
  let window;
  for (let run = 0; run < WINDOW_RUNS; run += 1) {
    window = computeVisibleWindow(windowInput);
  }
  const windowDuration = elapsedMs(windowStart) / WINDOW_RUNS;

  const versionRow = await driver.get('SELECT sqlite_version() AS version');
  const sqliteVersion = String(versionRow.version);

  console.log('ok    corpus page measurement');
  console.log('');
  console.log('| Metric | Value |');
  console.log('| --- | --- |');
  console.log(
    `| Artifact | \`${path.relative(repoRoot, artifactPath).replaceAll('\\', '/')}\` (${String(
      artifactBytes,
    )} bytes) |`,
  );
  console.log(`| Workspace | \`${workspace.workspace_id}\` |`);
  console.log(
    `| Corpus sessions | ${String(manifest.counts.sessions)} in ${String(
      manifest.counts.workspaces,
    )} workspaces |`,
  );
  console.log(`| Sessions in measured workspace | ${String(page.total)} |`);
  console.log(`| Page size | ${String(SESSION_PAGE_SIZE)} |`);
  console.log(
    `| First page | ${String(page.items.length)} items, hasMore=${String(page.hasMore)} |`,
  );
  console.log(
    `| Page query elapsed | ${formatMs(median(pageDurations))} (median of ${String(
      PAGE_QUERY_RUNS,
    )}; min ${formatMs(Math.min(...pageDurations))}) |`,
  );
  console.log(
    `| Local search elapsed | ${formatMs(median(searchDurations))} (median of ${String(
      SEARCH_RUNS,
    )}; min ${formatMs(Math.min(...searchDurations))}) |`,
  );
  console.log(
    `| Local search scan | ${String(searchOutcome.scannedSessions)} metadata rows, ${String(
      searchOutcome.scannedBodies,
    )} decrypted bodies, ${String(searchOutcome.matchedTotal)} matches, ${String(
      searchOutcome.results.length,
    )} returned; partial=${String(searchOutcome.partial)}, truncated=${String(
      searchOutcome.truncated,
    )} |`,
  );
  console.log(
    `| Visible window elapsed | ${formatMs(windowDuration, 4)} per call (${String(
      WINDOW_RUNS,
    )} runs) |`,
  );
  console.log(
    `| Visible window | first ${String(window.first)}, last ${String(
      window.last,
    )}, visible ${String(window.visibleFirst)}..${String(
      window.visibleLast,
    )}, overscan ${String(window.overscan)} (viewport ${String(
      WINDOW_INPUT.viewportHeight,
    )}, row ${String(WINDOW_INPUT.rowHeight)}, scroll ${String(WINDOW_INPUT.scrollTop)}) |`,
  );
  console.log(`| Reference device/runtime | ${referenceRuntime(sqliteVersion)} |`);
} finally {
  await driver.close();
}
