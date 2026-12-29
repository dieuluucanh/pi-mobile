# Contributing to Pi-Mobile

Read [`AGENTS.md`](AGENTS.md) first: it carries the repository boundaries, the product authority and
the stop-don't-improvise rule. This file covers the mechanics of a change.

Re-verified against the F0/F1 packets and the family-chat candidate: this worktree is uncommitted and
worktree-only. The guards (`check:repo`, `check:fixtures`, `check:guards`) are wired in
`package.json`; until a hosted CI run exists, every guard result is a local result, reported with its
real exit code and never as a hosted-CI or device pass. Evidence lives in
[`docs/acceptance/F0.md`](docs/acceptance/F0.md) and
[`docs/acceptance/family-chat.md`](docs/acceptance/family-chat.md).

## Branch and pull-request flow — pending (H3)

A local `origin` remote is configured (`https://github.com/dieuluucanh/pi-mobile.git`, recorded in
Entry 35 without any push), there is **no hosted-CI run**, and the branch/PR flow is **pending the
H3 gate** (license/notice review, hosted checks, publication rights and owner publication). Until H3
is recorded:

- Work from a local branch, or from the working tree, and keep the change reviewable by path.
- Do not assume a protected branch, a PR template, a status check or an automatic merge.
- The repository owner stages reviewed product paths and makes the product commits; contributors and
  build tasks do not stage, commit, amend, reset, stash, revert or push.
- Report each command with its real exit code. A local pass is not a hosted-CI result.

When H3 is dispositioned, this section is replaced with the actual branch naming, review and merge
rules; nothing is invented in advance.

## Toolchain and pins

Use exactly the pinned toolchain. Do not upgrade a pin inside an unrelated change.

| Item            | Pin                                                         |
| --------------- | ----------------------------------------------------------- |
| Node            | `>=24.0.0 <25.0.0`; `.nvmrc` is `24.22.2`                   |
| Package manager | `packageManager: pnpm@10.34.9`, through Corepack            |
| TypeScript      | `6.0.3`, strict ESM                                         |
| Verification    | Vitest `5.1.2`, ESLint `10.16.0`, Prettier `3.10.2`         |
| Apps            | Expo `54.0.38` / RN `0.81.5` / React `19.1.0`; Vite `7.3.8` |

The full stack table and the workspace/Metro policy live in [`README.md`](README.md).

## Install: frozen, always

```bash
corepack pnpm install --frozen-lockfile
```

- `pnpm-lock.yaml` is tracked in the index and must match `package.json` exactly. A frozen install
  that refuses means the manifests and the lockfile disagree — fix the cause; do not regenerate the
  lockfile to make it pass.
- Dependencies are added at exact versions (`saveExact`). A dependency change is a reviewed change
  with its own frozen-install evidence, and it must not slip into a formatting or docs commit.
- `nodeLinker: hoisted` is an Expo/Metro requirement, not a preference. Do not add resolver paths,
  a second lockfile or a second package manager.
- Do not create a project `.npmrc`; creation was refused by policy and the equivalent settings live
  in `pnpm-workspace.yaml`. Do not use user/global package-manager config to compensate.

## Lifecycle scripts

`onlyBuiltDependencies` is empty: no dependency may run an install/postinstall script.

A grant requires a written reason (what the script does, why the build needs it, what it touches),
review, and a recorded change to `pnpm-workspace.yaml`. Never grant one to unblock an install, and
never run a lifecycle script manually to "prime" a package.

## Fixtures and provenance

Fixtures are reviewed data, not scratch space.

- `fixtures/contracts` — schema samples. Each change keeps the sample valid and, where required,
  paired with its as-shipped/round-trip counterpart.
- `fixtures/pi` — sanitized upstream reference material. Retained files stay byte-identical to the
  hashes in [`fixtures/pi/PROVENANCE.md`](fixtures/pi/PROVENANCE.md), which records source, version,
  blob/SHA-256, redistribution basis and sanitization.
- `fixtures/security` — the only place scanner-positive payloads may live, and every file there is a
  deliberate fake. See [`fixtures/security/README.md`](fixtures/security/README.md).

### Reviewed exception table

The scanner-positive corpus is pinned by `fixtures/security/exceptions.json` (9 reviewed exact
path/rule/hash entries for the 8 declared payload files). Its shape is fixed — one entry per expected
finding, with the exact target-relative `path`, the `rule` id and the fixture's raw-byte SHA-256,
sorted by path then rule. The table must contain no excerpts, no basename or prefix allowances and no
exempt directory.

