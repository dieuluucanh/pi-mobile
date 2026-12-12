# AGENTS.md — working rules for this repository

This is a **product** document. It defines how changes to Pi-Mobile are made, for humans and for any
automated contributor. It is not a runtime configuration file and grants no privileges.

## Product authority

[`DIRECTOR.md`](DIRECTOR.md) is the single product authority: mission, scope, non-goals, stack
decisions and acceptance criteria C1–C10. Every other document defers to it.

- **`DIRECTOR.md` is never edited** by a contributor, a build task or an agent. Its bytes are pinned
  by SHA-256 in [`docs/acceptance/F0.md`](docs/acceptance/F0.md).
- A change that conflicts with `DIRECTOR.md` is out of scope until a human updates it. Do not "fix"
  the authority document to match the code, and do not reinterpret a non-goal as a feature request.
- Product decisions that `DIRECTOR.md` leaves open are recorded in the ADRs under
  [`docs/adr/`](docs/adr/), not invented in code.

## Repository boundaries

- Never commit, stage or copy the private harness roots `.pi/` and `agent/`. They are anchored in
  `.gitignore` and must never enter the index; the repository guard (`check:repo`, once it lands)
  verifies that no such path is tracked. A nested lookalike such as `apps/.pi/x` is ordinary product
  space and must not be silently ignored.
- Do not read private profiles, settings, credentials, session directories, or any user content
  outside this repository. Work from the repository files and public, provenance-recorded sources.
- Do not copy a private file into fixtures, tests, docs or commit messages.

## Commits and staging

Contributors and build tasks produce **worktree changes only**. They do not stage, commit, amend,
reset, stash, revert or push. The repository owner stages reviewed product paths, inspects the index
and makes product commits. This keeps the index and history reviewable and stops generated or
private files from entering a commit.

- Never run a command that rewrites history for convenience.
- Never "clean up" someone else's staged state.
- If a change appears to require a commit to verify, it does not: verify from the worktree.

## Fixtures

- Reviewed sample data lives under `fixtures/`. `fixtures/contracts` and `fixtures/pi` are
  schema/reference material; `fixtures/pi` files that are retained verbatim stay byte-identical to
  their recorded hashes.
- `fixtures/security/` is the **only** place a scanner-positive payload may live. Its files are
  obvious fakes: no real credentials, no real user content, no large payloads.
- A fixture is authorized only through the exact `path` + `rule` + raw-byte SHA-256 entry in the
  reviewed exception table (`fixtures/security/exceptions.json`; it does not exist yet and lands
  with the fixture guard). There is no exemption by extension, basename, directory or prefix. A new
  finding, a changed hash or a missing expected finding is a failure to investigate — never a table
  to pad.
- Adding a fixture means adding its provenance (source, version, redistribution basis, sanitization)
  and, where the scanner matches it, its reviewed exception entry in the same change.

## Guards

The repository's checks are intentionally strict: the guard scripts already wired in `package.json`
(`check:docs`, `check:dist`, `check:purity`, `check:process-tree`, `check:expo`), plus the
repository, fixture and guard-self-check entries (`check:repo`, `check:fixtures`, `check:guards`)
that land later in F0.

- Until `check:repo`, `check:fixtures` and `check:guards` exist, run the checks that do and report the
  missing ones as pending, never as passes (re-verified against the F0 close-out requirements;
  worktree-only and uncommitted).

- A guard failure is never fixed by weakening the guard, broadening an allowlist, skipping a case or
  deleting a negative control. Fix the cause, or stop and report the conflict.
- Guard negatives must run against disposable repositories and disposable temp directories, never
  against the real index or history.
- Generated output (`docs/capability-matrix.md`, build output) is not edited by hand; regenerate and
  verify the checked-in bytes.
- Every check must exit on its own. A script that prints a pass and keeps running is broken.

## Network, dependencies and lifecycle scripts

- **No hidden network.** Tests and checks run offline: no provider calls, no registry calls at test
  time, no telemetry, no background fetches. Network access happens only in an explicit, reviewed
  install/export step, and any local endpoint must be visible in config, not implicit.
- No new dependency without review, and never a floating version. Dependencies are pinned exactly
  and the lockfile is committed; changing it is a reviewed change.
- No install script may run without review: `onlyBuiltDependencies` stays empty unless a documented
  need is approved and recorded.
- Do not create or bypass a project `.npmrc`; workspace policy lives in `pnpm-workspace.yaml`.
- No real secrets or personal data in code, tests, fixtures, examples, logs or commit messages. Never
  print a credential — reference it by its opaque `secretRef` instead.

## Secrets and data

- Provider credentials are opaque references (`sref_…`), entered once or stored encrypted by the
  user's choice. Exports contain no plaintext secrets by default.
- Diagnostics and evidence are redacted. A "temporary" plaintext dump is a defect, not a shortcut.
- Stored data is forward-migrated; a newer, unknown document version is refused closed rather than
  guessed at.

## Stop, don't improvise

Stop and report instead of guessing when:

- a pinned version, hash or toolchain is unavailable;
- a required host operation or a product decision has no recorded answer;
- a check cannot be made to pass without weakening a guard, a refusal or a test;
- a file you would need to read lies outside the repository or is private.

A blocked, honestly reported task is acceptable. An improvised bypass is not.
