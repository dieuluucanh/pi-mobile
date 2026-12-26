# Pi-Mobile

A Pi-compatible personal LLM client for Android, iOS and the web: local-first data, user-chosen
providers, portable workspaces and sessions, and no silent memory or secret sharing.

Pi-Mobile is built as a TypeScript monorepo with one pure-TS core, an Expo (React Native) mobile
app and a Vite + React web app. Product behaviour lives in `packages/core`; the UI shells render
and call platform adapters.

## Status

The repository is at **F0 (foundation), not yet accepted, plus F1 (workspaces, sessions and
durable local storage) in progress in this worktree**, and it is **provisional**. No milestone is
accepted: the human threat-disposition and license/CI gates (H2/H3), the device gates (H4/H5) and the
first product commit gate (H1) are still pending, and the worktree is uncommitted. Nothing here
claims a deployment, hosted-CI run, device run, Hermes run or Pages publication.

The F0 guards (`check:repo`, `check:fixtures`, `check:guards`) are wired in `package.json` and run
locally; that is a local result, never a hosted-CI result. F1's evidence is recorded row by row in
the F1 packet, worktree-only.

- Product authority: [`DIRECTOR.md`](DIRECTOR.md) (mission, scope, non-goals, criteria C1–C10).
- F0 evidence and open gates: [`docs/acceptance/F0.md`](docs/acceptance/F0.md).
- F1 evidence and open gates: [`docs/acceptance/F1.md`](docs/acceptance/F1.md).

## F1 scope (in progress, not accepted)

F1 adds the first real persistence on top of F0:

- `packages/storage`: neutral persistence ports and typed errors, the database/object-store schema
  and revisions, the vault envelope and state machine, SQLite/IndexedDB repositories, and the
  platform adapters (Expo SQLite, Node `node:sqlite`, IndexedDB, WebCrypto, `@noble/ciphers`
  AES-GCM, SecureStore). The root entry is neutral; `./web`, `./expo` and `./node` are isolated
  platform entries. See [`packages/storage/README.md`](packages/storage/README.md).
- Workspace and session CRUD with the session index inside the encrypted workspace document and Pi
  JSONL payloads in separate encrypted records; the three built-in use cases; the Web and mobile
  vault/workspace/session/chat flows.
- Two Chromium Playwright specs, a deterministic 500-session corpus and its paging measurement.

F1 non-goals: no providers or transport, no user memory writes, no attachments, no import/export,
no sync, no hosted deployment and no persisted search index.

## F0 scope

F0 delivers the foundation that later milestones build on:

- `packages/core`: Zod contracts for workspace, session, provider, model, profile and memory shapes;
  a single Pi-compatible JSONL codec; export scanning and redaction; endpoint classification; and the
  capability table.
- `apps/web` and `apps/mobile`: minimal shells that compile against the core.
- `fixtures/contracts` and `fixtures/pi`: reviewed schema samples and sanitized, provenance-recorded
  Pi reference material.
- `fixtures/security`: intentionally scanner-positive fake payloads, the only place such payloads may
  live.
- `tooling/`: build cleaning, the dist and purity proofs, the process-tree reaping probe, the Expo
  config/export check and capability-matrix generation. The repository and fixture guards
  (`check:repo`, `check:fixtures`, `check:guards`) land later in F0.

## F0 non-goals

- No chat transport, streaming, provider calls, memory engine or sync.
- No storage implementation: SQLite (`expo-sqlite`) and IndexedDB arrive in F1, together with the
  key vault.
