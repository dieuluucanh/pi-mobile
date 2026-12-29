# Pi-Mobile

A Pi-compatible personal LLM client for Android, iOS and the web: local-first data, user-chosen
providers, portable workspaces and sessions, and no silent memory or secret sharing.

Pi-Mobile is built as a TypeScript monorepo with one pure-TS core, an Expo (React Native) mobile
app and a Vite + React web app. Product behaviour lives in `packages/core`; the UI shells render
and call platform adapters.

## Status

The repository is a **provisional family-chat worktree candidate** built on F0 (foundation) and the
later plan rows. The family-chat plan packages 0–8 are implemented in the worktree and evidenced by
local offline/loopback checks (Vitest, guards, fixture/corpus checks, Expo offline export and
Chromium Playwright against a loopback fake provider), but **no milestone or acceptance gate is
accepted**. The worktree is uncommitted at HEAD `adfce8b`; the owner has not staged or committed,
and nothing has been pushed or published.

Owner gates remain **pending**: H1 hygiene/staging, H2 fresh security review, H3 license/notices,
remote/hosted-CI/publication rights, H4 physical Android/iOS device checks, H5 live-provider platform
verification and H6 family-device home-server verification. C1–C10 are not accepted: C1–C7 and C9
have offline/loopback and Chromium evidence only, C8 has the owner literal-display disposition
(Entry 20) but live allowed-origin proof is pending, and C10 remains open for encrypted two-device
sync and labeled preprocessing (only the search/citations/audit subset is implemented).

Nothing here claims hosted CI, a device run, Hermes runtime, live-provider behavior, a deployment, a
published Pages origin or a family-ready/verified-support release. Local guard results
(`check:repo`, `check:fixtures`, `check:guards`, etc.) are local results, never hosted-CI results.
See the redacted owner packet [`docs/review-packet-h1-h3.md`](docs/review-packet-h1-h3.md),
[`docs/owner-handoff.md`](docs/owner-handoff.md) and the final evidence in
[`docs/acceptance/family-chat.md`](docs/acceptance/family-chat.md) Entry 42.

- Product authority: [`DIRECTOR.md`](DIRECTOR.md) (mission, scope, non-goals, criteria C1–C10).
- F0 evidence and open gates: [`docs/acceptance/F0.md`](docs/acceptance/F0.md).
- F1 evidence and open gates: [`docs/acceptance/F1.md`](docs/acceptance/F1.md).
- Family-chat evidence and owner dispositions: [`docs/acceptance/family-chat.md`](docs/acceptance/family-chat.md).

## Current scope (implemented, offline/loopback evidence only)

The worktree implements the family-chat surface across the pure core, storage and both shells:

- **Foundation (F0):** one Zod schema authority, the Pi-compatible JSONL codec, export scanning and
  redaction, endpoint classification, capability table and reviewed fixture corpus.
- **Storage and privacy (F1/F3/F6):** encrypted SQLite (Expo) and IndexedDB (web) stores with
  AES-256-GCM record AAD, product schema v2 with projects and forward migration, storage database
  revision 5, SecureStore/native and automatic history-key/passphrase-vault web key models, memory
  with explicit consent and incognito zero writes, manual lock, and redacted support bundles.
- **Chat and providers (F2):** first-run workspace/project bootstrap, responsive chat shell,
  provider setup with equal paid/custom paths and reviewed presets, model discovery/probing,
  capability-driven pickers and provider-native thinking, three wire protocols with shared bounded
  SSE parsing, and session-only or encrypted credentials bound to the canonical destination.
- **Files, portability and research (F5/M4 subset):** encrypted attachment lifecycle and typed
  parts gated by model/protocol capability, preview-first import/export with `workspace.zip` and
  Pi artifacts, native save-to-chosen-folder for archives, and the approved OpenAI Responses
  provider-hosted `Search web` path with explicit per-turn consent, typed persisted citations,
  `citations.md` export and a minimal redacted encrypted search audit. Search stays disabled by
  default and is unverified live (H5); other search providers are not approved.
- **Web release shell (plan step 29):** PWA manifest, original SVG icons, versioned static
  service worker, response headers, a local release artifact scan, and a protected manual
  publication workflow and runbook that have **not** been run.

Out of scope / not implemented in this plan: encrypted two-device sync (`sync-bundle.enc`), labeled
preprocessing execution, language-teacher and personal-assistant side-effect skills, Pi Desktop
extension/TUI parity, biometric/PIN key custody (owner decision), and hosted deployment.

