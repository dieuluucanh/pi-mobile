# Testing

How Pi-Mobile is verified, and what each result actually proves. Every check runs offline, exits on
its own, and is reported with its real exit code: a local pass is never a hosted-CI, device,
live-provider or Hermes result.

## Layers

| Layer            | Command                                               | Scope and current offline surface                                                                                                 |
| ---------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Types            | `corepack pnpm typecheck`                             | Every package and both app shells, tests included                                                                                 |
| Unit/contract    | `corepack pnpm test`                                  | Vitest over `packages/**/src/**/*.test.ts` (Node environment); **110 test files / 1662 tests** in the final row-8 run             |
| Lint/format      | `corepack pnpm lint`, `corepack pnpm format:check`    | ESLint 10 and Prettier 3 over the worktree                                                                                        |
| Guards           | `check:*`, `corpus:check`                             | Repository, fixtures, guards self-check, dist, purity, Expo, process tree, storage fixtures, corpus                               |
| Build            | `corepack pnpm build`                                 | Core, storage and web emit, PWA/header generation, followed by the dist proof                                                     |
| Web end-to-end   | `corepack pnpm --filter @pi-mobile/web test:e2e`      | Chromium against the built Web shell and a declared loopback fake provider; **19 spec files / 87 tests** in the final row-8 run   |
| Release artifact | `node tooling/check-release-artifact.mjs --self-test` | Fail-closed release-artifact scanner self-test; the directory scan is run after `build` and `check:dist` (owner/workflow surface) |

Unit tests live beside the module they cover and never reach the network: the core test setup
installs the network sentinel, so a stray request fails the test instead of escaping. Storage is
tested at three levels: unit tests per module; one behavioural conformance suite run against both
the SQLite (`node:sqlite`) and IndexedDB (`fake-indexeddb`) stores; and evidence tests that inspect
raw rows for plaintext and prove wrong-passphrase, lock and restart behaviour. Core tests also cover
contracts and Pi codec/schema versions, capability and endpoint rules, transport protocol/SSE/typed
parts, memory and projects, attachments and budgets, preview-first import/export/archives, portability
sanitisation, provider-hosted search consent/citations/redacted audit, scripted usefulness fixtures
and static publication/runbook checks.

Guard and fixture coverage is offline and repository-local:

- `check:storage-fixtures` verifies the 12 checked-in storage fixture entries (product/storage schema
  v1–v5) against their canonical manifest.
- `corpus:check` regenerates the deterministic 10-workspace / 500-session corpus in a temporary
  directory and compares the logical manifest; `corpus:measure` prints the paging measurement.
- `check:fixtures` scans the worktree fixture corpus against the reviewed exception table
  (`fixtures/security/exceptions.json`): 98 files / 659117 bytes with 9 reviewed findings matched.
- `check:repo`, `check:guards`, `check:purity` (25 effective-config negatives), `check:dist` (no test
  support or forbidden imports in emitted output), `check:process-tree` and offline `check:expo`
  (config identity + Android export rehearsal) protect repository, guard and build boundaries.
- `check:docs` runs the capability-matrix generator self-test and byte check, so the checked-in
  [`docs/capability-matrix.md`](capability-matrix.md) is never hand-edited.

The native Android/iOS run is a human gate (H4/H5), not a Vitest result.

## Web end-to-end (Playwright)

`@playwright/test` is an exact-pinned dev dependency of `apps/web` (`1.66.0`, no range). The config
is `apps/web/playwright.config.ts`:

- **Chromium only.** One project named `chromium`, no device projects.
- **Serial.** `workers: 1` and `fullyParallel: false`, because the specs share one preview server
  and one fixed origin.
- **No visual snapshots.** `updateSnapshots: 'none'` and `screenshot`, `video` and `trace` are all
  off. Specs assert DOM, text and request behaviour.
