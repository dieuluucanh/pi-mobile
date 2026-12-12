# ADR 0001: Pinned toolchain, hoisted workspace and guard scripts

- **Status:** Accepted
- **Date:** 2026-12-12
- **Owners:** Repository tooling (root `package.json`, `pnpm-workspace.yaml`, `.nvmrc`, `tooling/`)
- **Related:** `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.nvmrc`, `CONTRIBUTING.md`,
  `docs/architecture.md`

## Context

Pi-Mobile is a pnpm workspace with an Expo mobile shell, a Vite web shell and a pure TypeScript
core. Two things must be reproducible for everyone who builds it: the toolchain that resolves and
installs dependencies, and the way child processes started by checks are cleaned up. Floating
versions, an implicit project config file or a dependency that runs install-time code would each
make an install depend on the machine instead of the lockfile. A check that leaves a child process
or a timer behind would make a "pass" depend on the process exiting by luck.

## Decision

1. **Node 24 is the runtime.** `.nvmrc` pins `24.22.2` and the root `engines.node` is
   `>=24.0.0 <25.0.0`. Node 24 provides the builtins the tooling relies on (including
   `node:sqlite` for tests in F1), so no compatibility shim is needed and no other major is
   supported.
2. **Corepack owns the package-manager binary.** `corepack pnpm ...` is the only invocation form in
   documentation and checks; a globally installed pnpm of another version is never used.
3. **The pnpm version is an exact pin.** `packageManager` is `pnpm@10.34.9` and
   `engines.pnpm` is `>=10.0.0 <11.0.0`. The lockfile is committed and every install is
   `--frozen-lockfile`; a lockfile change is a reviewed change, never a side effect of running a
   command.
4. **The workspace linker is `hoisted`.** `pnpm-workspace.yaml` sets `nodeLinker: hoisted`.
   Expo and Metro expect a conventional `node_modules` layout and do not reliably follow pnpm's
   symlinked store layout, so the hoisted linker is the supported configuration for this
   workspace. It is a packaging decision only: it does not grant a dependency any new runtime
   authority.
5. **`engineStrict` and `saveExact` are on.** `engineStrict: true` turns a wrong Node/pnpm into an
   install failure instead of a warning, and `saveExact: true` keeps every added dependency at an
   exact version. Floating ranges (`^`, `~`, `latest`) are not accepted.
6. **The lifecycle allowlist is empty.** `onlyBuiltDependencies: []`. No dependency may run an
   install/postinstall script unless a documented need is reviewed and recorded with evidence. An
   unreviewed script is a supply-chain boundary, not a convenience.
7. **A project `.npmrc` is refused.** Workspace policy lives in `pnpm-workspace.yaml`; no `.npmrc`
   is tracked or authored, and none is created or bypassed to change resolution, registry, auth or
   script behaviour. Registry and credential settings belong to the developer's own environment,
   never to the repository.
8. **A clean frozen install is the reproducibility gate.** The acceptance check starts from a clean
   checkout with no `node_modules`, runs `corepack pnpm install --frozen-lockfile`, and requires the
   lockfile to be unchanged afterwards. An install that mutates the lockfile, prompts, or needs a
   network-only resolution step fails the gate.
9. **Spawned process trees are reaped deterministically.** `tooling/process-tree.mjs` runs a child
   with a deadline and, on timeout, terminates the whole process tree (descendants included) and
   confirms teardown before cleanup. Every race timer is cleared when the race settles, so a fast
   child leaves no `Timeout` active resource behind and the probe process exits on its own. The
   probe is `check:process-tree`.
10. **Guards are scripts, and a guard is never weakened to pass.** The guard set is `check:docs`
    (capability-matrix self-test plus byte check), `check:dist` (built output has no test support
    and no forbidden import), `check:purity` (core import rules proven against disposable
    snippets), `check:process-tree` (reaping probe) and `check:expo` (Expo config/export probe),
    with `check:repo`, `check:fixtures` and `check:guards` added in F0. They run offline, they exit
    on their own, and a failure is fixed at the cause rather than by broadening an allowlist,
    skipping a case or deleting a negative control. Guard negatives run against disposable
    repositories and temp directories, never the real index or history.

## Consequences

- A contributor on the wrong Node or pnpm fails at install time with a clear error rather than
  producing a subtly different tree.
- The hoisted layout is larger and less strict about phantom dependencies than pnpm's default
  isolated layout; ESLint and `check:purity` carry the import-boundary enforcement instead of the
  linker.
- Adding a dependency is a reviewed change that touches the lockfile and, if it needs a build
  script, the lifecycle allowlist with recorded evidence.
- The guard scripts are the executable part of the repository rules: `AGENTS.md` states the
  policy and the scripts prove it.

## Alternatives not taken

- **A floating pnpm range or a global pnpm.** Refused: the resolved version would differ per
  machine and the lockfile would stop being the source of truth.
- **pnpm's default isolated linker.** Refused: Expo/Metro resolution breaks without the hoisted
  layout; the trade-off is accepted and covered by import guards.
- **Granting lifecycle scripts per package as needed.** Refused: `onlyBuiltDependencies` stays
  empty until a documented need is approved, so a new script is always a visible review item.
- **A repository `.npmrc` for registry or auth settings.** Refused: it would carry machine or
  credential state into the product and could silently change resolution.
- **Unref'ing timers instead of clearing them.** Refused: an awaited unref'd timer can let the
  event loop drain before the race resolves, which is a silent early exit; clearing a ref'ed timer
  on settle is both correct and leak-free.
- **Manual process killing (`child.kill()` only).** Refused: it leaves descendants alive on
  platforms where the child spawned its own tree.