## Pinned stack

Versions are exact; nothing floats on `latest`.

| Layer           | Pin                                                                                                                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime         | Node `>=24.0.0 <25.0.0` (`.nvmrc`: `24.22.2`)                                                                                                       |
| Package manager | `packageManager: pnpm@10.34.9`, resolved through Corepack                                                                                           |
| Language        | TypeScript `6.0.3` (strict, ESM)                                                                                                                    |
| Core runtime    | zod `4.6.7`                                                                                                                                         |
| Mobile          | Expo `54.0.38`, React Native `0.81.5`, React `19.1.0`, Expo Router `6.0.24`                                                                         |
| Web             | Vite `7.3.8`, React `19.1.0`                                                                                                                        |
| Verification    | Vitest `5.1.2`, ESLint `10.16.0`, Prettier `3.10.2`                                                                                                 |
| Storage         | `@noble/ciphers` `2.5.0`, `expo-sqlite` `16.0.10`, `expo-secure-store` `15.0.8`, `expo-crypto` `15.0.9`, `fflate` `0.8.4`, `fake-indexeddb` `6.2.9` |
| Mobile modules  | `expo-document-picker` `14.0.8`, `expo-file-system` `19.0.24`                                                                                       |
| Web end-to-end  | `@playwright/test` `1.66.0` (the Chromium binary is installed separately)                                                                           |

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
- `check:repo`, `check:fixtures` and `check:guards` are wired in `package.json` and run locally;
  they remain local results, not hosted-CI evidence.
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
- **Web vault and first run:** a fresh browser profile provisions encrypted local history
  automatically with an origin-scoped history key and opens the `Personal` workspace / `My chats`
  project draft without a passphrase wizard (ADR 0006). Saved durable provider keys and optional
  protected history use the separate passphrase vault (12+ code points, never stored; losing it
  makes that vault unrecoverable). Existing passphrase vaults are detected and kept protected, never
  auto-converted. Data lives in this browser's IndexedDB; closing the tab locks the key, and temporary
  chat is offered when storage is unavailable or a protected vault is left locked.
- **Mobile vault:** the key is kept in SecureStore, so the initial vault requires no passphrase;
  existing manual lock/auto-lock applies. In Expo Go press `a` (Android) or `i` (iOS). The mobile
  app targets native only; `w` (web) is not supported because `expo-sqlite`'s web worker needs a WASM
  asset this Metro configuration does not serve.
- **Provider setup:** choose a paid preset (OpenAI or Anthropic direct route) or Custom
  OpenAI-compatible, confirm the destination, enter the user's own key (session-only by default, or
  saved encrypted) and select/enter a model. HTTPS or loopback; LAN HTTP only with explicit consent.
  Paid route labels state approval under the convenience-grade user-owned-key model while live
  platform verification (H5) remains pending; no route is advertised as verified support.
- Attachments, preview-first import/export (including native save-to-chosen-folder for
  `workspace.zip` and `support-bundle.zip`), audited `Search web` with citations, the PWA shell, and
  manual lock are implemented with offline/loopback evidence. Physical-device use (H4), live-provider
  behavior (H5/H6), hosted CI and release evidence remain owner gates; no PWA installability,
  device-verified or family-ready claim is made.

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

The repository carries the **MIT License** (`LICENSE`, `Copyright (c) 2026 dieuluucanh`) and
`"license": "MIT"` metadata in its package manifests, recorded by the owner delegation in
family-chat Entry 35. [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) is a redacted draft
inventory of shipped dependencies, observed SPDX identifiers, the retained MIT-licensed upstream Pi
fixture material and the original PWA SVG asset rights. Legal/owner **H3 review is still pending**;
the notices file is informational and makes no legal-completeness claim. Do not distribute or
publish before the owner records H1–H3 disposition (plan step 31).

## Documentation map

