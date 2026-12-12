# F0 · plan step 1 — fresh evidence, Build row 1 (2026-12-10)

Evidence produced by Orchestrator Build row 1 (`row-1`, attempt
`row-1-attempt-mxhpnzhf-1`) of run `run-mxhpnod8-f0-finish-foundation-and-pi-comp`, for step 1 of
`.pi/plans/2026-12-10-0507-f0-foundation-pi-contracts.md`.

This file is deliberately **new**: `docs/acceptance/F0-step-1-evidence.md` keeps the earlier
historical snapshot (its Part A/B and its own historical appendix) and was not overwritten.
`docs/acceptance/F0.md` keeps the historical provisional packet. This row did not edit either
file.

Status: **worktree-only, uncommitted, not accepted**. No index/history mutation, no commit, no
push, no remote, no run-record or handoff action. H1, H2, H3, hosted CI, Hermes/device and the
Step 11 acceptance packet are **not** claimed here.

## Run identity (measured in this row)

| Item             | Observed                                                                 |
| ---------------- | ------------------------------------------------------------------------ |
| Timestamp        | `2026-12-10T15:34Z` (start of checks `2026-12-10T15:29Z`)                |
| Platform         | Windows `win32` x64                                                      |
| Node             | `v24.22.2` (equals staged `.nvmrc` `24.22.2`; `engines.node` `>=24 <25`) |
| Corepack         | `0.36.0`                                                                 |
| pnpm             | `10.34.9` (exact `packageManager` pin, `corepack pnpm --version`)        |
| Git              | `2.54.0.windows.1`                                                       |
| Node/environment | Vitest `environment: 'node'` — Node runs are **not** a Hermes claim      |

## 1. Baseline, index and worktree by path

| Check                           | Command                                      | Exit | Observed                                                      |
| ------------------------------- | -------------------------------------------- | ---- | ------------------------------------------------------------- |
| HEAD                            | `git rev-parse HEAD`                         | 0    | `777133ba35ef91708479ba59db9634ff53d73ae4`                    |
| History                         | `git log --oneline --all`                    | 0    | one commit `777133b Initialize Pi-Mobile repository baseline` |
| Remotes                         | `git remote -v \| wc -l`                     | 0    | `0`                                                           |
| Indexed paths                   | `git ls-files \| wc -l`                      | 0    | `21`                                                          |
| Staged changes                  | `git diff --cached --name-only \| wc -l`     | 0    | `20` (19 additions + modified `.gitignore`)                   |
| Indexed `.pi/`/`agent/` entries | `git ls-files \| grep -Ec '^(\.pi\|agent)/'` | 1    | `0` (no matches)                                              |
| Index modes / stages            | `git ls-files -s`                            | 0    | all `100644`, all stage `0`; `0` non-stage-0/non-regular      |
| Ignored roots                   | `git status --short --ignored \| grep '^!!'` | 0    | `.pi/`, `agent/`, `node_modules/`, `packages/core/dist/`      |

HEAD tree by path is exactly `.gitignore` + `DIRECTOR.md`. The index adds the 19 scaffold paths
(`.gitattributes`, `.nvmrc`, `.prettierignore`, `.prettierrc.json`, `docs/acceptance/F0.md`,
`eslint.config.mjs`, `package.json`, `packages/core/package.json`,
`packages/core/src/index.test.ts`, `packages/core/src/index.ts`,
`packages/core/src/portable-globals.d.ts`, `packages/core/tsconfig.build.json`,
`packages/core/tsconfig.json`, `packages/core/tsconfig.test.json`, `pnpm-lock.yaml`,
`pnpm-workspace.yaml`, `tooling/clean.mjs`, `tsconfig.base.json`, `vitest.config.ts`) plus the
modified `.gitignore`.

Worktree-only input (untracked, 94 paths at the end of this row):

| Group                                       | Count |
| ------------------------------------------- | ----- |
| `fixtures/contracts/**`                     | 45    |
| `packages/core/src/{contracts,pi,security}` | 41    |
| `fixtures/pi/**`                            | 7     |
| `docs/acceptance/F0-step-1-evidence.md`     | 1     |

This existing work is **input, not accepted work**. Nothing was regenerated, discarded,
restaged or unstaged; this row performed **no** `git add/rm/reset/commit/checkout/stash`.

### Staged-scaffold access (validated, not assumed)