- No Pi Desktop extension/TUI parity.
- No `LICENSE` file and no `THIRD_PARTY_NOTICES.md` yet (see [License](#license)).
- No hosted CI execution: `.github/workflows/ci.yml`, once authored, is a local-equivalent skeleton
  and is **not run** by F0.
- No claim about Android/iOS runtime behaviour, PWA installability or Hermes.

## Pinned stack

Versions are exact; nothing floats on `latest`.

| Layer           | Pin                                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Runtime         | Node `>=24.0.0 <25.0.0` (`.nvmrc`: `24.22.2`)                                                                                     |
| Package manager | `packageManager: pnpm@10.34.9`, resolved through Corepack                                                                         |
| Language        | TypeScript `6.0.3` (strict, ESM)                                                                                                  |
| Core runtime    | zod `4.6.7`                                                                                                                       |
| Mobile          | Expo `54.0.38`, React Native `0.81.5`, React `19.1.0`, Expo Router `6.0.24`                                                       |
| Web             | Vite `7.3.8`, React `19.1.0`                                                                                                      |
| Verification    | Vitest `5.1.2`, ESLint `10.16.0`, Prettier `3.10.2`                                                                               |
| Storage         | `@noble/ciphers` `2.5.0`, `expo-sqlite` `16.0.10`, `expo-secure-store` `15.0.8`, `expo-crypto` `15.0.9`, `fake-indexeddb` `6.2.9` |
| Web end-to-end  | `@playwright/test` `1.66.0` (the Chromium binary is installed separately)                                                         |

`pnpm-lock.yaml` is generated by exactly that pnpm and is tracked in the index; it is part of the
first product commit (H1). Installs use `--frozen-lockfile`; a lockfile change is a reviewed
dependency change, never a side effect.

## Workspace and Metro policy

`pnpm-workspace.yaml` owns the policy:

```yaml
packages:
  - packages/*
  - apps/*

nodeLinker: hoisted
engineStrict: true
saveExact: true

onlyBuiltDependencies: []
```

- **Hoisted linker.** Expo SDK 54 and Metro resolve a single flat `node_modules`. Do not switch the
  linker, add resolver paths or add a second lockfile.
- **Default Expo monorepo Metro config.** `apps/mobile` intentionally ships no custom Metro
  resolver. The supported path is the default Expo monorepo configuration, smoke-tested from a clean
  frozen install; preemptive resolver aliases are not accepted.
- **Engine strict + save exact.** An unsupported Node/pnpm range fails the install, and every
  dependency is pinned exactly.
- **Empty lifecycle allowlist.** `onlyBuiltDependencies: []` means no dependency may run an install
  script in F0. A grant requires a reviewed need and recorded evidence; it is not a convenience
  switch.
- **No `.npmrc`.** Creating a project `.npmrc` was refused by the write policy of the F0 session, so
  it does not exist and must not be retried or bypassed. Every equivalent setting lives in
  `pnpm-workspace.yaml`, and the resolved values can be confirmed with `pnpm config get`. Do not add
  user/global package-manager config to compensate.

## Local commands

Run these from the repository root with the pinned toolchain. Each command must **exit on its own**;
a check that prints a pass and then keeps the process alive is a failure.

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
corepack pnpm format:check
corepack pnpm check:docs
corepack pnpm check:repo
corepack pnpm check:fixtures
corepack pnpm check:guards
corepack pnpm check:dist
corepack pnpm check:purity
corepack pnpm check:process-tree
corepack pnpm check:expo
corepack pnpm check:storage-fixtures
corepack pnpm corpus:generate
corepack pnpm corpus:check
corepack pnpm corpus:measure
corepack pnpm --filter @pi-mobile/web test:e2e
corepack pnpm --filter @pi-mobile/mobile exec expo config --type public
```

Notes:

- `check:docs` runs the capability-matrix self-test and then the byte check; the checked-in
  [`docs/capability-matrix.md`](docs/capability-matrix.md) must not be edited by hand.
- `check:fixtures` scans the worktree fixture corpus against the reviewed exception table. The
  real-index `--verify-index` parity run belongs to the staging/H1 procedure, not to a normal local
  loop.
- `check:repo`, `check:fixtures` and `check:guards` are added by the repository-guard work later in
  the same F0 milestone. They are listed above because they are the intended local surface, but they
  have no `package.json` script yet and are not runnable until that work lands.
- `check:expo` runs Expo config and export offline (`EXPO_OFFLINE=1`, `EXPO_NO_TELEMETRY=1`) and
  must exit well inside its export budget.
- `test:e2e` needs the Chromium binary, which is not an npm dependency:
  `corepack pnpm --filter @pi-mobile/web exec playwright install chromium`. That is an explicit
  install from the Playwright CDN, not a lifecycle script; `onlyBuiltDependencies` stays empty.
- `corpus:generate` writes the git-ignored `artifacts/corpus`; `corpus:check` regenerates in a temp
  directory and compares the logical manifest; `corpus:measure` prints the recorded page-query
  measurement. `check:storage-fixtures` proves the checked-in storage fixtures still match their
  canonical manifest.
- Hosted CI is **not run**. Never report a local command as a hosted-CI, device or Pages result.

## Running the apps

The workspace packages (`@pi-mobile/core`, `@pi-mobile/storage`) resolve through their built `dist`
entries, so a dev server needs them built first. These root scripts do that (`core`, then
`storage`):

```bash
# Web (Vite) -> http://localhost:5173
corepack pnpm dev:web

# Mobile (Expo) -> Expo Go, Android or iOS
corepack pnpm dev:mobile
```

Notes:

- Running `vite` or `expo start` directly without `build:packages` fails with
  `Failed to resolve entry for package "@pi-mobile/storage"`; use the root scripts (or run
  `corepack pnpm build:packages` first).
- **Web vault:** the first launch creates a passphrase (12+ code points, never stored). Keep it:
  losing it makes the encrypted data unrecoverable. Data lives in this browser's IndexedDB, and
  closing the tab locks the vault.
- **Mobile vault:** the key is kept in SecureStore, so there is no passphrase. In Expo Go press `a`
  (Android) or `i` (iOS). The mobile app targets native only; `w` (web) is not supported because
  `expo-sqlite`'s web worker needs a WASM asset this Metro configuration does not serve.
- **Provider setup:** add a provider (HTTPS endpoint, or loopback; LAN HTTP only with explicit
  consent), its API key (session-only or saved encrypted) and at least one model before chatting.
- Attachments, import/export, search UI, PWA install and app lock do not exist yet (F4-F6).

## Reproducible evidence

A result is evidence only when someone else can repeat it from the same tree:

1. Start from the frozen install above, on the pinned Node/pnpm, with no extra global config.
2. Run each command as its own process and record its exit code and wall time. Print-then-hang is a
   failure, not a pass.
3. Record what was measured: the tree or worktree it ran against, and separate **worktree-only**,
   **index**, and gate (**H1/H2/H3**) labels. Staged files and child reports are not acceptance.
4. Keep the inputs disposable and public: no real credentials, no user data, no private profile
   content, no network in tests.
5. Append the result to [`docs/acceptance/F0.md`](docs/acceptance/F0.md); that file is the single
   live inventory. Historical row snapshots stay byte-intact.
6. If a required pin, host operation or product decision is unavailable, **stop and report** rather
   than improvising a bypass.

## License

**Pending — not assumed.** The proposed decision is MIT plus a `THIRD_PARTY_NOTICES.md` that records
the retained upstream Pi fixture material and its MIT notice. Neither file exists yet, and no
license is applied by documentation, by a header or by implication. The decision belongs to the H3
human gate; until it is recorded, treat the repository as unlicensed and do not redistribute it.

## Documentation map

| Document                                                                         | Covers                                                                       |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [`AGENTS.md`](AGENTS.md)                                                         | Product authority, repository boundaries and the rules for agent work        |
| [`CONTRIBUTING.md`](CONTRIBUTING.md)                                             | Branch/PR status, pins, frozen installs, fixtures, verification              |
| [`docs/architecture.md`](docs/architecture.md)                                   | Package ownership, schema authority, codec, key model, migrations, transport |
| [`docs/testing.md`](docs/testing.md)                                             | Test layers, Playwright and browser provisioning, CI status                  |
| [`packages/storage/README.md`](packages/storage/README.md)                       | Storage package surface and the platform entry split                         |
| [`docs/pi-compat.md`](docs/pi-compat.md)                                         | Pi release/format mapping, precedence, typed refusals, drift and upgrades    |
| [`threat-model.md`](threat-model.md)                                             | Assets, trust boundaries and the T1–T19 / I1–I14 catalogue                   |
| [`docs/adr/0001-tooling.md`](docs/adr/0001-tooling.md)                           | Node/Corepack/pnpm pinning, hoisted linker, lifecycle allowlist              |
| [`docs/adr/0002-schema-versioning.md`](docs/adr/0002-schema-versioning.md)       | Schema authority, forward migration, newer-data refusal                      |
| [`docs/adr/0003-secret-ref.md`](docs/adr/0003-secret-ref.md)                     | The opaque `sref_` reference and the declared credential slots               |
| [`docs/adr/0004-vault.md`](docs/adr/0004-vault.md)                               | Vault envelope, platform key models, AAD and port ownership (Proposed)       |
| [`docs/capability-matrix.md`](docs/capability-matrix.md)                         | Generated protocol versus model capability table                             |
| [`docs/acceptance/F0.md`](docs/acceptance/F0.md)                                 | F0 evidence, deviations, gates and open items                                |
| [`docs/acceptance/F0-step-1-evidence.md`](docs/acceptance/F0-step-1-evidence.md) | Append-only F0 step-1 history                                                |
| [`fixtures/pi/PROVENANCE.md`](fixtures/pi/PROVENANCE.md)                         | Source release, blob/hash and sanitization of retained Pi samples            |
| [`fixtures/security/README.md`](fixtures/security/README.md)                     | Why scanner-positive fixtures exist and how exceptions are scoped            |