| Document                                                                               | Covers                                                                                      |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [`AGENTS.md`](AGENTS.md)                                                               | Product authority, repository boundaries and the rules for agent work                       |
| [`CONTRIBUTING.md`](CONTRIBUTING.md)                                                   | Branch/PR status, pins, frozen installs, fixtures, verification                             |
| [`docs/architecture.md`](docs/architecture.md)                                         | Package ownership, schema authority, codec, key model, migrations, transport                |
| [`docs/testing.md`](docs/testing.md)                                                   | Test layers, Playwright and browser provisioning, CI status                                 |
| [`packages/storage/README.md`](packages/storage/README.md)                             | Storage package surface and the platform entry split                                        |
| [`docs/pi-compat.md`](docs/pi-compat.md)                                               | Pi release/format mapping, precedence, typed refusals, drift and upgrades                   |
| [`threat-model.md`](threat-model.md)                                                   | Assets, trust boundaries and the T1–T19 / I1–I14 catalogue                                  |
| [`docs/adr/0001-tooling.md`](docs/adr/0001-tooling.md)                                 | Node/Corepack/pnpm pinning, hoisted linker, lifecycle allowlist                             |
| [`docs/adr/0002-schema-versioning.md`](docs/adr/0002-schema-versioning.md)             | Schema authority, forward migration, newer-data refusal                                     |
| [`docs/adr/0003-secret-ref.md`](docs/adr/0003-secret-ref.md)                           | The opaque `sref_` reference and the declared credential slots                              |
| [`docs/adr/0004-vault.md`](docs/adr/0004-vault.md)                                     | Vault envelope, platform key models, AAD and port ownership (Accepted, amended by ADR 0006) |
| [`docs/adr/0005-transport-peer-policy.md`](docs/adr/0005-transport-peer-policy.md)     | Transport peer policy and secret lifetime (Accepted)                                        |
| [`docs/adr/0006-web-key-custody.md`](docs/adr/0006-web-key-custody.md)                 | Automatic web history key beside the passphrase vault (Accepted)                            |
| [`docs/adr/0007-project-identity.md`](docs/adr/0007-project-identity.md)               | Projects inside the workspace boundary and schema v2 migration (Accepted)                   |
| [`docs/adr/0008-provider-policy.md`](docs/adr/0008-provider-policy.md)                 | Destination binding, presets, discovery, capabilities and routes (Accepted)                 |
| [`docs/adr/0009-file-attachments.md`](docs/adr/0009-file-attachments.md)               | Attachment formats, budgets, retention and resend policy (Accepted)                         |
| [`docs/adr/0010-web-search-scope.md`](docs/adr/0010-web-search-scope.md)               | Bounded provider-hosted search, citations and audit (Accepted, H5 pending)                  |
| [`docs/adr/0011-hosting-and-credentials.md`](docs/adr/0011-hosting-and-credentials.md) | Hosting target, credential model and publication mechanism (Accepted)                       |
| [`docs/capability-matrix.md`](docs/capability-matrix.md)                               | Generated protocol versus model capability table                                            |
| [`docs/pwa-shell.md`](docs/pwa-shell.md)                                               | Manifest, service worker, route and response-header decisions                               |
| [`docs/pwa-assets.md`](docs/pwa-assets.md)                                             | PWA asset provenance, rights and notices                                                    |
| [`docs/publication-runbook.md`](docs/publication-runbook.md)                           | Owner-only publication, rollback and incident runbook (not yet run)                         |
| [`docs/usefulness-review.md`](docs/usefulness-review.md)                               | General vs Researcher scripted usefulness rubric and pending owner sign-off                 |
| [`docs/dependency-review.md`](docs/dependency-review.md)                               | Reviewed dependency decisions, exact pins and install record                                |
| [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)                                     | Draft third-party and asset notices inventory (H3 review pending)                           |
| [`docs/review-packet-h1-h3.md`](docs/review-packet-h1-h3.md)                           | Redacted H1/H2/H3 owner review packet and pending sign-offs                                 |
| [`docs/owner-handoff.md`](docs/owner-handoff.md)                                       | Step-by-step owner commit, setup, device/live review and publication steps                  |
| [`docs/acceptance/family-chat.md`](docs/acceptance/family-chat.md)                     | Family-chat row evidence, owner dispositions and Entry 42 final packet                      |
| [`docs/acceptance/F0.md`](docs/acceptance/F0.md)                                       | F0 evidence, deviations, gates and open items                                               |
| [`docs/acceptance/F0-step-1-evidence.md`](docs/acceptance/F0-step-1-evidence.md)       | Append-only F0 step-1 history                                                               |
| [`fixtures/pi/PROVENANCE.md`](fixtures/pi/PROVENANCE.md)                               | Source release, blob/hash and sanitization of retained Pi samples                           |
| [`fixtures/security/README.md`](fixtures/security/README.md)                           | Why scanner-positive fixtures exist and how exceptions are scoped                           |
