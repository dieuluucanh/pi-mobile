# F0 · plan step 1 — fresh worktree evidence (2026-12-10)

Evidence for plan step 1 of `.pi/plans/2026-12-10-0507-f0-foundation-pi-contracts.md`
(SHA-256 `aba4a725eda00697d87a11dc28e273f7436d47ffe4114e6c44e7c2f5ed994167`, read-only for
this row). This file is deliberately separate from `docs/acceptance/F0.md`: that file keeps the
historical provisional packet, and the Step 11 row owns the assembled acceptance packet.

Status: **worktree-only, not accepted, not proof**. Nothing was staged, committed, pushed or
sent to a remote. H1, H2, H3, hosted CI, Hermes and the Step 11 packet are not claimed here.
Part A is the first fresh re-run; Part B is the repair round that narrows the portable `URL`
declaration and adds the isolated install with disposable package-manager configuration. The
earlier interrupted Step 1 evidence is preserved verbatim in the
[Historical snapshot](#historical-snapshot-earlier-interrupted-step-1-attempt) appendix.

## Part A — fresh re-run (this attempt)

Run identity (measured, not carried over):

| Item      | Observed                                                    |
| --------- | ----------------------------------------------------------- |
| Timestamp | `2026-12-10T08:07:52Z`                                      |
| Platform  | Windows `Microsoft Windows [Version 10.0.26300.10248]`, x64 |
| Node      | `v24.22.2` (matches staged `.nvmrc` `24.22.2`)              |
| Corepack  | `0.36.0`                                                    |
| pnpm      | `10.34.9` (exact `packageManager` pin)                      |
| Git       | `2.54.0.windows.1`                                          |

### Baseline, index and worktree by path

| Check                                        | Observed                                                             |
| -------------------------------------------- | -------------------------------------------------------------------- |
| `git rev-parse HEAD`                         | `777133ba35ef91708479ba59db9634ff53d73ae4`                           |
| `git log --oneline --all`                    | one commit, `777133b Initialize Pi-Mobile repository baseline`       |
| `git diff --cached --name-only \| wc -l`     | `20` (19 additions + modified `.gitignore`)                          |
| `git ls-files \| wc -l`                      | `21` (`20` scaffold paths + `DIRECTOR.md`)                           |
| `git ls-files \| grep -Ec '^(\.pi\|agent)/'` | `0`                                                                  |
| `git remote -v \| wc -l`                     | `0`                                                                  |
| `git diff --stat` (unstaged)                 | 2 scaffold files (see reconciliation); no other product delta        |
| `git status --short` (untracked)             | `docs/acceptance/F0-step-1-evidence.md` only                         |
| `git status --short --ignored`               | `!! .pi/`, `!! agent/`, `!! node_modules/`, `!! packages/core/dist/` |

Staged scaffold reused as found: `.nvmrc`, exact pins, `pnpm-lock.yaml`, `pnpm-workspace.yaml`,
strict ES2022 ESM `tsconfig.base.json`, flat `eslint.config.mjs`, Prettier and Vitest configs.
Nothing was regenerated or restaged. No index change was made by this row.

### Ignore/exclusion and DIRECTOR.md pin

`git check-ignore --no-index -z -v --stdin` (NUL-delimited, root paths and nested lookalikes):

| Input                          | Observed                                         |
| ------------------------------ | ------------------------------------------------ |
| `.pi/plans/x.md`               | `.gitignore:2:/.pi/` (real root ignore source)   |
| `agent/foo`                    | `.gitignore:3:/agent/` (real root ignore source) |
| `packages/core/.pi/plans/x.md` | not matched (nested lookalike not ignored)       |
| `packages/core/agent/foo`      | not matched (nested lookalike not ignored)       |

| Check                                           | Observed                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------ |
| live `.gitignore` SHA-256                       | `adb94da478d6bed8854676adcaf861cb2d84f3695c779bba580441b9d394bab0` |
| stage-0 `.gitignore` blob SHA-256               | `adb94da478d6bed8854676adcaf861cb2d84f3695c779bba580441b9d394bab0` |
| worktree/stage-0 `.gitignore` `git hash-object` | `438bff8d1f176c5c2a014e62b452a9d0313ac1d2` (both)                  |
| `git diff --exit-code 777133b -- DIRECTOR.md`   | exit `0`                                                           |
| `git hash-object --no-filters DIRECTOR.md`      | `99185adc5a04c9163aaabd10609c9b650e51fb92` (baseline blob)         |
| `sha256sum DIRECTOR.md`                         | `8a735d3daf1bdf2b22e4154269b7670f00c535e1fc210a102b79ea7f982f2138` |

No `.pi/**` or `agent/**` file was opened beyond plan-path discovery; no private
profile/settings/credential file was read. The harness read policy refuses any `.npmrc` as a
sensitive file, so none was opened, created or bypassed. That refusal is **incidental**: it does
not by itself prove which ambient settings earlier package-manager runs consulted. The ignore
result above is from `git check-ignore`, which does not read `.npmrc`, and is independent of
that refusal. The isolated install in Part B is the evidence that disposable empty user/global
package-manager configuration was actually used.

### Effective pnpm policy and pins

| Setting                                          | Observed                                        |
| ------------------------------------------------ | ----------------------------------------------- |
| `pnpm config get node-linker`                    | `hoisted` (`node_modules/.modules.yaml` agrees) |
| `pnpm config get engine-strict`                  | `true`                                          |
| `pnpm config get save-exact`                     | `true`                                          |
| `pnpm config get --json only-built-dependencies` | `[]`                                            |
| `pnpm-workspace.yaml` workspace scope            | `packages/*`, `apps/*`                          |
| `zod` / `typescript`                             | `4.6.7` / `6.0.3`                               |
| `eslint` / `typescript-eslint` / `@eslint/js`    | `10.16.0` / `8.75.0` / `10.0.1`                 |
| `prettier` / `vitest` / `vite`                   | `3.10.2` / `5.1.2` / `7.3.8`                    |

Policy constraint (recorded, not worked around): the harness read policy refuses any `.npmrc`
as a sensitive file, so no `.npmrc` was opened, created or bypassed. This refusal is
incidental, not evidence about earlier runs' ambient settings. The settings shown here come
from `pnpm-workspace.yaml`, `pnpm config`, `.modules.yaml` and observed install behaviour, and
Part B repeats them under disposable empty user/global config files.

### Scaffold reconciliation (reconciled in place, no further source edit needed)

The worktree already carried the two provisional edits from the interrupted attempt; this row
verified them against actual usage rather than blindly keeping them:

1. `packages/core/tsconfig.build.json` has `"types": []`; `packages/core/tsconfig.json` also has
   `"types": []` and `tsconfig.test.json` inherits it. Emit is therefore DOM/Node-free by
   configuration, not by accident.
2. `packages/core/src/portable-globals.d.ts` declares only `constructor(input: string)` (after
   the Part B repair; Part A still had an unused optional `base` parameter) and `readonly origin`.
   A source sweep found exactly one portable global use — `new URL(rawUrl).origin` in
   `index.ts`, which passes one argument — so no unused member or parameter is declared.

Source/tests/emit stay ES-only: `target: ES2022`, `lib: ["ES2022"]`, `module: ESNext`,
`moduleResolution: Bundler`. No app shells, fixtures, guards or later-step files were added.

### Fresh frozen install (node_modules and stale `dist/` deleted first)

| Command                                   | Exit | Observed                                                                                                                |
| ----------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------- |
| `corepack pnpm install --frozen-lockfile` | `0`  | `Lockfile is up to date`, `Scope: all 2 workspace projects`, `Packages: +128`, `Ignored build scripts: esbuild@0.28.2.` |
| repeat `--frozen-lockfile`                | `0`  | `Packages: -50` then converged; still `Ignored build scripts: esbuild@0.28.2.`                                          |
| third repeat `--frozen-lockfile`          | `0`  | `Done in 580ms`; `node_modules` stable at 97 root entries                                                               |
| `sha256sum pnpm-lock.yaml` before/after   | n/a  | `b80812283006a5b796713b8c26b0a6b3141b13e9baa40a91dcec5e48667c1a8e` (unchanged)                                          |

Lifecycle outcomes: the only dependency with a build script is `esbuild@0.28.2`; it was
**ignored** by the empty `onlyBuiltDependencies` allowlist on every run. No lifecycle exception
was granted or needed, so no reviewed dependency-specific exception is outstanding. The install
was a real clean install (no reused `node_modules`, no cached `dist/`), not a no-op.

### Clean emit

| Command                                 | Exit | Observed                                                   |
| --------------------------------------- | ---- | ---------------------------------------------------------- |
| `corepack pnpm build`                   | `0`  | `dist/` = `index.js`, `.js.map`, `.d.ts`, `.d.ts.map` only |
| `touch dist/__stale_probe` then rebuild | `0`  | sentinel removed by clean step; `dist/` back to 4 files    |

`dist/index.js` is ESM (`export const`, `export function`) with no `require(`, `module.exports`
or `exports.` markers. No test file and no emit of `portable-globals.d.ts` (ambient `.d.ts`
inputs are not emitted). The Node test run is **not** a Hermes claim.

### Fresh checks

| Command                      | Exit | Result                                                         |
| ---------------------------- | ---- | -------------------------------------------------------------- |
| `corepack pnpm lint`         | `0`  | clean rebuild + ESLint clean                                   |
| `corepack pnpm typecheck`    | `0`  | build, source (`--noEmit`) and test (`--noEmit`) configs clean |
| `corepack pnpm test`         | `0`  | 1 file, 2 tests passed (Vitest 5.1.2, `node` environment)      |
| `corepack pnpm format:check` | `0`  | all matched files use Prettier style                           |

Candid note: the first `format:check` in this attempt exited `1` solely because the
pre-existing provisional evidence markdown was not Prettier-formatted. It was formatted during
this row and the final run above is clean.

### Disposable negatives (probes created, exercised, then deleted)

Four probe files were added under `packages/core/src/`; all were removed before the final
passing runs (`git status` shows no probe residue; `packages/core/src/` is back to
`index.ts`, `index.test.ts`, `portable-globals.d.ts`).

| Probe                                                                             | Command                                                  | Exit | Observed                                                                                                                                                                                |
| --------------------------------------------------------------------------------- | -------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node ambient (`process`, `Buffer`, `NodeJS`)                                      | `tsc -p packages/core/tsconfig.build.json --noEmit`      | `2`  | `TS2591 process`, `TS2591 Buffer` (+ `NodeJS` namespace probe); 26 TS errors total across all probes                                                                                    |
| Browser ambient (`document`, `window`, `fetch`, `localStorage`, `sessionStorage`) | same                                                     | `2`  | `TS2584 document`, `TS2304 window/fetch/localStorage/sessionStorage`                                                                                                                    |
| Node/browser globals sweep (15 globals)                                           | `eslint` on the four probes                              | `1`  | 25 problems, all `no-restricted-globals` + `no-restricted-imports` (e.g. `process`, `Buffer`, `window`, `document`, `navigator`, `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`) |
| Restricted imports (`node:fs`, `path`, `react`)                                   | `tsc -p packages/core/tsconfig.json --noEmit`            | `2`  | `TS2591 node:fs`, `TS2591 path`, `TS2307 react`                                                                                                                                         |
| Post-cleanup re-check                                                             | `build` / `lint` / `typecheck` / `test` / `format:check` | `0`  | all five clean again after probe removal; `dist/` back to 4 files                                                                                                                       |

These negatives show the intended failures are enforced by both TypeScript (no ambient types)
and ESLint (import/global restrictions) against the effective config. They do not prove
Hermes/device behaviour. Part B re-ran the same probes after the `URL` narrowing with the same
results.

## Part B — repair round (attempt 2, 2026-12-10T08:12:22Z)

The first attempt left two bounded gaps: an unused `base` parameter in the portable `URL`
declaration, and no disposable package-manager configuration shown for the install. Both are
addressed below; nothing else was restarted or regenerated.

### Narrowed portable declaration

`packages/core/src/portable-globals.d.ts` now declares:

```ts
declare class URL {
  constructor(input: string);
  readonly origin: string;
}
```

This matches the only use (`new URL(rawUrl).origin`, one argument). `canonicalOrigin` remains.
After the edit: `build` `0`, `lint` `0`, `typecheck` `0`, `test` `0` (1 file / 2 tests),
`format:check` `0`.

### Isolated fresh frozen install with disposable configuration

Disposable root outside the checkout: `%TEMP%\pi-mobile-verify-row1` (Git Bash
`/tmp/pi-mobile-verify-row1`), containing two **zero-byte** files:
`user-config.npmrc` and `global-config.npmrc`.

The install ran in a scrubbed environment built with `env -i` and an explicit allowlist of OS
basics only (`PATH`, `SYSTEMROOT`/`SystemRoot`/`windir`, `COMSPEC`, `PATHEXT`, `TEMP`/`TMP`,
`USERPROFILE`/`HOME`, `APPDATA`/`LOCALAPPDATA`, `HOMEDRIVE`/`HOMEPATH`, `SystemDrive`,
`USERNAME`/`USERDOMAIN`, `PROCESSOR_ARCHITECTURE`, `NUMBER_OF_PROCESSORS`, `OS`,
`COMPUTERNAME`, `PROGRAMDATA`, `PROGRAMFILES`), plus only:

- `NPM_CONFIG_USERCONFIG=<disposable>/user-config.npmrc`
- `--config.globalconfig=<disposable>/global-config.npmrc` on the pnpm command

Checks proving those files are the consulted configuration and that nothing was inherited:

| Check                                                                                                                           | Observed                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Child env suspect names (`NODE_*`, `NPM/NPM_*`, `PNPM_*`, `COREPACK*`, `YARN*`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*PROXY*`) | only `NPM_CONFIG_USERCONFIG`                                                             |
| `NODE_OPTIONS` / `NODE_PATH` in child                                                                                           | `undefined` / `undefined`                                                                |
| `pnpm config get userconfig`                                                                                                    | disposable `...\pi-mobile-verify-row1\user-config.npmrc`                                 |
| `pnpm config get globalconfig`                                                                                                  | disposable `...\pi-mobile-verify-row1\global-config.npmrc` (via `--config.globalconfig`) |
| write `save-prefix` into the disposable user file, then read it back                                                            | read back, then file truncated to 0 bytes                                                |
| write `save-prefix` into the disposable global file, then read it back                                                          | read back, then probe removed                                                            |
| effective `node-linker` / `engine-strict` / `save-exact` / `only-built-dependencies`                                            | `hoisted` / `true` / `true` / `[]` (staged workspace policy preserved)                   |
| effective `registry`                                                                                                            | `https://registry.npmjs.org/` (documented unauthenticated default)                       |

Note: pnpm ignores `NPM_CONFIG_GLOBALCONFIG` for its own global rc path (it defaults to
`%LOCALAPPDATA%\pnpm\config\rc`), so the supported `--config.globalconfig=<disposable>` form
was used instead. No private/global config file was read or inspected.

Install (after `rm -rf node_modules packages/core/dist`):

| Command (scrubbed env)                                                                           | Exit | Observed                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------ | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `corepack pnpm --config.globalconfig=<disposable>/global-config.npmrc install --frozen-lockfile` | `0`  | `Lockfile is up to date`, `Scope: all 2 workspace projects`, `Packages: +128`, `Ignored build scripts: esbuild@0.28.2.`, `Done in 1.4s using pnpm v10.34.9` |
| repeat of the same command                                                                       | `0`  | `Packages: -50` then converged; `Ignored build scripts: esbuild@0.28.2.`; `Done in 595ms`                                                                   |
| `sha256sum pnpm-lock.yaml` before/after                                                          | n/a  | `b80812283006a5b796713b8c26b0a6b3141b13e9baa40a91dcec5e48667c1a8e` (unchanged both times)                                                                   |
| `node_modules` root entries / `.modules.yaml`                                                    | n/a  | 97 entries / `"nodeLinker": "hoisted"`                                                                                                                      |

Lifecycle outcome: `esbuild@0.28.2` is the only dependency with a build script and it was
ignored by the empty staged `onlyBuiltDependencies` allowlist; no exception was granted. The
install was a genuine clean install (no prior `node_modules`, no stale `dist/`).

### Negatives re-run after the narrowing

| Probe                                                                              | Command                                                  | Exit | Observed                                                                                                               |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------- |
| Node ambient (`process`, `Buffer`, `NodeJS`) + browser ambient + globals + imports | `tsc -p packages/core/tsconfig.build.json --noEmit`      | `2`  | 26 TS errors (e.g. `TS2591 process/Buffer`, `TS2584 document`, `TS2304 window/fetch/localStorage`, `NodeJS` namespace) |
| Node/browser globals and restricted imports                                        | `eslint` on the four probes                              | `1`  | 25 problems, `no-restricted-globals` / `no-restricted-imports`                                                         |
| Restricted imports (`node:fs`, `path`, `react`)                                    | `tsc -p packages/core/tsconfig.json --noEmit`            | `2`  | `TS2591 node:fs`, `TS2591 path`, `TS2307 react`                                                                        |
| Post-cleanup                                                                       | `build` / `lint` / `typecheck` / `test` / `format:check` | `0`  | all clean; probes deleted; `dist/` back to 4 files                                                                     |

### Files changed by this row (worktree only, unstaged, uncommitted)

- `packages/core/tsconfig.build.json` — `"types": []` verified and retained.
- `packages/core/src/portable-globals.d.ts` — narrowed to `constructor(input: string)` and
  `readonly origin` (Part B); `canonicalOrigin` kept.
- `docs/acceptance/F0-step-1-evidence.md` — this file: fresh evidence, repair round and the
  preserved historical snapshot.

No index change, staging, commit, push, remote, run-record or handoff action was performed.

### Not claimed

- No Hermes, device, or browser-runtime claim; Node URL tests are not Hermes evidence.
- No H2 disposition, H1 tree/commit, H3 licence/CI, hosted CI or Director acceptance.
- No later F0 steps (`check:docs`, `check:expo`, `check:repo`, `check:fixtures`, fixtures,
  guards, docs/threat model, capability matrix, app shells).
- Nothing here proves H2/H1 or acceptance; the parent owns those gates.

## Historical snapshot (earlier interrupted Step 1 attempt)

_Preserved as previously recorded, including its own probe set and counts. Where it differs
from Part A, Part A is the fresh measurement._

Worktree-only evidence for plan step 1 of
`.pi/plans/2026-12-10-0507-f0-foundation-pi-contracts.md` (SHA-256
`aba4a725eda00697d87a11dc28e273f7436d47ffe4114e6c44e7c2f5ed994167`, read-only for this row).
This file is deliberately separate from `docs/acceptance/F0.md`: that file keeps the historical
provisional packet, and the Step 11 row owns the assembled acceptance packet.

Status: **worktree-only, not accepted**. Nothing was staged, committed, pushed or sent to a
remote. H1, H2, H3, hosted CI and the Step 11 packet are not claimed here.

### Baseline and scaffold access

| Item                                         | Observed                                                      |
| -------------------------------------------- | ------------------------------------------------------------- |
| `git rev-parse HEAD`                         | `777133ba35ef91708479ba59db9634ff53d73ae4`                    |
| `git diff --stat` (unstaged)                 | empty before work; only this row's two reconciled files after |
| `git diff --cached --name-only \| wc -l`     | `20` (19 additions + modified `.gitignore`)                   |
| `git ls-files \| wc -l`                      | `21` (`20` scaffold paths + `DIRECTOR.md`)                    |
| `git ls-files \| grep -Ec '^(\.pi\|agent)/'` | `0`                                                           |
| `git remote -v \| wc -l`                     | `0`                                                           |
| Host                                         | Windows, Git `2.54.0.windows.1`, Node `v24.22.2`              |
| Corepack / pnpm                              | `0.36.0` / `10.34.9` (exact `packageManager` pin)             |

Staged scaffold was reused as found: `.nvmrc`, exact pins, `pnpm-lock.yaml`,
`pnpm-workspace.yaml`, strict ES2022 ESM `tsconfig.base.json`, flat `eslint.config.mjs`,
Prettier and Vitest configs. Nothing was regenerated or restaged.

### Ignore/exclusion and DIRECTOR.md pin

| Check                                                   | Observed                                                                |
| ------------------------------------------------------- | ----------------------------------------------------------------------- |
| `git check-ignore --no-index -z -v` on `.pi/plans/x.md` | `.gitignore:2:/.pi/` (root source, anchored pattern)                    |
| same on `agent/foo`                                     | `.gitignore:3:/agent/` (root source, anchored pattern)                  |
| live vs stage-0 `.gitignore` SHA-256                    | both `adb94da478d6bed8854676adcaf861cb2d84f3695c779bba580441b9d394bab0` |
| `git diff --exit-code 777133b -- DIRECTOR.md`           | exit `0`                                                                |
| `git hash-object --no-filters DIRECTOR.md`              | `99185adc5a04c9163aaabd10609c9b650e51fb92` (baseline blob)              |
| `sha256sum DIRECTOR.md`                                 | `8a735d3daf1bdf2b22e4154269b7670f00c535e1fc210a102b79ea7f982f2138`      |

No `.pi/**` or `agent/**` file was opened, and no private profile/settings/credential file was
read. `.npmrc` was not created or attempted.

### Scaffold reconciliation (this row's only source edits)

1. `packages/core/tsconfig.build.json`: added `"types": []`. The build config was the only TS
   config missing the ambient-types exclusion, so `pnpm build` did not previously guarantee a
   DOM/Node-free emit.
2. `packages/core/src/portable-globals.d.ts`: reduced the local `URL` declaration to
   `constructor(input, base?)` and `readonly origin` — the only members core actually uses
   (`index.ts` reads `.origin`). The unused `href`/`toString` members were removed.

Source, tests and emit remain ES-only: `target: ES2022`, `lib: ["ES2022"]`, `module: ESNext`,
`moduleResolution: Bundler`; emitted `dist/index.js` is ESM with no `require(`/`module.exports`.

### Effective pnpm policy

| Setting                                         | Observed via `pnpm config`                      |
| ----------------------------------------------- | ----------------------------------------------- |
| `node-linker`                                   | `hoisted` (`node_modules/.modules.yaml` agrees) |
| `engine-strict`                                 | `true`                                          |
| `save-exact`                                    | `true`                                          |
| `only-built-dependencies` (`config get --json`) | `[]`                                            |

### Fresh install (node_modules and stale `dist/` deleted first)

| Command                                   | Exit | Observed                                                                                                                |
| ----------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------- |
| `corepack pnpm install --frozen-lockfile` | `0`  | `Lockfile is up to date`, `Scope: all 2 workspace projects`, `Packages: +128`, `Ignored build scripts: esbuild@0.28.2.` |
| repeat `--frozen-lockfile`                | `0`  | `Packages: -50` then converged; still `Ignored build scripts: esbuild@0.28.2.`                                          |
| third repeat `--frozen-lockfile`          | `0`  | `Done in 1s`; `node_modules` stable at 97 root entries                                                                  |
| `sha256sum pnpm-lock.yaml` before/after   | n/a  | `b80812283006a5b796713b8c26b0a6b3141b13e9baa40a91dcec5e48667c1a8e` (unchanged)                                          |

Lifecycle outcome: the only dependency with a build script is `esbuild@0.28.2`, and it was
ignored by the empty `onlyBuiltDependencies` allowlist. No lifecycle exception was granted or
needed, so no reviewed dependency-specific exception is outstanding.

### Checks

| Command                                   | Exit | Result                                                         |
| ----------------------------------------- | ---- | -------------------------------------------------------------- |
| `corepack pnpm build`                     | `0`  | `dist/` = `index.js`, `.js.map`, `.d.ts`, `.d.ts.map` only     |
| `corepack pnpm lint`                      | `0`  | clean rebuild + ESLint clean                                   |
| `corepack pnpm typecheck`                 | `0`  | build, source (`--noEmit`) and test (`--noEmit`) configs clean |
| `corepack pnpm test`                      | `0`  | 1 file, 2 tests passed (Vitest 5.1.2, node environment)        |
| `corepack pnpm format:check`              | `0`  | all files match Prettier                                       |
| stale-output probe (`dist/__stale_probe`) | `0`  | sentinel removed by clean rebuild; `dist/` back to 4 files     |

`dist/` contains no test file, no test-support artefact and no emit of `portable-globals.d.ts`
(ambient `.d.ts` inputs are not emitted). The Node test run is **not** a Hermes claim.

### Disposable negatives (probe files created, then deleted)

Three probe files were added under `packages/core/src/` and removed before the final passing
runs; `git status` shows no probe residue.

| Probe                                                           | Command                                    | Exit | Observed                                                                                               |
| --------------------------------------------------------------- | ------------------------------------------ | ---- | ------------------------------------------------------------------------------------------------------ |
| Node ambient (`process`, `Buffer`, `NodeJS`)                    | `tsc -p packages/core/tsconfig.build.json` | `2`  | `TS2591 process`, `TS2591 Buffer`, `TS2503 NodeJS`                                                     |
| Browser ambient (`document`, `window`, `fetch`, `localStorage`) | same                                       | `2`  | `TS2584 document`, `TS2304 window/fetch/localStorage`                                                  |
| Node/browser globals                                            | `eslint` on the three probes               | `1`  | 9 errors: `no-restricted-globals` (`process`, `Buffer`, `document`, `window`, `fetch`, `localStorage`) |
| Restricted imports (`node:fs`, `path`, `react`)                 | `eslint` on the three probes               | `1`  | 3 `no-restricted-imports` errors                                                                       |
| Restricted imports (same)                                       | `tsc -p packages/core/tsconfig.json`       | `2`  | `TS2591 node:fs`, `TS2591 path`, `TS2307 react`                                                        |
| Post-cleanup re-check                                           | `typecheck` / `lint` / `test`              | `0`  | all three clean again after probe removal                                                              |

### Files changed by this row (worktree only, unstaged)

- `packages/core/tsconfig.build.json` — added `"types": []`.
- `packages/core/src/portable-globals.d.ts` — trimmed to the used portable `URL` members.
- `docs/acceptance/F0-step-1-evidence.md` — this evidence file (new).

### Not claimed

- No staging, commit, push, remote, or run-record/handoff action; the parent owns the index and
  H2 → H1.
- No Hermes/device claim, no `apps/*` shells, no later plan steps (`check:docs`, `check:repo`,
  `check:fixtures`, fixtures, guards, docs/threat model).
- H1/H2/H3 and hosted CI remain pending; this evidence is worktree-only.