- **Fixed strict port.** `webServer` runs `vite preview` on `http://127.0.0.1:4173` with
  `--strictPort` and `reuseExistingServer: false`, so a stale or second server fails loudly instead
  of silently serving on another port.

`corepack pnpm --filter @pi-mobile/web test:e2e` is self-contained on a clean tree. It builds
`@pi-mobile/core`, then `@pi-mobile/storage` (whose declarations come from core's built output), then
the Web app with `vite build`, and only then runs `playwright test`. No prior manual storage build is
needed, and running `playwright test` on its own is not supported because the preview server needs a
fresh `apps/web/dist`.

The 19 specs in `apps/web/e2e` cover the app origin and zero hidden traffic, first run/returning boot,
shell and appearance, sessions/projects, providers and model selection, thinking, chat streaming,
attachments, memory, incognito, local search, privacy/support bundles, transparent transfer
import/export, web search consent/citations/audit, PWA shell/update/offline behaviour, and the
first-family-journey loopback flow. Shared fixtures live in `apps/web/e2e/fixtures.ts` and the
journey harness in `apps/web/e2e/family-journey-harness.ts`; each test gets a fresh browser context
(and therefore a fresh IndexedDB profile). The fake passphrase/placeholder credentials used to seed
tests are documented constants, never real credentials.

### Browser provisioning

The browser binary is not an npm dependency and is installed once per machine:

```bash
corepack pnpm --filter @pi-mobile/web exec playwright install chromium
```

On a fresh Linux host add `--with-deps` so the OS libraries are installed too (that is what CI does).

- **Source:** the Playwright CDN (`https://cdn.playwright.dev`), not the npm registry. This is an
  explicit, reviewed install step, not a package lifecycle script.
- **No lifecycle grant:** `onlyBuiltDependencies` stays empty and `apps/web` has no `postinstall`
  script. Do not add one to "prime" the browser; run the command above instead.
- **Version:** pinned `@playwright/test` `1.66.0` resolves Chromium `1259` (Chrome for Testing
  `160.0.8195.19`) and chromium-headless-shell `1259`. `playwright --version` prints the package
  version, and `playwright install --dry-run chromium` prints the resolved browser build and URL.

## CI and honest limits

`.github/workflows/ci.yml` (read-only checks) and `.github/workflows/publish.yml` (manual protected
publication) are authored but **NOT RUN** in this worktree. The hosted CI workflow mirrors the local
check list and installs Chromium (`playwright install --with-deps chromium`), runs Web e2e, and runs
`check:storage-fixtures`, `corpus:check` and the index-parity fixture check. The publication workflow
additionally installs the exact CI-only `wrangler@4.128.0` pin into an isolated temp prefix before
the single secret-bearing deploy step; it has not been run and no GitHub Environment, secret,
Cloudflare project or deployment exists from this work.

- **Hosted CI is NOT RUN.** Local evidence is recorded in
  [`docs/acceptance/family-chat.md`](acceptance/family-chat.md) (Entry 42 is the final worktree
  record) and earlier milestone packets. Never present a local pass as a hosted-CI result.
- **H4 physical devices, H5 live-provider and H6 family-device home-server checks are NOT RUN.** They
  are owner-only human gates; no Android/iOS device, SecureStore restart, five-minute idle network
  observation, live provider call or home-server test was performed here.
- **No deployment or publication.** The PWA shell is exercised from the local built preview; actual
  delivered `_headers`, installed PWA mode and origin isolation remain owner checks after deployment
  (`docs/publication-runbook.md`).
- **Hermes runtime** is not observed by any test here; Expo offline export and Node/browser tests do
  not claim device-Hermes behavior.

## Reading a result

- Quote the command, the exit code and what it ran against: **worktree-only**, **index**, or a
  **human gate**.
- A check that prints a pass and then keeps running is a failure.
- A guard failure is fixed at the cause; it is never fixed by widening an allowlist, skipping a case
  or deleting a negative control.
- Pending gates are reported as pending, never as passing.