| Check                                                                                 | Exit | Observed                                                                                                                                                                      |
| ------------------------------------------------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every index blob re-hashed via `git cat-file blob :<path> \| git hash-object --stdin` | 0    | `staged_blob_mismatches=0` for all 21 paths                                                                                                                                   |
| `git cat-file -s :<path>` on scaffold configs                                         | 0    | `package.json` 1013 B, `tsconfig.build.json` 277 B, `pnpm-workspace.yaml` 268 B, `pnpm-lock.yaml` 55267 B, `eslint.config.mjs` 3808 B, `vitest.config.ts` 195 B, `.nvmrc` 8 B |

The staged scaffold is therefore readable and usable, and every staged blob matches its stored
object id.

### Index-vs-worktree divergence (parent must stage the worktree versions at H1)

| Path                                      | Index blob | Worktree blob |
| ----------------------------------------- | ---------- | ------------- |
| `packages/core/src/index.ts`              | `539e89e`  | `5affbe1`     |
| `packages/core/src/portable-globals.d.ts` | `9304232`  | `3521f26`     |
| `packages/core/tsconfig.build.json`       | `a1e3b22`  | `9cfe133`     |

`git diff --name-only` lists exactly these three paths. The index blob of
`packages/core/tsconfig.build.json` (`a1e3b22`) **still lacks `"types": []`**; the worktree
version has it. The index was not modified here, so the parent's H1 staging is what makes that
fix part of a candidate tree.

### Ignore anchoring and `DIRECTOR.md` pin

`printf '.pi/plans/x.md\0agent/foo\0packages/core/.pi/plans/x.md\0packages/core/agent/foo\0' | git check-ignore --no-index -z -v --stdin` (exit `0`, two matches):

- `.gitignore` line `2` pattern `/.pi/` matched `.pi/plans/x.md`
- `.gitignore` line `3` pattern `/agent/` matched `agent/foo`
- `packages/core/.pi/plans/x.md` and `packages/core/agent/foo` were **not** matched (nested
  lookalikes are not ignored)

| Check                                         | Exit | Observed                                                           |
| --------------------------------------------- | ---- | ------------------------------------------------------------------ |
| `sha256sum DIRECTOR.md`                       | 0    | `8a735d3daf1bdf2b22e4154269b7670f00c535e1fc210a102b79ea7f982f2138` |
| `git hash-object --no-filters DIRECTOR.md`    | 0    | `99185adc5a04c9163aaabd10609c9b650e51fb92` (baseline blob)         |
| `git diff --exit-code 777133b -- DIRECTOR.md` | 0    | no diff                                                            |

No `.pi/**` or `agent/**` file was opened beyond the approved plan path; no private profile,
settings, credential or `.env`-like file was read.

## 2. Pinned toolchain, core purity config and pnpm policy

| File / setting                      | Observed                                                                                                                                                                                                                                |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.nvmrc`                            | `24.22.2`                                                                                                                                                                                                                               |
| `package.json` `packageManager`     | `pnpm@10.34.9` (exact)                                                                                                                                                                                                                  |
| `package.json` `engines`            | `node >=24 <25`, `pnpm >=10 <11`                                                                                                                                                                                                        |
| Exact dev pins                      | `typescript 6.0.3`, `eslint 10.16.0`, `typescript-eslint 8.75.0`, `@eslint/js 10.0.1`, `prettier 3.10.2`, `vitest 5.1.2`, `vite 7.3.8`                                                                                                  |
| Exact runtime pin                   | `zod 4.6.7` (`packages/core`) — sole external product dependency                                                                                                                                                                        |
| Installed resolutions               | `typescript=6.0.3 eslint=10.16.0 typescript-eslint=8.75.0 @eslint/js=10.0.1 prettier=3.10.2 vitest=5.1.2 vite=7.3.8 zod=4.6.7`                                                                                                          |
| `pnpm-lock.yaml` `lockfileVersion`  | `9.0`; importer specifiers equal the exact pins above; SHA-256 `b80812283006a5b796713b8c26b0a6b3141b13e9baa40a91dcec5e48667c1a8e` (unchanged before/after installs)                                                                     |
| `tsconfig.base.json`                | `target ES2022`, `lib ["ES2022"]`, `module ESNext`, `moduleResolution Bundler`, `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `isolatedModules`, `noEmitOnError`, `skipLibCheck`          |
| `packages/core/tsconfig.build.json` | `noEmit:false`, **`types: []`**, `outDir dist`, `rootDir src`, `declaration`, `declarationMap`, `sourceMap`; excludes `src/**/*.test.ts`                                                                                                |
| `packages/core/tsconfig.json`       | `noEmit:true`, `types: []`                                                                                                                                                                                                              |
| `packages/core/tsconfig.test.json`  | extends `./tsconfig.json` (`noEmit`, `types: []` inherited)                                                                                                                                                                             |
| `eslint.config.mjs`                 | flat `tseslint.config(...)`, `js.configs.recommended`, `tseslint.configs.recommended`, core purity block (`no-restricted-imports` for `node:*`, Node builtins, React/RN/Expo/Vite; `no-restricted-globals` for 17 Node/browser globals) |
| `vitest.config.ts`                  | `environment: 'node'`, `include: packages/*/src/**/*.test.ts`, `passWithNoTests: false`                                                                                                                                                 |
| `pnpm-workspace.yaml`               | `packages: [packages/*, apps/*]`, `nodeLinker: hoisted`, `engineStrict: true`, `saveExact: true`, `onlyBuiltDependencies: []`                                                                                                           |

