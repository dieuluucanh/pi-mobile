# Testing

How Pi-Mobile is verified, and what each result actually proves. Every check runs offline, exits on
its own, and is reported with its real exit code: a local pass is never a hosted-CI, device or
Hermes result.

## Layers

| Layer          | Command                                          | Scope                                                                            |
| -------------- | ------------------------------------------------ | -------------------------------------------------------------------------------- |
| Types          | `corepack pnpm typecheck`                        | Every package and both app shells, tests included                                |
| Unit/contract  | `corepack pnpm test`                             | Vitest over `packages/*/src/**/*.test.ts` (Node environment)                     |
| Lint/format    | `corepack pnpm lint`, `format:check`             | ESLint 10 and Prettier 3 over the worktree                                       |
| Guards         | `check:*`, `corpus:check`, `corpus:measure`      | Repository, fixtures, dist, purity, Expo, process tree, storage fixtures, corpus |
| Build          | `corepack pnpm build`                            | Core, storage and web emit, followed by the dist proof                           |
| Web end-to-end | `corepack pnpm --filter @pi-mobile/web test:e2e` | Chromium against the built Web shell                                             |

Unit tests live beside the module they cover and never reach the network: the core test setup
installs the network sentinel, so a stray request fails the test instead of escaping.

Storage is tested at three levels: unit tests per module; one behavioural conformance suite run
against both the SQLite (`node:sqlite`) and IndexedDB (`fake-indexeddb`) stores; and evidence tests
that inspect raw rows for plaintext and prove wrong-passphrase and restart behaviour. The native
Android/iOS run is a human gate (H4/H5), not a Vitest result.

## Web end-to-end (Playwright)

`@playwright/test` is an exact-pinned dev dependency of `apps/web` (`1.66.0`, no range). The config
is `apps/web/playwright.config.ts`:

- **Chromium only.** One project named `chromium`, no device projects.
- **Serial.** `workers: 1` and `fullyParallel: false`, because the specs share one preview server
  and one fixed origin.
- **No visual snapshots.** `updateSnapshots: 'none'` and `screenshot`, `video` and `trace` are all
  off. Specs assert DOM and text behaviour.
- **Fixed strict port.** `webServer` runs `vite preview` on `http://127.0.0.1:4173` with
  `--strictPort` and `reuseExistingServer: false`, so a stale or second server fails loudly instead
  of silently serving on another port.

`corepack pnpm --filter @pi-mobile/web test:e2e` is self-contained on a clean tree. It builds
`@pi-mobile/core`, then `@pi-mobile/storage` (whose declarations come from core's built output), then
the Web app with `vite build`, and only then runs `playwright test`. No prior manual storage build is
needed, and running `playwright test` on its own is not supported because the preview server needs a
fresh `apps/web/dist`.

Specs live in `apps/web/e2e` and the shared fixtures in `apps/web/e2e/fixtures.ts`. Each test gets a
fresh browser context (and therefore a fresh IndexedDB profile); the fake passphrase used to create
and unlock the vault is a documented constant there, never a real credential.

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

## CI

`.github/workflows/ci.yml` is authored but **not run** here. It mirrors the local check list and, for
this milestone, also runs the Chromium install (`playwright install --with-deps chromium`),
`corepack pnpm --filter @pi-mobile/web test:e2e`, and the storage-dependent
`corepack pnpm check:storage-fixtures` and `corepack pnpm corpus:check`.

Hosted CI is **NOT RUN** in this environment: the evidence for these lines is the local run recorded
in [`docs/acceptance/F1.md`](acceptance/F1.md). Never present a local pass as a hosted-CI result.

## Reading a result

- Quote the command, the exit code and what it ran against: **worktree-only**, **index**, or a
  **human gate**.
- A check that prints a pass and then keeps running is a failure.
- A guard failure is fixed at the cause; it is never fixed by widening an allowlist, skipping a case
  or deleting a negative control.
- Pending gates are reported as pending, never as passing.
