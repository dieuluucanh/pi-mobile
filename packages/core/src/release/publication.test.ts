import { describe, expect, it } from 'vitest';

// Core tests have no Node ambient types. Every builtin below is test-only: the
// publication workflow/runbook/scan are repository files, not product runtime.
// @ts-expect-error - test-only Node builtin
const { readFileSync } = await import('node:fs');
// @ts-expect-error - test-only Node builtin
const { spawnSync } = await import('node:child_process');
// @ts-expect-error - test-only Node global
const execPath: string = process.execPath;

const REPO_ROOT = new URL('../../../../', import.meta.url);

function readText(relativePath: string): string {
  const value: unknown = readFileSync(new URL(relativePath, REPO_ROOT), 'utf8');
  if (typeof value !== 'string') {
    throw new Error(`expected text for ${relativePath}`);
  }
  return value;
}

function uncommentedLines(source: string): string {
  return source
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
}

const workflow = readText('.github/workflows/publish.yml');
const activeWorkflow = uncommentedLines(workflow);
const runbook = readText('docs/publication-runbook.md');
const artifactScript = readText('tooling/check-release-artifact.mjs');
const ciWorkflow = readText('.github/workflows/ci.yml');

describe('protected publication workflow (plan step 29)', () => {
  it('deploys automatically on push to master, is master-guarded and least-privilege with a production environment', () => {
    expect(activeWorkflow).toMatch(
      /^on:\n {2}push:\n {4}branches: \[master\]\n {2}workflow_dispatch:\n/m,
    );
    expect(activeWorkflow).not.toMatch(
      /^\s*(pull_request|pull_request_target|schedule|release|workflow_run)\s*:/m,
    );
    expect(workflow).not.toMatch(/workflow_dispatch:[\s\S]{0,120}?inputs:/);
    expect(activeWorkflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(activeWorkflow).not.toMatch(/pages:\s*write|id-token:\s*write|permissions:\s*write-all/);
    expect(activeWorkflow).toContain('group: publish-production');
    expect(activeWorkflow).toContain('cancel-in-progress: false');
    expect(activeWorkflow).toMatch(/^\s+timeout-minutes:\s+60$/m);
    expect(activeWorkflow).toMatch(/^\s+if:\s+github\.ref == 'refs\/heads\/master'$/m);
    expect(workflow).toContain('refs/heads/master');
    expect(activeWorkflow).toMatch(
      /^\s+environment:\n\s+name: production\n\s+url: https:\/\/pi-mobile\.pages\.dev$/m,
    );
  });

  it('reuses only the reviewed full-SHA action pins and exact Node/pnpm pins', () => {
    const usesLines = activeWorkflow
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- uses:') || line.startsWith('uses:'));
    expect(usesLines).toHaveLength(2);
    const pinnedUses = usesLines
      .map((line) => /(?:uses:\s*)([^@\s]+)@([0-9a-f]{40})\b/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => `${match[1]}@${match[2]}`);
    expect(pinnedUses.sort()).toEqual(
      [
        'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09',
        'actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444',
      ].sort(),
    );
    expect(activeWorkflow).toContain("node-version: '24.22.2'");
    expect(activeWorkflow).toContain('test "$(node --version)" = "v24.22.2"');
    expect(activeWorkflow).toContain('test "$(corepack pnpm --version)" = "10.34.9"');
    expect(activeWorkflow).toContain('corepack pnpm install --frozen-lockfile');
    expect(activeWorkflow).not.toMatch(/continue-on-error:\s*true/);
  });

  it('runs every offline check, e2e, final build and artifact scan serially before deploying', () => {
    const orderedCommands = [
      'corepack pnpm lint',
      'corepack pnpm typecheck',
      'corepack pnpm test',
      'corepack pnpm check:storage-fixtures',
      'corepack pnpm corpus:check',
      'corepack pnpm format:check',
      'corepack pnpm check:docs',
      'corepack pnpm check:repo',
      'corepack pnpm check:fixtures --verify-index',
      'corepack pnpm check:guards',
      'corepack pnpm check:purity',
      'corepack pnpm check:process-tree',
      'corepack pnpm check:expo',
      'corepack pnpm --filter @pi-mobile/web exec playwright install --with-deps chromium',
      'corepack pnpm --filter @pi-mobile/web test:e2e',
      'corepack pnpm build',
      'corepack pnpm check:dist',
      'node tooling/check-release-artifact.mjs --dist apps/web/dist',
    ];
    let previousIndex = -1;
    for (const command of orderedCommands) {
      const index = activeWorkflow.indexOf(command);
      expect(index, command).toBeGreaterThan(previousIndex);
      previousIndex = index;
    }
    expect(activeWorkflow).toContain("EXPO_OFFLINE: '1'");
    expect(activeWorkflow).toContain("EXPO_NO_TELEMETRY: '1'");
    expect(activeWorkflow).not.toMatch(/&\s*$/m);
  });

  it('installs the pinned CLI without secrets before the only secret-bearing Direct Upload step', () => {
    const scanIndex = activeWorkflow.indexOf(
      'node tooling/check-release-artifact.mjs --dist apps/web/dist',
    );
    const installIndex = activeWorkflow.indexOf(
      'Install pinned Direct Upload CLI in isolated prefix',
    );
    const deployIndex = activeWorkflow.indexOf('Deploy to Cloudflare Pages (production)');
    expect(scanIndex).toBeGreaterThan(0);
    expect(installIndex).toBeGreaterThan(scanIndex);
    expect(deployIndex).toBeGreaterThan(installIndex);

    const installStep = activeWorkflow.slice(installIndex, deployIndex);
    expect(installStep).not.toContain('secrets.');
    expect(installStep).not.toContain('CLOUDFLARE');
    expect(installStep).not.toMatch(/environment:/);
    expect(installStep).toContain(
      'npm install --prefix "$RUNNER_TEMP/pi-wrangler" --no-save --no-audit --no-fund wrangler@4.128.0',
    );
    expect(installStep).toContain(
      'test "$("$RUNNER_TEMP/pi-wrangler/node_modules/.bin/wrangler" --version)" = "4.128.0"',
    );
    expect(installStep).toContain(
      'test -z "$(git status --porcelain -- package.json pnpm-lock.yaml)"',
    );

    const beforeDeploy = activeWorkflow.slice(0, deployIndex);
    const deployStep = activeWorkflow.slice(deployIndex);
    expect(beforeDeploy).not.toContain('secrets.');
    expect(deployStep).toContain('CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}');
    expect(deployStep).toContain('CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}');
    expect((deployStep.match(/secrets\./g) ?? []).length).toBe(2);
    expect(deployStep).toMatch(/-z "\$\{CLOUDFLARE_API_TOKEN:-\}"/);
    expect(deployStep).toMatch(/-z "\$\{CLOUDFLARE_ACCOUNT_ID:-\}"/);
    expect(deployStep).not.toMatch(/echo[^\n]*CLOUDFLARE_(API_TOKEN|ACCOUNT_ID)/);
    expect(deployStep).not.toMatch(/set\s+-x/);
    expect(deployStep).not.toContain('\n      - name:');
    expect(deployStep).toContain("WRANGLER_SEND_METRICS: 'false'");
    expect(deployStep).toContain("CI: 'true'");
    expect(deployStep).not.toMatch(/\b(npm|npx)\b/);
    expect(deployStep).not.toContain('npm exec');
    expect(deployStep).not.toContain('npm install');
    expect(deployStep).not.toContain('wrangler@');
    expect(deployStep).not.toMatch(/\binstall\b/);
    expect(deployStep).toContain(
      '"$RUNNER_TEMP/pi-wrangler/node_modules/.bin/wrangler" pages deploy apps/web/dist',
    );
    expect(deployStep).toContain('--project-name pi-mobile');
    expect(deployStep).toContain('--branch master');
    expect(deployStep).toContain('--commit-hash "${GITHUB_SHA}"');
    expect(deployStep).toContain('--commit-message "$(git log -1 --format=%s "${GITHUB_SHA}")"');
    expect(workflow).not.toMatch(/\$\{\{\s*(inputs|github\.event)\./);
    expect(readText('package.json')).not.toContain('wrangler');
    expect(readText('pnpm-lock.yaml')).not.toContain('wrangler@');
  });

  it('keeps the hosted CI workflow read-only and free of deployment credentials', () => {
    expect(ciWorkflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(ciWorkflow).not.toContain('secrets.');
    expect(ciWorkflow).not.toMatch(/pages:\s*write|id-token:\s*write/);
    expect(ciWorkflow).not.toContain('wrangler');
    expect(ciWorkflow).not.toContain('CLOUDFLARE');
  });
});

describe('publication runbook and release artifact scan (plan step 29)', () => {
  it('documents owner setup, manual evidence, rollback, incident response and pending gates', () => {
    const requiredPhrases = [
      'authored and statically/offline verified only',
      'not been run on hosted GitHub Actions',
      'step 31',
      'step 32',
      'Agents never deploy',
      'https://pi-mobile.pages.dev',
      'pi-mobile',
      'dieuluucanh',
      'zero-cost',
      'https://github.com/dieuluucanh/pi-mobile',
      'default branch master',
      'Deployment base',
      'publication rights',
      'same-origin sibling',
      'required reviewer',
      'deployment branches and tags',
      'CLOUDFLARE_ACCOUNT_ID',
      'CLOUDFLARE_API_TOKEN',
      'least-privilege',
      'Direct Upload',
      'secret-free step',
      'isolated runner temp prefix',
      'npm install --prefix "$RUNNER_TEMP/pi-wrangler" --no-save --no-audit --no-fund wrangler@4.128.0',
      'wrangler --version',
      '4.128.0',
      'no npm/npx/tool installation',
      'Run workflow',
      'run URL',
      'commit SHA',
      'release digest',
      'deployment id',
      'headers',
      'Cancel any queued or in-progress',
      'Cloudflare Pages',
      'Cloudflare API',
      'known-compatible',
      'ADR 0002',
      'incompatible schema',
      'forward fix',
      'known-compatible artifact',
      'origin-scoped',
      'export/import',
      'Disable the bad build',
      'Revoke exposed keys',
      'provider',
      'GitHub',
      'never print',
      'private channel',
      'contact addresses',
      'timeline',
      'artifact digest',
      'Post-incident verification',
      'owner-only',
      'docs/usefulness-review.md',
      'docs/pwa-shell.md',
      'H2',
      'H4',
      'H5',
      'H6',
    ];
    const searchableRunbook = runbook.replace(/[*`]/g, '').replace(/\s+/g, ' ');
    for (const phrase of requiredPhrases) {
      expect(searchableRunbook, phrase).toContain(phrase);
    }
    const combined = `${workflow}\n${runbook}`;
    expect(combined).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    expect(combined).not.toMatch(
      /\b(?:sk-[A-Za-z0-9_-]{16,}|sk_live_[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
    );
    expect(combined).not.toContain('-----BEGIN PRIVATE KEY-----');
  });

  it('ships a fail-closed full-content release artifact scan with negative self-tests', () => {
    expect(artifactScript).toContain("from './check-artifact.mjs'");
    expect(artifactScript).toContain('scanText');
    expect(artifactScript).toContain('release.content-scan');
    expect(artifactScript).toContain('release.forbidden-marker');
    expect(artifactScript).toContain('releaseDigest');
    expect(artifactScript).toContain('symbolic-link-refused');
    expect(artifactScript).toContain('DEFAULT_DIST');
    expect(artifactScript).toContain('apps');
    expect(artifactScript).toContain('--self-test');

    const result = spawnSync(execPath, ['tooling/check-release-artifact.mjs', '--self-test'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120_000,
    });
    expect(result.status, `stderr: ${String(result.stderr)}`).toBe(0);
    expect(String(result.stdout)).toContain('self-test ok');
    expect(String(result.stderr)).toBe('');
  });
});