### Effective policy — two independent observations

Ambient run:

| Command                                                   | Exit | Observed                                                                       |
| --------------------------------------------------------- | ---- | ------------------------------------------------------------------------------ |
| `corepack pnpm config get node-linker`                    | 0    | `hoisted`                                                                      |
| `corepack pnpm config get engine-strict`                  | 0    | `true`                                                                         |
| `corepack pnpm config get save-exact`                     | 0    | `true`                                                                         |
| `corepack pnpm config get --json only-built-dependencies` | 0    | `[]`                                                                           |
| `node_modules/.modules.yaml` (after fresh install)        | 0    | `nodeLinker=hoisted`, `ignoredBuilds=["esbuild@0.28.2"]`, `hoistPattern=["*"]` |

Because ambient configuration was not proven empty (see the `.npmrc` note), the policy was
re-proved under a scrubbed environment: `env -i` with OS-essential variables only, plus
`NPM_CONFIG_USERCONFIG=<temp>/user.rc` and `--config.globalconfig=<temp>/global.rc`, both
**zero-byte** files in `%TEMP%\pi-row1-iso` (outside the checkout).

| Isolated check                                               | Exit | Observed                                                            |
| ------------------------------------------------------------ | ---- | ------------------------------------------------------------------- |
| `node -v` / `corepack --version` / `corepack pnpm --version` | 0    | `v24.22.2` / `0.36.0` / `10.34.9`                                   |
| `pnpm config get userconfig`                                 | 0    | `...\pi-row1-iso\user.rc`                                           |
| `pnpm --config.globalconfig=... config get globalconfig`     | 0    | `...\pi-row1-iso\global.rc`                                         |
| `pnpm config get node-linker`                                | 0    | `hoisted`                                                           |
| `pnpm config get engine-strict`                              | 0    | `true`                                                              |
| `pnpm config get save-exact`                                 | 0    | `true`                                                              |
| `pnpm config get --json only-built-dependencies`             | 0    | `[]`                                                                |
| `pnpm config get registry`                                   | 0    | `https://registry.npmjs.org/` (documented unauthenticated registry) |

`.npmrc` note (recorded, **not retried**): the harness read policy refuses any `**/.npmrc` path
as sensitive. That refusal occurred once while listing repository names and was not bypassed.
It is **incidental**: it says nothing about which ambient settings earlier runs consulted, and
the isolated zero-byte user/global config above is the real evidence. No `.npmrc` was created,
read or bypassed; `git ls-files | grep -c npmrc` = `0`.

## 3. Fresh frozen install and lifecycle outcomes

Both installs removed `node_modules` and `packages/core/dist` first (genuine clean install, not a
no-op). The pnpm content-addressed store was warm, so packages were **reused, not re-downloaded**.