- Derive the set from **built-scanner output**, never from a memorized count.
  [`fixtures/security/README.md`](fixtures/security/README.md) declares 8 payload files and 9 intended
  rule matches (`credential-header.txt` declares two rules), so the reviewed table is expected to
  hold 9 entries once the guard is generated. Any other number is a finding to investigate, not a
  table to pad.
- A new finding, a changed file hash, an unexpected rule and a missing expected finding all fail the
  check. Fix the fixture or re-review the table; never add a blanket allowance.
- New fixtures need: provenance, obviously fake content, UTF-8/LF, small size, and their reviewed
  exception entry in the same change.

## Schema and data rules

These are the non-negotiable compatibility rules (details in
[`docs/architecture.md`](docs/architecture.md) and
[`docs/adr/0002-schema-versioning.md`](docs/adr/0002-schema-versioning.md)):

- **One schema authority.** Contracts are defined once in `packages/core`; do not fork a shape in an
  app, a test helper or a tool.
- **Forward migration.** A stored document is upgraded step by step to the current product
  `schemaVersion`, then fully revalidated. Migrations preserve rows; they do not drop user data.
- **One as-shipped fixture per persisted shape.** Every persisted shape keeps a fixture of its
  shipped form so an upgrade can be reproduced from real bytes.
- **Fail closed on newer data.** A document with a newer, unknown version is refused with a typed
  `UnsupportedSchemaVersion` error. Never "best effort" a future format.
- **Typed refusals.** Invalid input fails with a typed, path-bearing error, not a generic throw or a
  silent coercion. Do not weaken a refusal to make a test pass.
- **Storage and vault.** Persistence ports live in `packages/storage`, not core; core keeps the
  document shapes and policy. Stored records are ciphertext with record AAD, never plaintext
  metadata. Platform entry isolation is enforced: the neutral root entry may not import Node, Expo,
  IndexedDB or `@noble/ciphers`, and `./web`, `./expo` and `./node` may not be pulled into each
  other's bundles. The vault record is
  [`docs/adr/0004-vault.md`](docs/adr/0004-vault.md) (Accepted, amended by ADR 0006 for Web key
  custody; never infer approval for a new change).

## No real secrets or user data

- Never commit a credential, token, key, cookie, private URL or personal record — in code, tests,
  fixtures, examples, logs, evidence or a commit message.
- Provider credentials are opaque `sref_…` references; exports contain no plaintext secrets by
  default. See [`docs/adr/0003-secret-ref.md`](docs/adr/0003-secret-ref.md).
- Scanner-positive test material belongs only in `fixtures/security/`, is obviously fake, and is
  covered by the reviewed exception table.
- No hidden network: tests and checks run offline, with no telemetry and no provider calls.

## Local verification

Run the commands your change touches, each as its own process, and record the real exit code and
wall time. The full block is in [`README.md`](README.md#local-commands); the common minimum is:

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm format:check
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
corepack pnpm check:docs
```

Add the guards that own the area you touched. The repository, fixture and guard-self-check scripts
are wired and runnable locally.

| Change                           | Also run                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------- |
| Repository layout, ignores, pins | `corepack pnpm check:repo`                                                   |
| Any fixture, or the scanner      | `corepack pnpm check:fixtures`                                               |
| Guard scripts or their negatives | `corepack pnpm check:guards`                                                 |
| Build output or exports          | `corepack pnpm build`, then `corepack pnpm check:dist`                       |
| Core import/network rules        | `corepack pnpm check:purity`                                                 |
| Storage, vault, corpus           | `corepack pnpm check:storage-fixtures`, `corepack pnpm corpus:check`         |
| Web flows or e2e specs           | `corepack pnpm --filter @pi-mobile/web test:e2e` (needs the Chromium binary) |
| Process handling, Expo tooling   | `corepack pnpm check:process-tree`, `corepack pnpm check:expo`               |

Rules for verification evidence:

- A check that prints a pass but does not exit is a failure.
- Do not report a local command as a hosted-CI, device, Hermes or Pages result.
- Keep evidence labelled by what it ran against: **worktree-only**, **index**, or a human gate.
- Append results to the appropriate acceptance packet (for current work,
  [`docs/acceptance/family-chat.md`](docs/acceptance/family-chat.md)); do not rewrite its history.

## Review checklist

- The change matches `DIRECTOR.md` scope, or the mismatch is called out for a human decision.
- No staged, committed or private files; no edit to `DIRECTOR.md`.
- Pins, lockfile and `onlyBuiltDependencies` unchanged unless the change is about them.
- Fixtures have provenance and exact exception entries; no real secrets or user data.
- Refusals, migrations and guards stay strict; no allowlist widened.
- Commands pass and exit promptly, with recorded exits.