| Command (cwd = checkout)                                                                | Exit | Decisive output                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rm -rf node_modules packages/core/dist` then `corepack pnpm install --frozen-lockfile` | 0    | `Scope: all 2 workspace projects`; `Lockfile is up to date, resolution step is skipped`; `Packages: +128`; `Ignored build scripts: esbuild@0.28.2.`; `Done in 1.6s using pnpm v10.34.9`; `reused 128, downloaded 0` |
| same, under scrubbed env + disposable `user.rc`/`global.rc`                             | 0    | identical: `Lockfile is up to date`; `Packages: +128`; `Ignored build scripts: esbuild@0.28.2.`; `Done in 1.7s using pnpm v10.34.9`                                                                                 |

- `sha256sum pnpm-lock.yaml` before **and** after both installs:
  `b80812283006a5b796713b8c26b0a6b3141b13e9baa40a91dcec5e48667c1a8e` — **unchanged**.
- Lifecycle: `esbuild@0.28.2` is the only dependency with a build script; it was **ignored**
  by the empty staged `onlyBuiltDependencies` allowlist on every run
  (`ignoredBuilds=["esbuild@0.28.2"]`). No lifecycle exception was granted, needed or pending.
- `node_modules` root entries: `97`.

## 4. Clean emit

| Check                                                                                        | Exit | Observed                                                             |
| -------------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------- |
| `corepack pnpm build`                                                                        | 0    | `node tooling/clean.mjs && tsc -p packages/core/tsconfig.build.json` |
| `dist` inventory                                                                             | 0    | 108 files = 27 modules × (`.js`, `.js.map`, `.d.ts`, `.d.ts.map`)    |
| stale-output probe: `touch dist/__stale_probe__` then `corepack pnpm build`                  | 0    | sentinel **removed**; `dist` back to 108 files                       |
| test residue in `dist` (`find dist -name '*test*'`)                                          | 0    | `count=0`                                                            |
| `portable-globals` emit (`ls dist/portable-globals*`)                                        | 2    | `No such file or directory` (ambient `.d.ts` inputs are not emitted) |
| CommonJS markers `grep -rn -E 'require\(\|module\.exports\|exports\.' dist --include='*.js'` | 1    | `matches=0` — emit is pure ESM                                       |

## 5. Fresh checks (default environment, then repeated under the scrubbed environment)

| Command                      | Ambient exit | Isolated exit | Observed                                                                   |
| ---------------------------- | ------------ | ------------- | -------------------------------------------------------------------------- |
| `corepack pnpm lint`         | 0            | 0             | clean rebuild + `eslint .` silent (no findings)                            |
| `corepack pnpm typecheck`    | 0            | 0             | build emit, then source `--noEmit`, then test `--noEmit` all clean         |
| `corepack pnpm test`         | 0            | 0             | Vitest 5.1.2, `13 passed (13)` files, `248 passed (248)` tests, ~0.9–1.0 s |
| `corepack pnpm build`        | 0            | 0             | see §4                                                                     |
| `corepack pnpm format:check` | **1**        | not run       | see divergence D3                                                          |

Core stays ES-only in source, tests and emit: no DOM/Node ambient types (proved by §6), no
`node:`/React/RN/Expo/Vite imports in non-test product source (only `zod` plus relative
`.js`/JSON test-fixture imports), and no CommonJS markers in `dist`.

## 6. Disposable negatives (probes created, exercised, deleted)

Four probe files were written under `packages/core/src/` (`__probe_node_ambient.ts`,
`__probe_browser_ambient.ts`, `__probe_restricted_imports.ts`, `__probe_globals_full.ts`), then
deleted. Final `find . -name '__probe_*' -not -path './node_modules/*' | wc -l` = `0`, `dist`
probe residue `0`, and `lint`/`typecheck`/`test` were re-run green afterwards.

| Negative                              | Command                                                                        | Exit      | Decisive output                                                                                                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node ambient types                    | `./node_modules/.bin/tsc -p packages/core/tsconfig.build.json --noEmit`        | 2         | `TS2591 Cannot find name 'process'`, `TS2591 Cannot find name 'Buffer'`, `TS2503 Cannot find namespace 'NodeJS'`                                                                                  |
| Browser ambient types                 | same                                                                           | 2         | `TS2584 Cannot find name 'document'`, `TS2304 'window'`, `TS2304 'fetch'`, `TS2304 'localStorage'`, `TS2304 'sessionStorage'`                                                                     |
| Restricted imports (TS)               | `./node_modules/.bin/tsc -p packages/core/tsconfig.json --noEmit`              | 2         | `TS2591 Cannot find name 'node:fs'`, `TS2591 'path'`, `TS2307 Cannot find module 'react'` — identical to the build-config run (11 errors in both)                                                 |
| Additional Node/browser globals (TS)  | `tsc -p packages/core/tsconfig.build.json --noEmit` with the 4th probe present | 2         | `21` total `error TS` lines; `TS2304 global/__dirname/__filename/navigator/location/XMLHttpRequest/WebSocket/EventSource`, `TS2591 require/module`                                                |
| Restricted globals + imports (ESLint) | `./node_modules/.bin/eslint <3 probes>`                                        | 1         | `10 problems (10 errors, 0 warnings)`, all `no-restricted-globals` / `no-restricted-imports`                                                                                                      |
| Full 17-global list (ESLint)          | `./node_modules/.bin/eslint packages/core/src/__probe_globals_full.ts`         | 1         | `Unexpected use of 'global'`, `'__dirname'`, `'__filename'`, `'require'`, `'module'`, `'navigator'`, `'location'`, `'XMLHttpRequest'`, `'WebSocket'`, `'EventSource'` — `10 problems (10 errors)` |
| Post-cleanup re-check                 | `corepack pnpm lint` / `typecheck` / `test`                                    | 0 / 0 / 0 | `13 passed`, `248 passed` again                                                                                                                                                                   |

Both enforcement layers bite independently: TypeScript because `types: []` + `lib: ["ES2022"]`
leave no ambient Node/DOM surface, ESLint because the flat config's purity block names the
imports and globals. These negatives prove configuration behaviour only; **Node URL tests do not
prove Hermes/device behaviour.**

## 7. Fresh vs historical divergence, and open items

| #   | Historical (`F0-step-1-evidence.md`)                                                  | Fresh observation                                                                                                                                          | Meaning                                                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | untracked = `docs/acceptance/F0-step-1-evidence.md` only; unstaged = 2 scaffold files | untracked = 94 paths (`fixtures/`, `packages/core/src/{contracts,pi,security}`); unstaged = 3 scaffold files (adds `index.ts` re-exports)                  | Later-step work now exists in the worktree. It is input only; still unaccepted and still untracked.                                                                                                    |
| D2  | `dist` = 4 files; `test` = 1 file / 2 tests                                           | `dist` = 108 files (27 modules); `test` = 13 files / 248 tests                                                                                             | Same commands, larger present source. Both rows agree the suite is green.                                                                                                                              |
| D3  | `format:check` exit `0`                                                               | `format:check` exit **1**: `fixtures/pi/models.json`, `fixtures/pi/profile-agents.md`, `fixtures/pi/prompt-template.md`, `packages/core/src/pi/session.ts` | All four are untracked files owned by Steps 3 and 5. Row 1 did **not** reformat them (that would edit other rows' deliverables). **Prettier is currently red; the owning rows must fix it before H1.** |
| D4  | `types: []` already added, `portable-globals` narrowed, `index.ts` marker-only        | Worktree has all three; the **index** blobs for them are older                                                                                             | Parent must stage worktree versions at H1; H1 candidate must contain `types: []`.                                                                                                                      |
| D5  | Isolated install with disposable config recorded                                      | Repeated fresh in this row (zero-byte `user.rc`/`global.rc`, scrubbed env)                                                                                 | Staged workspace policy governs under empty user/global config.                                                                                                                                        |
| D6  | `.npmrc` read refused                                                                 | Refused again, once, not retried                                                                                                                           | Incidental; no bypass, no project `.npmrc` added.                                                                                                                                                      |

Not verified / not claimed:

- No Hermes, device, browser-runtime or real-provider evidence; no URL/consent behaviour claimed.
- No H2 disposition, H1 tree/commit, H3 licence/CI, hosted CI, or Director acceptance.
- No later F0 step artefacts: no `src/test-support/`, no `apps/*` shells, no `scripts/check-*`,
  no capability matrix, no threat model — those rows own them.
- Ambient package-manager configuration was **not** proven empty by this row; the scrubbed run
  supplies the positive evidence instead.
- `format:check` is red on later-step untracked files (D3) and was not fixed here.

## 8. Files this row touched

- `docs/acceptance/F0-step-1-fresh-evidence-row1.md` — this new file (only product path written).
- No other file was edited. `packages/core/tsconfig.build.json` already contained `"types": []`
  in the worktree, so no edit was needed; it was verified, not changed.
- `node_modules/` and `packages/core/dist/` were rebuilt (both ignored); the disposable probes
  and the `%TEMP%\pi-row1-iso` config directory were deleted.
- Index/history untouched: `git status --porcelain` is identical in shape to the pre-row state
  plus this one untracked evidence file.
