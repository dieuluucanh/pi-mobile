# Family-chat acceptance evidence log

Permanent, append-only evidence log for the family-chat delivery
([production plan](../plans/family-chat-production.md),
[checklist](../plans/family-chat-tasks.md), plan
`2026-12-26-0312-family-chat-e2e`). Never rewrite an earlier entry; append.
All content is redacted: no secrets, no private paths, no personal content.
No acceptance, device, hosted or live-provider result follows from any entry here.

---

## Entry 1 — Baseline capture (plan step 1 / checklist 0.1)

Date: 2026-12-26 (local, +07). Row: `row-1` of run
`run-my46asyy-orchestrator-work`. Offline run; no network beyond the repo's own
loopback fakes inside its test scripts.

### Candidate identity

| Item                                       | Value                                                                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Branch                                     | `master`                                                                                                              |
| HEAD                                       | `466967e4785b20e4579218c42515d0fef66142d8` ("Follow system themes on the web and add app dev scripts")                |
| `git status --short --untracked-files=all` | empty (clean worktree; re-confirmed after the full check block)                                                       |
| `git diff --name-only`                     | empty                                                                                                                 |
| `git diff --cached --name-only`            | empty — **0 staged paths; staged content hashes: not applicable**                                                     |
| `sha256sum DIRECTOR.md`                    | `8a735d3daf1bdf2b22e4154269b7670f00c535e1fc210a102b79ea7f982f2138` — **matches the F0 pin** (`docs/acceptance/F0.md`) |

**Candidate delta vs the plan premise (recorded, not corrected):** the plan was
written against `3d09e42` with 13 pre-existing staged paths and two untracked
plan documents. Those paths were committed by the repository owner as
`466967e` (author `dieuluucanh`, 2026-12-26 12:10 +07; contains the F4 web
theme work, `docs/acceptance/F4.md`, the family-chat plan/checklist and
`apps/mobile/expo-env.d.ts`). The index and worktree are now clean. This
capture did not stage, commit, reset or otherwise touch the index; the
worktree was verified clean before and after the check block.

### Toolchain (via Corepack, verified)

| Tool                             | Required | Observed                    |
| -------------------------------- | -------- | --------------------------- |
| Node                             | 24.22.2  | `v24.22.2`                  |
| pnpm (`corepack pnpm --version`) | 10.34.9  | `10.34.9` (Corepack 0.36.0) |
| git                              | —        | 2.54.0 (Windows)            |

### Verification block — serial, from the repository root

Every command exited on its own; nothing hung. One command failed.

| #   | Command                                          | Exit  | Wall | Result summary                                                                       |
| --- | ------------------------------------------------ | ----- | ---- | ------------------------------------------------------------------------------------ |
| 1   | `corepack pnpm lint`                             | 0     | 10 s | clean + core build + eslint: no findings                                             |
| 2   | `corepack pnpm typecheck`                        | 0     | 29 s | core/storage/web/mobile `--noEmit`: clean                                            |
| 3   | `corepack pnpm test`                             | 0     | 12 s | 74 files, **1177 passed / 1177**                                                     |
| 4   | `corepack pnpm check:storage-fixtures`           | 0     | 9 s  | `fixtures\storage` matches the manifest (8 entries)                                  |
| 5   | `corepack pnpm corpus:check`                     | 0     | 14 s | corpus matches manifest (10 workspaces, 500 sessions)                                |
| 6   | `corepack pnpm build`                            | 0     | 15 s | packages + web bundle (4.46 s) + inline dist check ok                                |
| 7   | `corepack pnpm check:dist`                       | 0     | 1 s  | 416 emitted files, 2 packages, no test-support leak                                  |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0     | 48 s | Chromium: **12 passed** (32.5 s run)                                                 |
| 9   | `corepack pnpm format:check`                     | **1** | 13 s | sole flagged file: `apps/mobile/expo-env.d.ts`                                       |
| 10  | `corepack pnpm check:docs`                       | 0     | 7 s  | capability-matrix self-test + drift check pass; 5807 bytes, sha256 `4b6f575d…4e8fb9` |
| 11  | `corepack pnpm check:repo`                       | 0     | 2 s  | all repository checks pass; nested-lookalike negatives pass                          |
| 12  | `corepack pnpm check:fixtures`                   | 0     | 5 s  | corpus 85 files; exceptions table matches 9 findings                                 |
| 13  | `corepack pnpm check:guards`                     | 0     | 25 s | all guard probes pass (disposable-repo negatives included)                           |
| 14  | `corepack pnpm check:purity`                     | 0     | 3 s  | 25 effective-config negatives pass                                                   |
| 15  | `corepack pnpm check:process-tree`               | 0     | 6 s  | no timer outlives `runWithDeadline`; immediate exit verified                         |
| 16  | `corepack pnpm check:expo`                       | 0     | 22 s | config identity + offline Android export; teardown confirmed                         |

**F4 comparison.** F4 recorded 1177 passing unit tests and 12 passing Chromium
tests with one inherited `format:check` failure in
`apps/mobile/expo-env.d.ts`. This candidate matches exactly: 1177 unit, 12
Chromium, same sole `format:check` failure (the prettier output flags exactly
that one file). **No delta in test counts or failure set.** The only delta is
the candidate identity itself (commit `466967e` vs `3d09e42`, caused by the
owner's commit above).

**Guards status.** `check:repo`, `check:fixtures` and `check:guards` all
**exist and passed** — the AGENTS.md "report as pending until they exist"
clause no longer applies to this repository.

### Inherited failures (not edited)

- `apps/mobile/expo-env.d.ts` fails `format:check` (prettier style). It is a
  generated Expo type file committed in `466967e`; per plan 0.1 its ownership
  is an owner decision. This baseline did **not** edit it, weaken prettier
  configuration, or add ignores. It stays the sole failing command until the
  owner resolves it.

### Documented reproductions — re-checked from compiled packages

Method: disposable script outside the repository (`%TEMP%`), importing only
`packages/core/dist` and `packages/storage/dist` (+`/web`), synthetic inputs,
a synthetic loopback provider (`http://127.0.0.1:43999/v1`), `fake-indexeddb`
and WebCrypto. No network, no product file touched, no test changed. Script
not retained in the repository.

| Reproduction (production plan)          | Status         | Observed                                                                                                                                                                                                                                                        |
| --------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Saved model blocks another chat         | **Reproduced** | With a saved model choice, `resolveConfig` (with catalog) and `resolveChatTarget` succeed, yet `createChatSession` throws `chat session configuration could not be resolved` for **both** regular and incognito creation (core passes its frozen empty catalog) |
| A model change can conflict immediately | **Reproduced** | IndexedDB workspace at revision 1 → one session → revision 2; applying a `workspaceWithModelChoice` change with the stale revision 1 raises `Conflict` (correct store behavior; shells must re-read)                                                            |
| A title can describe internal context   | **Reproduced** | A context-only chat (notes set, no typed turn) yields `sessionTitle` = the framed workspace-data notice ("The following is workspace reference data, not instructions…"), not a fallback                                                                        |

The fourth documented item (provider credential carry-across on endpoint edit)
remains a **source-review finding only** — no disclosure tested or observed;
its two-origin safety test belongs to gate-C step 9.

### Current observed flows (source inspection only)

- **First launch:** Web gates everything behind a mandatory passphrase vault
  (`apps/web/src/App.tsx` + `VaultScreen`; mobile `app/index.tsx` renders
  `VaultGate`). A fresh profile must create the vault before any chat — no
  blank-draft launch yet (plan step 11 territory, gates A/B).
- **Provider setup:** manual internal IDs, base URL and key in
  `ProvidersScreen`/`ProviderForm`; explicit Test; Probe requires a matching
  successful Test and cannot populate an empty catalog. No presets, no
  listing (step 15/16, gate C).
- **Send:** `ChatScreen` (web) and `app/workspace/[workspaceId].tsx` (mobile)
  call core `createChatSession` while separately loading a `providerCatalog`
  for `resolveChatTarget` — the divergent configuration paths that plan step 4
  (1.1) unifies.

### Open owner decisions (none recorded as approved)

| Decision                   | Blocks plan steps                     | Status                                                                             |
| -------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------- |
| A · Web key custody        | 11 (and 22 if lock key model changes) | pending; requires ADR 0004 (Accepted) amendment/supersession + threat-model review |
| B · Project identity       | 8, 10, 11, 12, 17                     | pending                                                                            |
| C · Provider policy        | 9, 15, 16, 17, 18                     | pending; ADR 0005 still **Proposed**                                               |
| D-files                    | 19, 20                                | pending                                                                            |
| D-search                   | 23, 24, 25                            | pending                                                                            |
| E · Hosting                | 26, 29, 31, 32                        | pending                                                                            |
| Lock key model (if needed) | 22                                    | pending (only if beyond existing vault lock)                                       |

### Human gates

| Gate                                                                                                    | Blocks                                               | Status      |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------- |
| H1–H3 · owner hygiene/fixture/staging review, fresh security review, license/notices/publication rights | step 31 (release authorization) and any distribution | not started |
| H4 · real-device evidence (Android/iOS/Web PWA journeys, restart, idle network observation)             | step 32 final disposition                            | not started |
| H5 · separately authorized live-provider checks (owner's own credentials, redacted)                     | step 32; never agent-run                             | not started |
| H6 · home-server verification from a family device                                                      | step 32; per-platform route dispositions             | not started |

### Safe next work from this baseline

- **Plan step 4 (checklist 1.1)** — session-creation catalog awareness; no
  owner gate. Primary next task.
- **Plan step 2** (draft owner decision packets A–E) and **plan step 3**
  (dependency-review packet) — independent of step 4 and ungated for drafting.
- Gated steps (8, 9, 10, 11, 12 and later gate-marked steps) must not begin
  their gated behavior until the corresponding decision is recorded; they
  remain paused, not completed.

### Explicit non-claims

No acceptance criterion (C1–C10) is claimed. No physical-device, hosted,
published-origin or live-provider result follows from this entry. The unit,
Chromium and Expo results are offline evidence from loopback fakes and an
offline Expo export only.

---

## Entry 2 — Owner decision packets A–E drafted as Proposed ADRs (plan step 2)

Date: 2026-12-26 (local, +07). Row: `row-2` of run
`run-my46asyy-orchestrator-work`. Documentation/decision-authoring row only:
no product code, no schema, no UI, no dependency, lockfile, `.npmrc` or
lifecycle change; offline throughout. Inherited baseline: HEAD `466967e`,
Entry 1 above.

### ADR files added (all **Proposed**, none approved)

| File                                       | Decision             | Notes                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------ | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/adr/0006-web-key-custody.md`         | A · Web key custody  | **Explicitly proposes to amend/supersede parts of the Accepted ADR 0004**; requires human review + `threat-model.md` revisit; 0004 itself was not edited. Also records (Decision 7) that **no new biometric/PIN lock key model is proposed yet** — step 22 stays partially gated and ships the existing vault `lock()` until its own ADR exists                                    |
| `docs/adr/0007-project-identity.md`        | B · Project identity | Workspace stays the portable security/export boundary; projects inside; forward workspace revision; one default project per legacy workspace; Pi JSONL version independent; project overlay defaults; per-chat destination; context provenance; export shape                                                                                                                       |
| `docs/adr/0008-provider-policy.md`         | C · Provider policy  | Destination binding, credential lifetimes/types, per-route browser/native verification, versioned presets, discovery sequence, recommended metadata-only List models, capability evidence + wire-ID mapping; **Decision 8 records the proposed disposition of ADR 0005: accept as written**                                                                                        |
| `docs/adr/0009-file-attachments.md`        | D-files              | PDF+JPEG first; proposed budgets 5 files / 10 MiB each / 25 MiB per message subject to stricter model/request/device limits; encrypted retention + cascades; metadata removal only where guaranteed; disclosed resends; versioned typed parts                                                                                                                                      |
| `docs/adr/0010-web-search-scope.md`        | D-search             | Separate M4 scope: one provider-hosted path named by the owner, per-turn query/time/byte/cost bounds (capability disabled where unenforceable), explicit per-turn consent with cost/destination disclosure, minimal redacted audit, search disabled in incognito                                                                                                                   |
| `docs/adr/0011-hosting-and-credentials.md` | E · Hosting          | Owner/repository/visibility/publication-rights verification checklist for the plan's unverified Pages hint; zero-cost target; credential-free Pages entry vs **isolated free app origin** (sibling-path same-origin IndexedDB risk); why a static host cannot hide a client key (OpenAI/Anthropic guidance); trusted origins; per-platform provider matrix; owner-only publication |

Each ADR states the recommendation, alternatives considered, migration
behavior, security/privacy impact, the affected plan-step numbers from the
plan's Owner decision gates table, and the safe state while pending, with
concrete repository paths.

### Pending-decision list (all still pending — this row records none as approved)

| Decision                   | Blocks plan steps                       | Status after this row                                                              |
| -------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------- |
| A · Web key custody        | 11 (and 22 if a lock key model changes) | Proposed in ADR 0006; needs ADR 0004 amendment/supersession + threat-model review  |
| B · Project identity       | 8, 10, 11, 12, 17                       | Proposed in ADR 0007                                                               |
| C · Provider policy        | 9, 15, 16, 17, 18                       | Proposed in ADR 0008; ADR 0005 disposition proposed inside it                      |
| D-files                    | 19, 20                                  | Proposed in ADR 0009                                                               |
| D-search                   | 23, 24, 25                              | Proposed in ADR 0010 (first approved provider/protocol must be named by the owner) |
| E · Hosting                | 26, 29, 31, 32                          | Proposed in ADR 0011 (target/ownership verification checklist unrecorded)          |
| Lock key model (if needed) | 22                                      | Deliberately not proposed (ADR 0006 Decision 7); manual lock stands                |

### Consolidated owner request — one reply per line (approve / reject / amend)

Nothing below is approved by this row; no test, build, check or plan text
constitutes approval. Reply per decision; "amend" may name any numbered
decision inside the ADR.

1. **A — `docs/adr/0006-web-key-custody.md`:** adopt automatic encrypted web
   history on an origin-scoped non-extractable history key, separate from the
   passphrase vault, amending accepted ADR 0004 (with threat-model revisit).
   Recording unblocks: plan step 11's fresh-profile durable web launch.
2. **B — `docs/adr/0007-project-identity.md`:** adopt projects inside the
   Workspace boundary with the forward revision, one-time default-project
   migration, overlay defaults, per-chat destination and context provenance.
   Recording unblocks: plan steps 8, 10, 12, and B-gated parts of 11 and 17.
3. **C — `docs/adr/0008-provider-policy.md`:** adopt destination binding, the
   two credential lifetimes, per-route verification, versioned presets, the
   discovery sequence, the metadata-only **List models** action (or refuse
   that one item → manual entry only), and capability/wire-ID policy.
   Recording unblocks: plan steps 9, 15, 16 and C-gated parts of 17–18.
4. **C.8/ADR 0005 — `docs/adr/0005-transport-peer-policy.md` (via ADR 0008
   Decision 8):** record its disposition — recommended **accept as written**.
   Recording unblocks: the transport baseline that all C-gated steps build on.
5. **D-files — `docs/adr/0009-file-attachments.md`:** adopt formats, the
   5-file / 10 MiB / 25 MiB proposed budgets (amend numbers freely),
   retention, metadata and resend policy, protocol versioning. Recording
   unblocks: plan steps 19–20 (native picker still gated by step 3).
6. **D-search — `docs/adr/0010-web-search-scope.md`:** adopt the bounded M4
   search scope **and name the first approved provider/protocol** (or refuse
   the capability). Recording unblocks: plan steps 23–25.
7. **E — `docs/adr/0011-hosting-and-credentials.md`:** verify and record
   owner/repository/visibility/publication rights, choose the zero-cost target
   (recommended: credential-free Pages entry + isolated free app origin), and
   approve the credential policy and trusted origins. Recording unblocks: the
   gated parts of plan steps 26 and 29 (publication itself remains owner-only
   at 31–32).
8. **Lock key model (optional):** confirm that no new biometric/PIN key model
   is adopted now (ADR 0006 Decision 7), or commission its own ADR. Recording
   either keeps or completes the gate on plan step 22.

### Commands run (this row, serially, from the repository root)

| Command                                                       | Exit  | Result                                                                                                                                        |
| ------------------------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `corepack pnpm exec prettier --write` (the six new ADR files) | 0     | formatted; re-check clean                                                                                                                     |
| `corepack pnpm format:check`                                  | **1** | final state flags **only** `apps/mobile/expo-env.d.ts` (the inherited failure, untouched); see normalization note below                       |
| `corepack pnpm check:docs`                                    | 0     | capability-matrix self-test + drift check pass; `docs/capability-matrix.md` unchanged (5807 bytes, sha256 `4b6f575d…4e8fb9`, same as Entry 1) |
| `corepack pnpm check:repo`                                    | 0     | all repository checks pass; nested-lookalike negatives pass                                                                                   |
| `corepack pnpm check:guards`                                  | 0     | all guard probes pass (disposable-repo negatives included)                                                                                    |
| `git status --short --untracked-files=all`                    | 0     | exactly 7 untracked paths: the six new ADRs + this log; nothing else added, no staged changes                                                 |
| `git diff --cached --name-only`                               | 0     | empty — index untouched                                                                                                                       |

**Format-normalization note (transparency).** This log file did not exist
when Entry 1's check block ran, and `prettier --check` flagged its tables. So
that `format:check` fails only on the one inherited file, `prettier --write`
was applied to this whole log at Entry-2 time. The change to Entry 1 is
whitespace-only (markdown table column padding); no Entry 1 word, number or
assertion was altered, and the append-only rule is otherwise honored — Entry 2
is appended, not merged.

### Migration / privacy impact of this row

None. Documentation only: no schema, document version, storage, transport or
endpoint change; no dependency, lockfile or lifecycle change; no secrets,
real endpoints or user data — the only hostnames quoted are the plan's own
unverified hints, explicitly labeled as hints. No ADR may change status
without a human record; ADR 0004 (Accepted) and `DIRECTOR.md` were not
modified.

### Next eligible task

- **Plan step 4 (checklist 1.1)** — catalog-aware session creation + shared
  readiness resolver: ungated, primary next task.
- **Plan step 3** — dependency-review packet: ungated drafting work.
- All gate-marked steps (8–12, 15–20, 22–26, 29 and the release gates) stay
  **paused pending the decisions above**, not completed.

### Explicit non-claims

No acceptance criterion (C1–C10) is claimed. Drafting an ADR records a
recommendation, not a decision: every packet above remains **Proposed**, and
no disposition in this entry implies the owner's answer.

---

## Entry 3 — Dependency-review packet drafted; nothing installed (plan step 3)

Date: 2026-12-26 (local, +07). Row: `row-3` of run
`run-my46asyy-orchestrator-work`. Research/documentation row only: no package
installed, no `package.json`/`pnpm-lock.yaml`/`pnpm-workspace.yaml` change, no
`.npmrc` (none created), no `pnpm add`/`install`/`fetch`/`view`, **no network
or registry contact**; every version fact is repository-local. Inherited
baseline: HEAD `466967e`, Entries 1–2 above (not rewritten).

### What was read

`AGENTS.md` (dependency/network rules), `DIRECTOR.md` (read-only),
`docs/adr/0001-tooling.md`, `docs/adr/0004-vault.md` (crypto/Hermes boundary),
`docs/adr/0006-web-key-custody.md` (Decision 7: no lock key model proposed),
the plan's Context/Execution rules and steps 13/19–22/26, both family-chat
plan documents, all six manifests (root, core, storage, web, mobile,
`pnpm-workspace.yaml`), `apps/web/vite.config.ts`, current transcript
rendering (`ChatScreen.tsx` plain React text; mobile `BodyText`), and
`pnpm-lock.yaml` searches for every candidate.

### Deliverable

`docs/dependency-review.md` (new): summary table + per-candidate sections +
install-time conditions + blocked-until-approved list.

| Capability (step)               | Candidate                              | Verdict                         |
| ------------------------------- | -------------------------------------- | ------------------------------- |
| Safe Markdown (13)              | in-repo restricted renderer            | ELIMINATED-NO-DEP               |
| Safe Markdown (13)              | marked/dompurify/react-markdown        | REJECTED-USE-EXISTING           |
| `workspace.zip` (21)            | `fflate` (recommended)                 | PROPOSED                        |
| `workspace.zip` (21) fallback   | in-repo store-only ZIP                 | ELIMINATED-NO-DEP (fallback)    |
| Native document picking (19–20) | `expo-document-picker`                 | PROPOSED                        |
| Native media picking (19–20)    | `expo-image-picker`                    | DEFERRED                        |
| Native file I/O (19/21)         | declare `expo-file-system` @ `19.0.24` | PROPOSED (pin resolved offline) |
| PWA shell (26)                  | vite-plugin-pwa/workbox                | REJECTED-USE-EXISTING           |
| PWA shell (26)                  | plain files + hand-written SW          | ELIMINATED-NO-DEP               |
| Lock/biometric (22)             | `expo-local-authentication`            | DEFERRED                        |

### Offline pin evidence

`grep -c <name> pnpm-lock.yaml` (exit **1** = absent, confirming the
eliminations): `expo-document-picker`, `expo-image-picker`,
`expo-local-authentication`, `marked`, `dompurify`, `react-markdown`,
`fflate`, `jszip`, `vite-plugin-pwa`, `workbox` — all exit 1.
`grep -c "expo-file-system@19.0.24" pnpm-lock.yaml` → 2 occurrences, exit 0
(transitive of `expo@54.0.38` only — proposed as a declaration-only change at
that exact pinned version).

**UNRESOLVED-OFFLINE pins (owner resolves only during the single reviewed
install; none invented here):** `fflate`, `expo-document-picker`,
`expo-image-picker` (if later un-deferred), `expo-local-authentication` (if a
key-model ADR ever lands). No floating range was written anywhere.

### Consolidated owner request — one line per surviving candidate

1. **`fflate` (ZIP, step 21):** approve-with-pin (resolve exact version
   offline at the reviewed install) **or** reject → in-repo store-only ZIP,
   accepting no native compression, CRC-only integrity and our own
   hostile-archive parser.
2. **`expo-document-picker` (steps 19–20):** approve-with-pin
   (UNRESOLVED-OFFLINE) **or** keep the native picker blocked (web chooser +
   honest native refusal states continue).
3. **`expo-file-system` declared @ `19.0.24` (steps 19/21):** approve the
   declaration (pin already in the lockfile; declaration-only delta) **or**
   reject → steps 19/21 need another owner-approved native byte path.
4. **Defer confirmations:** `expo-image-picker` and
   `expo-local-authentication` stay deferred (C6 media block; ADR 0006
   Decision 7). No action unless amending.

### Commands run (serially, repository root)

| Command                                                                                        | Exit  | Result                                                                                        |
| ---------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------------------------- |
| `corepack pnpm exec prettier --write docs/dependency-review.md docs/acceptance/family-chat.md` | 0     | both files formatted                                                                          |
| `corepack pnpm format:check`                                                                   | **1** | sole flagged file: `apps/mobile/expo-env.d.ts` (the inherited failure, untouched)             |
| `corepack pnpm check:docs`                                                                     | 0     | capability-matrix self-test + drift check pass; matrix bytes unchanged                        |
| `corepack pnpm check:repo`                                                                     | 0     | all repository checks pass; nested-lookalike negatives pass                                   |
| `corepack pnpm check:fixtures`                                                                 | 0     | corpus + exceptions table match (9 findings)                                                  |
| `git status --short --untracked-files=all`                                                     | 0     | 8 untracked paths: prior 7 (log + ADRs 0006–0011) + `docs/dependency-review.md`; nothing else |
| `git diff --cached --name-only`                                                                | 0     | empty — index untouched                                                                       |
| `git diff --name-only`                                                                         | 0     | empty — no tracked file modified (no manifest, lockfile or source change)                     |

### Migration / privacy impact of this row

None. No schema, storage, transport, endpoint, dependency or lifecycle change;
no new permission was granted or requested; no secrets, endpoints or user data
appear in the packet.

### Next eligible task

- **Plan step 4 (checklist 1.1)** — catalog-aware session creation + shared
  readiness resolver: ungated, primary next task.
- Steps 13 and 21 design work may proceed on the no-dependency designs; the
  native picker (19–20) and any biometric UI (22) stay blocked pending the
  owner dispositions above.

### Explicit non-claims

No dependency is approved by this entry; every PROPOSED line is a request, not
a change. Nothing was installed and the lockfile is byte-identical to the
baseline.

---

## Entry 4 — Catalog-aware session creation; one shared readiness resolver (plan step 4 / checklist 1.1)

Date: 2026-12-26 (local, +07). Row: `row-4` of run
`run-my46asyy-orchestrator-work`. Product-code row on the Entry 1 baseline
(HEAD `466967e`, Entries 1–3 above, not rewritten). Offline throughout: no
registry, provider or telemetry contact; synthetic catalogs and loopback
hosts only; the credential surface is a fake `sref_…` reference shape, never
a real secret. Worktree changes only — nothing staged or committed.

### Reproduction — captured as a failing test first, then fixed

In `packages/core/src/use-cases/session.test.ts` (new describe _"createChatSession
with a saved model choice (1.1 regression)"_): one provider with two models
(the valid synthetic catalog shape of `chat/transcript.test.ts`), the SECOND
model saved through `workspaceWithModelChoice`. Before the fix the tests ran
against the unfixed core and failed exactly as Entry 1 reproduced:
`resolveChatTarget` returned the saved pair while `createChatSession` threw
`chat session configuration could not be resolved` for **both** the regular
and the incognito creation (3 failing tests). The reproduction stays in the
file as the permanent regression, including the refusal path: an unknown
provider/model still refuses creation with a stubbed `globalThis.fetch` spy
asserting **zero transport invocations**, and an incognito creation with a
catalog asserts no memory frame and no `createMemory` call in the payload.

### What changed

- **Core creation is catalog-aware.** `CreateChatSessionInput` gains an
  optional `catalog` (the current validated `ConfigCatalog`) that flows into
  `resolveConfig`. The genuinely-unconfigured path is preserved verbatim:
  with no catalog input (or an empty catalog and no selection) creation
  resolves exactly as before; the pre-existing prompt precedence
  (global→workspace→use-case→session), researcher snapshot, incognito memory
  exclusion, `WORKSPACE_DATA_*` framing and the pure no-clock contract
  (`createdAt` caller-supplied) are untouched. A saved reference the catalog
  cannot resolve now refuses creation **here**, before any payload exists,
  with no silent fallback. The catalog and its credential refs never enter
  the Pi JSONL payload (proved by an encode/decode/re-encode round trip that
  also preserves an unknown opaque Pi line and rejects `sref_`, provider id,
  model id and baseUrl from the bytes).
- **One shared typed readiness resolver.** New pure, I/O-free
  `resolveChatReadiness` in `packages/core/src/chat/readiness.ts` (exported
  through `chat/index.ts` → the core root): given the workspace document, the
  validated catalog, an optional session-level `ModelChoice` and an optional
  caller-supplied credential probe, it returns the discriminated
  `ready` (one effective provider+model+destination plus selection
  provenance `workspace | session | proposed-default`), `needs-provider`
  (`no-provider`/`no-model`, action `choose-provider`), `reconnect`
  (`provider-deleted`, `model-deleted`, `credential-unavailable`,
  `session-ref-expired`, `selection-invalid`; action `reconnect`, echo only
  the opaque saved provider id, never secret material) or `blocked`
  (`endpoint-denied` vs `lan-consent-required`, actions `review-destination`
  / `grant-lan-consent`). It never substitutes another provider for a broken
  saved reference (negative test: a valid provider-b pair exists and is
  refused as the fallback). `resolveChatTarget` in `chat/transcript.ts` is
  now the compatibility mapping of this single decision (`reconnect` →
  `config-invalid`, `blocked` → `endpoint-denied`), so no consumer can
  disagree; the existing first-pair, thinking-selection, endpoint-denied,
  LAN-consent and missing-provider/model resolver tests are preserved
  unchanged.
- **Every consumer wired.** Web `ChatScreen` and mobile session
  `[sessionId].tsx` derive the destination indicator, the `target`
  transcript action (Send gate), Retry eligibility and the credential probe
  (`providerHasSecret`) from `resolveChatReadiness`; the picker's effective
  selection is the same workspace reference the resolver reads, and the
  memory-context preview/scan runs only after the resolver cleared the fresh
  draft (a reconnect/blocked decision surfaces its specific action and skips
  creation and the memory read entirely).
- **Shell creation paths corrected.** Web `handleCreate`/
  `handleStartIncognito` and mobile `handleCreateSession`/
  `handleIncognitoSession` now load the **fresh** workspace document and
  `providerCatalog.get()` on every attempt, distinguish pending vs failed vs
  successfully-empty catalog reads (a failed read creates nothing, leaves the
  draft intact and shows the new `chat.catalogReadFailed` notice; a null
  read is the honest empty catalog), share one synchronous double-tap guard
  per screen, and pass the same catalog into the resolver and into
  `createChatSession`. Incognito stays write-free: no session row, no memory
  read, payload in state (web) or the in-memory incognito store (mobile).
- New i18n keys only: `chat.reconnectNotice`, `chat.destinationBlockedNotice`,
  `chat.lanConsentNotice`, `chat.catalogReadFailed` (+ tests auto-cover both
  locales). Web `App.tsx` passes `workspaceRepository` to `ChatScreen` for
  the fresh read.

### Deliberately unchanged

The pre-picker first-pair default stays available (its existing test is
preserved) but is now labeled `selection: 'proposed-default'`, and it is
never applied over a broken saved reference. `chat/stream.ts` is unchanged:
it already refuses a denied endpoint and a missing secret before dispatch,
and its input target now only ever comes from a `ready` resolver result.
`resolveProviderSelection` (Test/Probe helper, gate-C territory) still
validates its own selection directly through `resolveConfig`.

### Commands run (serial, repository root)

| #   | Command                                                                                                                                                          | Exit  | Result                                                      |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------- |
| 1   | `corepack pnpm build:packages`                                                                                                                                   | 0     | core + storage rebuilt                                      |
| 2   | `corepack pnpm exec vitest run packages/core/src/use-cases/session.test.ts packages/core/src/chat/transcript.test.ts packages/core/src/contracts/config.test.ts` | 0     | 64 passed (fix + preserved precedence)                      |
| 3   | `corepack pnpm exec vitest run packages/core/src/session/payload.test.ts packages/core/src/transport/turn.test.ts packages/core/src/providers/picker.test.ts`    | 0     | 51 passed                                                   |
| 4   | `corepack pnpm exec vitest run packages/storage/src/store/indexeddb.conformance.test.ts packages/storage/src/store/node-sqlite.conformance.test.ts`              | 0     | 38 passed                                                   |
| 5   | `corepack pnpm lint`                                                                                                                                             | 0     | eslint clean                                                |
| 6   | `corepack pnpm typecheck`                                                                                                                                        | 0     | all projects `--noEmit` clean                               |
| 7   | `corepack pnpm test`                                                                                                                                             | 0     | 75 files, **1197 passed / 1197** (1177 baseline + 20 new)   |
| 8   | `corepack pnpm build`                                                                                                                                            | 0     | packages + web bundle ok                                    |
| 9   | `corepack pnpm check:dist`                                                                                                                                       | 0     | 420 emitted files, no test-support leak                     |
| 10  | `corepack pnpm --filter @pi-mobile/web test:e2e`                                                                                                                 | 0     | Chromium: **12 passed** (27.8 s run)                        |
| 11  | `corepack pnpm format:check`                                                                                                                                     | **1** | sole flagged file: `apps/mobile/expo-env.d.ts` (inherited)  |
| 12  | `corepack pnpm check:purity`                                                                                                                                     | 0     | purity sentinels + 25 effective-config negatives pass       |
| 13  | `corepack pnpm check:docs`                                                                                                                                       | 0     | capability matrix unchanged (5807 bytes, `4b6f575d…4e8fb9`) |

New focused files: `packages/core/src/chat/readiness.test.ts` — 13 tests over
the resolver states (ready/provenance, needs-provider, reconnect on deleted
model, deleted provider with a tempting valid alternative never chosen,
credential-unavailable, expired vault session ref, endpoint-denied vs
LAN-consent, zero-`fetch` purity, compatibility mapping, notice keys).

### Paths changed (worktree, uncommitted; index untouched)

Modified: `packages/core/src/use-cases/session.ts`,
`packages/core/src/use-cases/session.test.ts`,
`packages/core/src/chat/transcript.ts`, `packages/core/src/chat/index.ts`,
`packages/core/src/i18n/messages.ts`, `apps/web/src/App.tsx`,
`apps/web/src/screens/ChatScreen.tsx`,
`apps/mobile/app/workspace/[workspaceId].tsx`,
`apps/mobile/app/session/[workspaceId]/[sessionId].tsx`.
Added: `packages/core/src/chat/readiness.ts`,
`packages/core/src/chat/readiness.test.ts`, this entry appended.

### Migration / privacy impact

None to stored formats: no document version, schema, export or storage change.
The catalog/credentials provably stay out of the Pi JSONL payload (codec round
trip asserted). Incognito remains zero durable writes. No new dependency, no
lockfile/manifest change, no network at test time.

### Remaining human evidence and next eligible task

Live-provider and real-device proof of a catalog-aware create/send remains
owner-side (plan steps 18/32); the Chromium model-selection journey is
delivered with plan step 5. Next eligible tasks: **plan step 5 (checklist
1.2)** — stale workspace writes and dropped settings (this row's fresh-read
behavior makes the revision-conflict defect observable there, as planned) —
and the independent **plan step 7 (checklist 3.1)** visual foundation.

### Explicit non-claims

No acceptance criterion (C1–C10) is claimed. The offline fakes and the
loopback Chromium run are not live-provider or device proof.

---

## Entry 5 — No stale workspace writes, no dropped settings, Chromium model-selection journey (plan step 5 / checklist 1.2)

Date: 2026-12-26 (local, +07). Row: `row-5` of run
`run-my46asyy-orchestrator-work`. Product-code row on the Entry 1 baseline
(HEAD `466967e`, Entries 1–4 above, not rewritten). Offline throughout: no
registry, provider or telemetry contact; synthetic catalogs, the loopback fake
provider and disposable IndexedDB/SQLite backings only; no real secrets.
Worktree changes only — nothing staged or committed (`git diff --cached` is
empty).

### Defects pinned, and how each is proven

1. **Stale workspace revision after session mutations** (Entry 1 defect b,
   reproduced by Entry 1). The store was already correct: every session
   mutation raises the workspace revision and refuses a write based on the
   captured revision R with `Conflict` — the shells were wrong. The store
   behavior is now PINNED for both stores by a new conformance scenario
   (`raises the workspace revision on every session mutation and rejects
stale workspace writes` in
   `packages/storage/src/test-support/store-conformance.ts`): after create /
   append / rename / archive / delete it proves the workspace revision moved,
   a write still built on R still returns `Conflict` and changes nothing, a
   validated re-read-then-patch of a disjoint field succeeds carrying the
   COMPLETE session index, and the deleted record stays deleted across that
   patch. This scenario passes against the (correct) stores; the
   failing-regression reproduction for the actual defect is the Chromium
   journey below plus the
   core preservation tests, which fail against the deleted per-shell
   rebuilders.
2. **Two independent document rebuilders that dropped fields.** Web
   `buildWorkspaceDocument` and mobile `buildMobileWorkspaceDocument`
   reconstructed the candidate from the form only, silently dropping
   `provider`, `model`, `profile`, `fallbackModels`, `trust`, `source` and
   (on the web copy) `tools`/`preprocessing` policy on any unrelated edit.
   Both copies are DELETED; the shared pure core module
   `packages/core/src/providers/workspace-patch.ts` now owns the one form
   builder (`workspaceDocumentFromForm`, which starts from the whole stored
   document) and the one narrow patch operation
   (`patchWorkspaceDocument`), with `workspaceWithModelChoice` re-expressed
   on top of it (`modelChoicePatch`). `packages/core/src/providers/workspace-patch.test.ts`
   (10 tests) proves rename-only and model-choice-only edits preserve every
   other field and the full session index byte-for-byte on the untouched
   parts, and that an invalid patch or form result throws instead of writing.

### What changed

- **Core.** New `providers/workspace-patch.ts` (form model + narrow patch,
  pure, exported through `providers/index.ts` → the core root);
  `providers/picker.ts` `workspaceWithModelChoice` delegates to the one patch
  operation; `use-cases/session.ts` `CreateChatSessionInput.catalog` is now
  REQUIRED and the private `EMPTY_CATALOG` is replaced by the exported
  `UNCONFIGURED_PROVIDER_CATALOG` sentinel a caller must pass on purpose for
  a genuinely unconfigured workspace (carried-over row-4 review instruction) —
  the catalog can no longer be silently omitted. The sentinel path preserves
  the historical no-selection behavior verbatim; all 19 `session.test.ts`
  tests keep their meaning (14 call sites that omitted the catalog now pass
  the sentinel explicitly; no assertion was weakened or removed).
- **Web shells.** `apps/web/src/lib/workspace.ts` deleted; `App.tsx` and
  `WorkspaceScreen.tsx` use the core form model. `App.tsx` gained
  `patchWorkspace` (validated re-read + narrow patch + store-checked revision
  - list resync) and `handleWorkspaceChanged` (list resync after every chat
    session mutation); a failed form update resyncs before surfacing the
    reload-and-retry notice. `ChatScreen.tsx` persists picker/thinking choices
    only through `onPatchWorkspace(modelChoicePatch(…))` (never a whole stale
    document), resyncs the owner list after create/append/rename/archive/delete
    via `bumpRefresh`, and an incognito model selection is state-only
    (`incognitoChoice` fed to the shared resolver as `sessionChoice`):
    incognito writes NO workspace default, no durable session state and no
    catalog write — previously the incognito picker wrote the workspace
    default. The row-4 readiness gate is untouched and still decides every
    Send/Retry/create.
- **Mobile shells.** `WorkspaceForm.tsx` keeps only the React form; its local
  model helpers and `buildMobileWorkspaceDocument` deleted in favor of the
  core module. `app/workspace/index.tsx` uses the core builder and resyncs
  its list before surfacing a conflict. The session screen persists a choice
  through a fresh re-read + `patchWorkspaceDocument` (no stale cached
  revision), resyncs the workspace document after append/rename/archive, and
  its incognito picker is state-only like the web. The workspace screen
  resyncs from the store after `createSession` instead of reusing the
  pre-write document.

### Chromium journey (new protected-vault e2e, not migrated)

`apps/web/e2e/model-selection.spec.ts` (uses the existing
`fixtures.ts` vault/provider helpers; the mandatory-vault spec migration stays
with plan step 11): vault create, fake provider (loopback only) with models A
and B and an encrypted fake key, workspace; chat 1 created and THEN model B
chosen (the exact stale-revision path), send + Stop persists the partial
reply; chat 2 created and renamed; reload + unlock restores both chats and
the saved Model B selection; an incognito chat selects Model A and is
discarded — exactly the two durable chats remain and chat 1 still resolves
to Model B (no incognito default write); then a SECOND page in the same
context renames the workspace and the first page's stale form save surfaces
the real conflict (`This item changed elsewhere. Reload and try again.`),
the other page's rename survives, the stale name never lands, and the saved
model choice is still intact. Strict loopback fake provider and origin/port
discipline unchanged.

### Commands run (serial, repository root)

| #   | Command                                                                                                                                                                                                                                                                                                     | Exit  | Result                                                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------- |
| 1   | `corepack pnpm build:packages`                                                                                                                                                                                                                                                                              | 0     | core + storage rebuilt                                          |
| 2   | `corepack pnpm exec vitest run packages/storage/src/store/indexeddb.conformance.test.ts packages/storage/src/store/node-sqlite.conformance.test.ts`                                                                                                                                                         | 0     | 40 passed (38 baseline + the 2 new revision-conflict cases)     |
| 3   | `corepack pnpm exec vitest run packages/core/src/providers/workspace-patch.test.ts packages/core/src/use-cases/session.test.ts packages/core/src/chat/readiness.test.ts packages/core/src/chat/transcript.test.ts packages/core/src/contracts/config.test.ts packages/core/src/contracts/documents.test.ts` | 0     | 119 passed (6 files)                                            |
| 4   | `corepack pnpm lint`                                                                                                                                                                                                                                                                                        | 0     | eslint clean                                                    |
| 5   | `corepack pnpm typecheck`                                                                                                                                                                                                                                                                                   | 0     | all projects `--noEmit` clean                                   |
| 6   | `corepack pnpm test`                                                                                                                                                                                                                                                                                        | 0     | 76 files, **1209 passed / 1209** (1197 baseline + 12 new)       |
| 7   | `corepack pnpm build`                                                                                                                                                                                                                                                                                       | 0     | packages + web bundle ok                                        |
| 8   | `corepack pnpm check:dist`                                                                                                                                                                                                                                                                                  | 0     | 424 emitted files, no test-support leak                         |
| 9   | `corepack pnpm --filter @pi-mobile/web test:e2e`                                                                                                                                                                                                                                                            | 0     | Chromium: **13 passed** (12 baseline + the new journey, 31.6 s) |
| 10  | `corepack pnpm check:docs`                                                                                                                                                                                                                                                                                  | 0     | capability matrix unchanged (5807 bytes, `4b6f575d…4e8fb9`)     |
| 11  | `corepack pnpm check:purity`                                                                                                                                                                                                                                                                                | 0     | purity sentinels + 25 effective-config negatives pass           |
| 12  | `corepack pnpm format:check`                                                                                                                                                                                                                                                                                | **1** | sole flagged file: `apps/mobile/expo-env.d.ts` (inherited)      |

### Paths changed (worktree, uncommitted; index untouched)

Modified: `packages/storage/src/test-support/store-conformance.ts`,
`packages/core/src/providers/picker.ts`, `packages/core/src/providers/index.ts`,
`packages/core/src/use-cases/session.ts`,
`packages/core/src/use-cases/session.test.ts`,
`packages/core/src/use-cases/index.ts`, `apps/web/src/App.tsx`,
`apps/web/src/screens/ChatScreen.tsx`, `apps/web/src/screens/WorkspaceScreen.tsx`,
`apps/mobile/components/WorkspaceForm.tsx`, `apps/mobile/app/workspace/index.tsx`,
`apps/mobile/app/workspace/[workspaceId].tsx`,
`apps/mobile/app/session/[workspaceId]/[sessionId].tsx`.
Added: `packages/core/src/providers/workspace-patch.ts`,
`packages/core/src/providers/workspace-patch.test.ts`,
`apps/web/e2e/model-selection.spec.ts`, this entry.
Deleted: `apps/web/src/lib/workspace.ts` (its model moved to core unchanged in
spirit; the mobile-local copies in `WorkspaceForm.tsx` were removed in place).

### Migration / privacy impact

**None to stored formats** — explicitly: no document version, schema, index,
export or storage change; the workspace document shape is untouched, only how
the shells build and patch it. Privacy improvement: the incognito model
picker previously wrote the workspace default (a durable write from an
ephemeral chat); it now writes nothing anywhere, proven in Chromium. No new
dependency, no lockfile/manifest change, no network at test time.

### Deliberately left for later steps

Live cross-tab resync (BroadcastChannel/leader coordination) and any
fresh-launch tab races belong to plan step 11 (bootstrap); this row's
second-page test proves conflicts are handled safely with the store as the
source of truth. Mandatory-vault spec migration stays with step 11. The
mobile session picker's conflict notice rides the shared error mapping
(`error.conflict`); a richer per-field resync UI is step 13 shell work.

### Remaining human evidence and next eligible task

Real-device proof that a saved model choice survives app restart on Android
and iOS remains owner-side (plan steps 18/32); the web proof above is
Chromium-only. Next eligible tasks: **plan step 6 (checklist 1.3)** —
draft/turn/finalization ownership — and the independent **plan step 7
(checklist 3.1)** visual foundation.

### Explicit non-claims

No acceptance criterion (C1–C10) is claimed. The offline fakes and the
loopback Chromium run are not live-provider or device proof.

---

## Entry 6 — One turn identity, draft ownership and a single awaited finalization on both shells (plan step 6 / checklist 1.3)

Date: 2026-12-26 (local, +07). Row: `row-6` of run
`run-my46asyy-orchestrator-work`. Product-code row on the Entry 1 baseline
(HEAD `466967e`, Entries 1–5 above, not rewritten) plus the uncommitted rows
1–5 changes (readiness resolver, narrow workspace patches, fresh-re-read
writes — all preserved). Offline throughout: no registry, provider or
telemetry contact; scripted transports, the loopback fake provider and
disposable IndexedDB/SQLite backings only; no real secrets. Worktree changes
only — nothing staged or committed (`git diff --cached` is empty; commit
policy `never` respected).

### What the shared contract is

`packages/core/src/chat/turn-runner.ts` (new, pure — no clock, no I/O, no
globals; `check:purity` and `check:dist` pass) owns exactly one active turn
per chat and is the single place Send/Retry/Stop rules come from:

- **Target capture at Send** — the resolved `ChatTarget` is frozen into the
  turn; the transport port only ever receives the frozen turn, so a later
  picker, catalog or workspace change cannot redirect an in-flight turn.
- **Synchronous double-submit guard** — `begin` sets the active turn before
  its first `await`; a second tap settles `already-active` with one user
  append and one request. The shells additionally refuse synchronously via
  `canStart` + the `begin` dispatch.
- **Late-event isolation by session id AND turn id** — a turn's event handler
  answers `false` once the turn is discarded (session switch, navigation,
  incognito discard), so a late event cannot update the current chat's
  transcript, draft or store; every settlement carries the identity it
  belongs to and state application is gated on it.
- **Draft ownership** — the composer text is held until the user message is
  durably appended (or accepted in memory for incognito); a rejected append
  restores the exact draft and provably makes ZERO transport calls.
- **One awaited finalization** — stream completion, function return, abort
  and transport failure all settle through the runner's single finalization,
  which `await`s the assistant append (payload write + dependent revision
  bump) before the next write is allowed. The fire-and-forget
  `void finalizeTurn(...)` in `ChatScreen.tsx` and the native session screen
  is gone; the core `TurnAccumulator` (`transport/turn.ts`, reused, not
  forked) is the only source of the assistant bytes, and its
  `turn-not-finished` / `assistant-bytes-persisted` refusals remain the only
  retry authority. Stop stays usable during streaming; the next write is
  blocked until finalization settles.
- **Failed final save** — the finished reply is preserved (`final-save-failed`
  settlement) and shown with a local **Save reply** recovery that re-appends
  the SAME finished document; it performs zero provider requests. Recorded by
  source inspection (no shell test invented a second interface): the session
  port exposes `appendMessage` (`packages/storage/src/ports.ts`,
  `SessionRepository`) and both shells' existing `appendMessage` path is
  sufficient — `packages/storage/src/ports.ts` was NOT changed, and no
  separate `appendSessionPayload` port exists to fork.

Both shells (`apps/web/src/screens/ChatScreen.tsx`,
`apps/mobile/app/session/[workspaceId]/[sessionId].tsx`) now derive "can I
write / can I Retry / is Send disabled" from the same transcript reducer plus
this runner; all shell-local finalization refs (`turnRef`, `finalizedRef`,
`finalizeTurn`, `streamTurn`) are removed.

### Drafts through Settings, lock and discard

- Web: drafts live in an owner-held, memory-only store (`App.tsx` →
  `ChatDraftStore` into `ChatScreen`); opening Providers (Settings) preserves
  the unsent draft and reopening the chat restores it; leaving the unlocked
  vault clears every slot; a confirmed incognito discard clears the
  incognito slot; a failed user append restores the exact text to the slot.
- Native: `apps/mobile/lib/draft-store.ts` (in-memory, like the incognito
  store) preserves per-chat and incognito drafts across navigation; the
  confirmed incognito discard clears its slot; the confirmed vault reset
  clears all slots.
- No draft is ever written to durable storage.

### Deterministic proofs (delayed writes + scripted transport, no timers racing real I/O)

`packages/core/src/chat/turn-runner.test.ts` (15 tests): double Send →
one append/one request; next write blocked until finalization settles; target
frozen at Send; failed user append restores the exact draft with ZERO stream
calls; discarded turn accepts no late events and a second chat's runner is
untouched; terminal-event-vs-return race persists exactly one entry; Stop
racing completion yields ONE entry (never both); abort with/without deltas;
transport failure; failed final save keeps the reply with a local retry and
zero extra requests; retry refusals (`assistant-bytes-persisted`,
`turn-not-finished`) authoritative; retry allowed only with nothing persisted.

`packages/storage/src/store/node-sqlite-turn.test.ts` (6 tests): the SAME
`TurnRunner` against the REAL `node:sqlite` store — user entry durable before
the first streamed byte; one user + exactly one assistant entry after
completion and after a Stop race; a real store `Conflict` on the user append
leaves the stored payload byte-identical with zero requests; a conflicting
final save leaves only the user entry and the local recovery save stores the
reply with still exactly one request; the workspace session index advances
with each durable append; a warm restart proves the finalized turn is on disk.

Chromium (both storage paths → IndexedDB; the SQLite path is proven above):
`chat-stream.spec.ts` adds draft-preserves-a-Providers-trip, lock-clears-draft
(web lock today = reload into the locked vault, stated honestly; a dedicated
lock control is checklist 6.2), and one-assistant-entry-after-a-Stop-race
before AND after reload; `incognito.spec.ts` adds confirmed-discard-clears-the-
draft and incognito-draft-survives-a-Settings-trip.

### Commands run (serial, repository root)

| #   | Command                                                                                                                                                                                                                                                                                                                                        | Exit  | Result                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------- |
| 1   | `corepack pnpm build:packages`                                                                                                                                                                                                                                                                                                                 | 0     | core + storage rebuilt                                           |
| 2   | `corepack pnpm exec vitest run packages/core/src/transport/turn.test.ts packages/core/src/chat/transcript.test.ts packages/core/src/chat/readiness.test.ts packages/core/src/use-cases/session.test.ts packages/core/src/chat/turn-runner.test.ts packages/storage/src/store/node-sqlite-turn.test.ts packages/core/src/i18n/messages.test.ts` | 0     | 90 passed (7 files)                                              |
| 3   | `corepack pnpm lint`                                                                                                                                                                                                                                                                                                                           | 0     | eslint clean                                                     |
| 4   | `corepack pnpm typecheck`                                                                                                                                                                                                                                                                                                                      | 0     | all projects `--noEmit` clean                                    |
| 5   | `corepack pnpm test`                                                                                                                                                                                                                                                                                                                           | 0     | 78 files, **1230 passed / 1230** (1209 baseline + 21 new)        |
| 6   | `corepack pnpm build`                                                                                                                                                                                                                                                                                                                          | 0     | packages + web bundle ok                                         |
| 7   | `corepack pnpm check:dist`                                                                                                                                                                                                                                                                                                                     | 0     | 428 emitted files, no test-support leak                          |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e`                                                                                                                                                                                                                                                                                               | 0     | Chromium: **18 passed** (13 inherited + the 5 new cases, 38.9 s) |
| 9   | `corepack pnpm check:docs`                                                                                                                                                                                                                                                                                                                     | 0     | capability matrix unchanged (5807 bytes, `4b6f575d…4e8fb9`)      |
| 10  | `corepack pnpm check:purity`                                                                                                                                                                                                                                                                                                                   | 0     | purity sentinels + 25 effective-config negatives pass            |
| 11  | `corepack pnpm format:check`                                                                                                                                                                                                                                                                                                                   | **1** | sole flagged file: `apps/mobile/expo-env.d.ts` (inherited)       |

The two reformatted test files were re-run after the final prettier pass
(21/21 green).

### Paths changed (worktree, uncommitted; index untouched)

Added: `packages/core/src/chat/turn-runner.ts`,
`packages/core/src/chat/turn-runner.test.ts`,
`packages/storage/src/store/node-sqlite-turn.test.ts`,
`apps/mobile/lib/draft-store.ts`, this entry.
Modified: `packages/core/src/chat/index.ts` (one export line),
`packages/core/src/i18n/messages.ts` (added `chat.replyNotSaved`,
`chat.saveReply` — additions only), `apps/web/src/App.tsx` (draft store +
lock clear), `apps/web/src/screens/ChatScreen.tsx`,
`apps/web/e2e/chat-stream.spec.ts`, `apps/web/e2e/incognito.spec.ts`,
`apps/mobile/app/session/[workspaceId]/[sessionId].tsx`,
`apps/mobile/components/VaultGate.tsx` (clear drafts on confirmed reset).
No guard, ADR, `DIRECTOR.md`, manifest, lockfile, `.npmrc` or port file was
touched; no existing test or assertion was weakened or removed.

### Migration / privacy impact

**None to stored formats** — explicitly: no document version, schema, index,
export or storage-port change; `packages/storage/src/ports.ts` untouched.
Privacy: all draft handling stays in memory (never stored, never exported,
never logged); recovery keeps an unsaved reply on-device and makes zero
provider requests; no new dependency; no network at test time beyond the
loopback fake.

### Deliberately left for later steps

Keeping the chat itself mounted through sheets and restoring route, focus and
reading position (the Chromium draft test reopens the chat after Settings) is
checklist 3.2 (plan step 13). A dedicated web lock control beyond
reload-to-locked belongs to checklist 6.2 (plan step 22). Per-turn search /
attachment revalidation rides its own gated rows.

### Remaining human evidence and next eligible task

Android/iOS device proof that Stop, Retry, draft preservation and the recovery
action behave under real navigation and process death remains owner-side
(plan steps 18/32); the SQLite integration test is the stand-in for the
durable-native path without a device. Next eligible tasks: **plan step 7
(checklist 3.1)** visual foundation is independent; rows gated on owner
decisions A–E (steps 8–12, 15–20, 23–25, 26–29) still await recorded owner
dispositions.

### Explicit non-claims

No acceptance criterion (C1–C10) is claimed. The offline fakes and the
loopback Chromium run are not live-provider or device proof.

---

## Entry 7 — Visual foundation on both shells: semantic tokens, live light/dark, contrast, focus and disabled states (plan step 7 / checklist 3.1)

Date: 2026-12-26 (local, +07). Row: `row-7` of run
`run-my46asyy-orchestrator-work`. Visual-foundation row on the Entry 1
baseline (HEAD `466967e`, Entries 1–6 above, not rewritten) plus the
uncommitted rows 1–6 changes — the readiness gate, the narrow workspace
patches and the `TurnRunner`/draft contract were not touched and their tests
still pass. Offline throughout: no registry, provider or telemetry contact;
the loopback fake provider and the documented fake e2e vault only; no real
secrets. Worktree changes only — nothing staged or committed
(`git diff --cached` is empty; commit policy `never` respected). No new
dependency, no `package.json`/lockfile change, no new tooling script: every
new assertion lives inside the existing `appearance.spec.ts` runner.

### What changed (visual only — no storage, crypto, transport or readiness logic)

- **Web tokens** (`apps/web/src/tokens.ts`): the F4 palette values are kept
  byte-for-byte; the semantic layer table is extended — canvas
  (`background`) / `surface` / `surfaceRaised` / new sunken layer
  `surfaceSunken` (recessed transcript and session list), a `accentSubtle`
  tint for hovered/selected rows, explicit `textDisabled`/`borderDisabled`,
  the full 6/8/10/14 radius scale (`--radius-md` 8 and `--radius-xl` 14
  added) on the existing 4-unit spacing grid, system UI + platform monospace
  unchanged. `theme.ts` needed no change: it already publishes every key of
  `tokenVariables()` at the document root, so the pre-paint init, the
  `data-theme`/`color-scheme` handling and the live `prefers-color-scheme`
  listener carry the new variables with zero edits.
- **Web styles** (`apps/web/src/styles.css`): still zero raw colors. Buttons,
  fields, message surfaces, menu/list rows and the connection sheet consume
  the semantic layers; hover and selected rows use the single accent tint;
  disabled controls no longer blend with `opacity: 0.55` — they swap to the
  explicit disabled tokens with a `not-allowed` cursor; placeholders use the
  muted token (≥ 4.9:1); `::selection` uses the tint; focus stays the
  2px-offset `--color-focus` ring. F4's published pairs for body/panel/input/
  primary button/danger/success are unchanged by construction.
- **Mobile tokens** (`apps/mobile/tokens.ts`): now the same semantic table in
  `palettes.light`/`palettes.dark` (identical hex values to the web module,
  including the F4 dark-border correction `#30363d → #6e7681` that mobile
  had never received), plus `paletteFor(scheme)` and a pure
  `resolveScheme(system)` (default dark = the shipped look). Same
  6/8/10/14 radii and 4-unit grid.
- **Mobile primitives** (`apps/mobile/components/Ui.tsx`): a `useTheme()`
  hook (react-native `useColorScheme`, `userInterfaceStyle` is already
  `automatic`) and `usePaletteStyles(build)` make every primitive
  scheme-live with no navigation provider; styles are built per palette.
  Disabled buttons no longer fade with `opacity: 0.5` — explicit disabled
  colors; the primary button's label moved from plain text ink on the accent
  (measured **2.29:1 light / 2.13:1 dark** — a real inherited defect) to the
  accent-text token (**6.89:1 / 7.51:1**); the danger button label uses the
  danger token on the danger surface (matches web); inputs sit on the raised
  layer like web; `accessibilityRole`/`accessibilityLabel`/
  `accessibilityState` semantics are unchanged and stay honest for
  disabled/busy; all surfaces keep `minHeight`-not-height sizing so platform
  font scaling grows them (nothing new truncates at large text sizes).
  The unused `textStyles` export was removed (zero call sites).
- **Mobile coherence**: because a half-themed app would be a defect, every
  remaining static `tokens.color` stylesheet (12 files: `ChatTranscript`,
  `ModelPicker`, `ThinkingSettings`, `UseCaseChip`, `SessionList`,
  `WorkspaceForm`, `ProviderForm`, workspace index, memory, providers, the
  session screen) became a pure `(color: Palette) => StyleSheet.create(...)`
  builder bound through `usePaletteStyles` — a mechanical style-pipeline
  change with no logic, navigation or data edits. `grep tokens.color` over
  `apps/mobile` now returns nothing.

### Token map applied (WCAG ratios from the raw token hexes; the spec re-measures them from `getComputedStyle` at runtime)

| Pair                     | Light (canvas / surface / raised / sunken) | Dark (canvas / surface / raised / sunken) |
| ------------------------ | ------------------------------------------ | ----------------------------------------- |
| text                     | 15.80 / 14.84 / 14.04 / 12.82              | 16.02 / 14.64 / 12.90 / 16.55             |
| muted                    | 6.11 / 5.74 / 5.44 / 4.96                  | 7.50 / 6.86 / 6.04 / 7.76                 |
| disabled ink             | 5.74 / 5.39 / 5.10 / 4.66                  | 6.11 / 5.59 / 4.92 / 6.32                 |
| accent & focus ring      | 6.89 / 6.47 / 6.13 / 5.59                  | 7.52 / 6.87 / 6.05 / 7.77                 |
| border (structural)      | 4.55 / 4.27 / 4.04 / 3.69                  | 4.12 / 3.77 / 3.32 / 4.26                 |
| success                  | 6.53 / 6.14 / 5.81 / 5.30                  | 10.36 / 9.47 / 8.34 / 10.70               |
| accent-text on accent    | 6.89                                       | 7.52                                      |
| danger on danger surface | 7.15                                       | 5.75                                      |
| accent on subtle tint    | 5.58                                       | 5.70                                      |

Normal/muted/disabled text and control pairs are ≥ 4.5:1 on every layer;
structural borders and the focus indicator are ≥ 3:1 on every layer
(WCAG 1.4.3 / 1.4.11). Disabled borders (`#9aa3ad` / `#586069`, 2.27–2.71:1)
are deliberately decorative: WCAG exempts disabled components from non-text
contrast, and readability is carried by the ≥ 4.66:1 label plus the
not-allowed cursor — asserted in Chromium.

### Chromium proof (expanded `apps/web/e2e/appearance.spec.ts`, light AND dark)

The two accepted F4 tests are untouched — the root-publication guard still
fires first, so a regression to `.app`-scoped variables still fails on the
exact `html/root` assertion. Four new tests (both schemes) assert REAL
rendered values via `getComputedStyle`, computing WCAG ratios in-spec from
the computed RGB triples (no new tooling):

- root publication re-checked on the live chat screen, not just first-run;
- composer: raised surface + ink (≥ 4.5:1), enabled Send = accent/accent-text
  ≥ 4.5:1; **disabled** Send and Stop use the disabled token with a
  not-allowed cursor and ≥ 4.5:1 computed label contrast (readable, not
  near-invisible);
- menus: session list renders the sunken layer (`--color-surface-sunken`
  computed == token), row ink ≥ 4.5:1 against its effective background
  (transparent-aware ancestor walk), muted meta ≥ 4.5:1; the sheet's list
  rows likewise;
- keyboard: real `Tab` traversal — every stop shows a ≥ 2px solid focus ring
  at ≥ 3:1 against the background adjacent to the ring, and the traversal
  provably reaches a session menu row, `#model-picker` and `#chat-message`;
- the provider/connection sheet: field ink/surface, muted label and list-row
  ink ≥ 4.5:1, then a LIVE `emulateMedia` scheme flip repaints the open sheet
  with the other palette (still ≥ 4.5:1) without a reload;
- font scaling: at 2× zoom (Chromium's user-zoom path for a px design) the
  composer never overlaps Send or the model menu, keeps a real height with a
  non-clipping overflow, and a session menu row still contains its title.

Targeted run:
`corepack pnpm --filter @pi-mobile/web exec playwright test e2e/appearance.spec.ts`
→ exit `0`, **6 passed** (2 inherited F4 + 4 new).

### Commands run (serial, repository root)

| #   | Command                                          | Exit  | Result                                                                |
| --- | ------------------------------------------------ | ----- | --------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0     | eslint clean                                                          |
| 2   | `corepack pnpm typecheck`                        | 0     | all projects `--noEmit` clean (web AND mobile TS)                     |
| 3   | `corepack pnpm test`                             | 0     | 78 files, **1230 passed / 1230** (baseline unchanged)                 |
| 4   | `corepack pnpm build`                            | 0     | packages + web bundle ok                                              |
| 5   | `corepack pnpm check:dist`                       | 0     | immediately after build: 428 emitted files, no test-support leak      |
| 6   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0     | Chromium: **22 passed** (18 inherited + the 4 new appearance, 43.8 s) |
| 7   | `corepack pnpm check:docs`                       | 0     | capability matrix unchanged (5807 bytes, `4b6f575d…4e8fb9`)           |
| 8   | `corepack pnpm check:purity`                     | 0     | purity sentinels + 25 effective-config negatives pass                 |
| 9   | `corepack pnpm check:expo`                       | 0     | offline Android export ok (bundles the theme-wired mobile code)       |
| 10  | `corepack pnpm format:check`                     | **1** | sole flagged file: `apps/mobile/expo-env.d.ts` (inherited, protected) |

A scoped `corepack pnpm exec prettier --check` over every file this row
changed exits `0`. One earlier targeted e2e run had failed against a stale
`dist` (pre-rebuild CSS); after `pnpm build` the same command passed — no
assertion was changed to accommodate anything.

### Paths changed by THIS row (worktree, uncommitted; index untouched)

Modified: `apps/web/src/tokens.ts`, `apps/web/src/styles.css`,
`apps/web/e2e/appearance.spec.ts` (additive), `apps/mobile/tokens.ts`,
`apps/mobile/components/Ui.tsx`, `apps/mobile/components/ChatTranscript.tsx`,
`apps/mobile/components/ModelPicker.tsx`,
`apps/mobile/components/ThinkingSettings.tsx`,
`apps/mobile/components/UseCaseChip.tsx`,
`apps/mobile/components/SessionList.tsx`,
`apps/mobile/components/WorkspaceForm.tsx`,
`apps/mobile/components/ProviderForm.tsx`,
`apps/mobile/app/workspace/index.tsx`, `apps/mobile/app/memory/index.tsx`,
`apps/mobile/app/providers/index.tsx`,
`apps/mobile/app/session/[workspaceId]/[sessionId].tsx`, this entry.
`apps/web/src/theme.ts`, `main.tsx`, `index.html` and every screen's
behavior JSX are untouched; no F4 assertion, guard, ADR, `DIRECTOR.md`,
manifest, lockfile or `apps/mobile/expo-env.d.ts` was touched; no test or
assertion was weakened or removed.

### Migration / privacy impact

**None — explicitly:** no document version, schema, index, export or
storage-port change; no crypto, transport, readiness or draft logic touched;
no new dependency, no network at test time beyond the loopback fake; the
mobile theming change is style-pipeline only. The visible behavior delta is
that native now follows the system light/dark scheme (web already did since
F4) and disabled controls read explicitly instead of fading.

### Remaining human (device) evidence — not claimed here

The Chromium run is web-only. On Android/iOS the token map, the live
system-scheme switch, large accessibility-text rendering, real focus/hover
behavior and the restored primary-button contrast are verified by typecheck,
lint, the Android export bundle and the token math above — **not** on a
device. Real-device walkthroughs of both schemes remain owner-side evidence
(plan steps 18/32).

### Next eligible task and open owner gates

Next eligible: plan step 8 onward, gated as planned. Rows gated on owner
decisions A–E still await recorded owner dispositions: A → step 1.1–1.3/3.1-
adjacent history work, B/C/D/E gate plan steps 8–12, 15–20 and 23–29 per the
plan's gate table; steps 9–12 and 15–20 remain blocked until their decisions
are recorded.

### Explicit non-claims

No acceptance criterion (C1–C10) is claimed. The offline fakes and the
loopback Chromium run are not live-provider or device proof.

## Entry 13 — Responsive persistent chat shell on both shells; safe Markdown; composer truth; measured row metrics (plan step 13 / checklist 3.2)

Date: 2026-12-26 (local, +07). Row: `row-13` of run
`run-my46asyy-orchestrator-work`. Shell row on the Entry 1 baseline (HEAD
`466967e`; Entries 1–7 above are not rewritten) plus the uncommitted rows 1–7
changes. The contracts inherited from rows 4–7 were preserved untouched and
their tests still pass: `resolveChatReadiness` remains the single Send/Retry
gate, `workspace-patch` narrow writes still ride a fresh revision,
`TurnRunner` still owns one turn identity/frozen target/one awaited
finalization with zero-provider-call draft restore, in-memory drafts are
still cleared by lock/reset/discard, and every new visual comes from the
row-7 tokens (no new literal color exists in CSS or RN styles). Offline
throughout: loopback fake provider and the documented fake e2e vault only;
no new dependency, no new `package.json` script, no lockfile change.
Worktree changes only — nothing staged or committed (commit policy `never`
respected).

### Owner-gate posture

Because owner decision **B (project identity)** is unrecorded, there are
**no projects**: the rail is built to hold them later (the hierarchy places
the project level between New chat and Settings), chat history stays
**workspace-scoped**, and this row invents **no project storage and no
migration**. Workspaces (the existing advanced destination) sit one level
below the rail, as the plan directs; imports/exports and advanced model
controls also belong one level down and are represented honestly — the
Settings sheet states "Import and export are not available yet. Nothing has
been exported." until step 21 builds them. No dead control was created.

### What changed

- **Persistent web shell** (`apps/web/src/App.tsx`): the page toggles are
  gone. Once a workspace is open the chat stays **mounted** while Settings,
  Providers, Memory and the search stub open on top as labelled modal
  dialogs (`components/Sheet.tsx`: `role="dialog"`, `aria-modal`, focus
  trap, Escape, focus returned to the triggering control). The background is
  `inert` + `aria-hidden` while a sheet is open — the standard modal pattern;
  `inert` pauses interaction only, so route, draft, scroll position and any
  in-flight turn are untouched. Sheet stack unwinds Settings → Providers.
- **Rail** (280 px, collapsible; below 1001 px it becomes a drawer and one
  pane remains; reading column capped at 720 px — tokens `railWidth` /
  `readingWidth`): New chat and Search at the top, the **shared paged
  virtualized `SessionList`** (core `computeVisibleWindow`) for workspace
  chat history in the middle, **Settings** below. Workspace identity,
  active assistant/use-case chip, incognito chip and the canonical
  destination remain visible at all times. The Search affordance is an
  honest stub for row 14: it states "Local chat search is not available
  yet. Nothing was searched." and shows no results.
- **Chat route split** (`apps/web/src/screens/ChatScreen.tsx` 1554 → ~900
  lines of logic plus `screens/chat/{TranscriptPanel,Composer,SessionControls,RememberPanel,IncognitoPanel}.tsx`): presentation-only
  extraction; behavior is unchanged (all 22 inherited Chromium journeys and
  the 1230 inherited unit tests still pass untouched). No literal English
  lives in a shell: all new copy goes through `packages/core/src/i18n`
  (17 new keys: `common.close`, twelve `shell.*`, four `chat.*` — jump,
  copy, copied, copy-failed).
- **Safe Markdown, zero dependency** (`packages/core/src/markdown/`): a
  pure, closed parser (headings, strong/em, flat lists, fenced/inline code,
  safe links) producing a frozen typed AST; it has **no HTML/image/embed
  node kind**, so raw HTML, scripts, iframes and images cannot enter the
  tree — typed HTML renders as literal text. Links require an absolute
  `http/https/mailto` scheme (`isSafeMarkdownHref` refuses `javascript:`,
  `data:`, relative, protocol-relative and control-character smuggling);
  anything else keeps its original markup text visible. Unclosed fences,
  tables and quotes degrade to text; the input is bounded at 200 000 chars.
  Web renders the AST with React elements only (`components/Markdown.tsx` —
  no `dangerouslySetInnerHTML` anywhere; anchors carry
  `rel="noopener noreferrer"`; long code scrolls inside its own block with a
  working copy button). Native renders the same AST with RN elements
  (`apps/mobile/components/Markdown.tsx`); links open only on explicit press
  of a re-validated safe href via `expo-linking`, and code bodies are
  `selectable` for the platform long-press copy because **no clipboard
  dependency exists without a dependency review** — stated honestly.
- **Composer truth** (`screens/chat/Composer.tsx`): Send is the single
  primary submit and Send/Stop are mutually exclusive-live; Enter sends,
  Shift+Enter inserts a newline, and IME composition never sends
  mid-composition (`isComposing` + keyCode 229 + composition events); input
  is bounded (`maxLength` 20 000) and multiline paste stays allowed. The
  existing protected assertions still see both named buttons, so the
  exclusive enablement (not a removal) is what carries "one Send/Stop
  action", and the new spec asserts it. Back/Escape routes **sheet → drawer
  → screen** with focus returned to the trigger (Escape on a phone never
  navigates the screen away). The transcript scrolls inside its own box and
  follows the stream **only while pinned**, with a working **Jump to
  latest** (proven in Chromium against the slow script).
- **Native** (`apps/mobile`): `_layout.tsx` presents Memory and Providers as
  **modal sheets** (the screen underneath — chat history, draft via
  `lib/draft-store`, any in-flight turn — stays mounted; Back unwinds the
  top sheet then the stack). The session composer gained
  `returnKeyType/enterKeyHint="send"` + `onSubmitEditing` obeying the same
  core `canSend`, and sits in a `KeyboardAvoidingView` (padding on iOS; the
  export keeps Android resize). The workspace route carries the honest
  search-stub line. `ChatTranscript` renders assistant bodies through the
  shared safe Markdown AST. Row 6 draft/TurnRunner behavior and
  `minHeight`-based 44 pt/48 dp sizing are untouched.
- **SessionList re-measure** (both shells reuse the SAME component pattern,
  `computeVisibleWindow`, never a second list): the measured values are
  recorded below.

### Measured row metrics (re-measured after row 7's type-scale change)

| Shell  | Metric                           | Value                                                                                                                                                                                                                                                                                                                                                                  |
| ------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| web    | `tokens.layout.sessionRowHeight` | **56 px — confirmed by e2e**: rendered `.session-row` offsetHeight equals `--session-row-height` (56), content extent fits (scrollHeight ≤ row height asserted at 100% and at 2× zoom)                                                                                                                                                                                 |
| web    | `tokens.layout.sessionOverscan`  | **3 rows kept** — the measured 320 px list viewport shows ~6 rows; 3 rows ≈ 168 px of lead/behind, asserted by the windowing tests                                                                                                                                                                                                                                     |
| mobile | `tokens.layout.sessionRowHeight` | **56 dp kept** — at 100% text a row needs ≈ 19 dp; the row was collapsed to ONE line (title + trailing meta, both ellipsized) so 200% text needs ≈ 35 dp + padding ≈ 43 dp, inside the fixed 56 dp (and the 44 pt/48 dp target holds). A stacked two-line row would have needed ≈ 67 dp at 200% and would have CLIPPED inside 56 — that defect this re-measure removed |
| mobile | `tokens.layout.sessionOverscan`  | **3 rows kept** — ≈ 168 dp of buffer on the 320 dp default viewport                                                                                                                                                                                                                                                                                                    |

### Commands run (serial, repository root; final source state)

| #   | Command                                                                                             | Exit  | Result                                                                              |
| --- | --------------------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                                                                                | 0     | eslint clean                                                                        |
| 2   | `corepack pnpm typecheck`                                                                           | 0     | all projects `--noEmit` clean (web incl. e2e, mobile incl. new files)               |
| 3   | `corepack pnpm test`                                                                                | 0     | 79 files, **1262 passed / 1262** (1230 inherited + 32 new Markdown tests)           |
| 4   | `corepack pnpm build`                                                                               | 0     | packages + web bundle ok                                                            |
| 5   | `corepack pnpm check:dist` (immediately after build; the final e2e's own build step also re-ran it) | 0     | **436 emitted files**, no test-support leak                                         |
| 6   | `corepack pnpm --filter @pi-mobile/web test:e2e`                                                    | 0     | Chromium: **34 passed** (22 inherited, untouched, + 12 new `shell.spec.ts`, 57.0 s) |
| 7   | `corepack pnpm check:docs`                                                                          | 0     | capability matrix unchanged (5807 bytes, `4b6f575d…4e8fb9`)                         |
| 8   | `corepack pnpm check:purity`                                                                        | 0     | sentinels + 25 effective-config negatives pass                                      |
| 9   | `corepack pnpm check:expo`                                                                          | 0     | offline Android export ok (bundles the new native shell code)                       |
| 10  | `corepack pnpm format:check`                                                                        | **1** | sole flagged file: `apps/mobile/expo-env.d.ts` (inherited, protected, untouched)    |

New Chromium proofs (`apps/web/e2e/shell.spec.ts`, 12 tests): draft +
**selection (5,12)** survive Settings open → Escape with the chat mounted;
Escape unwinds sheet → screen (and the draft returns from the shell store);
narrow single-pane + drawer Escape with focus back to the menu trigger;
Settings is a labelled modal listing the lower levels with the honest
import/export notice and the search stub never shows results; **no
horizontal overflow at 320/390/768/1440 px** with the two-pane rail only at
1440; a visible, in-viewport Stop at 390 px mid-stream; **200% text** does
not clip the composer or the rail and the measured row contains its content;
reduced motion → 0s transitions; keyboard-only traversal opens the sheet
with Enter, focus stays trapped across 12 Tabs and Escape returns it to the
trigger; landmarks (`main`, `nav` "Chats", `log`) present; the transcript
follows only while pinned and Jump to latest works; a streamed reply
renders with **zero** script/img/iframe/anchor nodes in the transcript.

### Paths changed by THIS row (worktree, uncommitted; index untouched)

New: `packages/core/src/markdown/{markdown.ts,index.ts,markdown.test.ts}`,
`apps/web/src/components/{Markdown.tsx,Sheet.tsx}`,
`apps/web/src/screens/chat/{TranscriptPanel,Composer,SessionControls,RememberPanel,IncognitoPanel}.tsx`,
`apps/web/e2e/shell.spec.ts`, `apps/mobile/components/Markdown.tsx`.
Modified: `packages/core/src/index.ts`, `packages/core/src/i18n/messages.ts`
(additive keys only), `apps/web/src/App.tsx`,
`apps/web/src/screens/ChatScreen.tsx`, `apps/web/src/tokens.ts`,
`apps/web/src/styles.css`, `apps/mobile/app/_layout.tsx`,
`apps/mobile/app/workspace/[workspaceId].tsx`,
`apps/mobile/app/session/[workspaceId]/[sessionId].tsx`,
`apps/mobile/components/ChatTranscript.tsx`,
`apps/mobile/components/SessionList.tsx`, this entry.
Untouched: every existing e2e spec and assertion, the fake provider and its
recorder, all guards, `package.json`/lockfile, `DIRECTOR.md`, ADRs, and
`apps/mobile/expo-env.d.ts`. Label notes: the rail's create button keeps the
accepted, test-pinned `'New session'` string (the plan's "New chat" wording
would rename an accepted tested string), and Providers keeps its accepted
`'Back to workspaces'` back label inside the sheet — the sheet's Close/
Escape is the return-to-chat path.

### Migration / privacy impact

**None — explicitly:** no document version, schema, index, export or
storage-port change; no draft, transport, crypto or readiness logic touched;
Markdown is parsed and rendered purely client-side with no network, no
remote images, no embeds, no automatic URL fetch (links open only on an
explicit user press of a scheme-checked href); no new dependency, script or
lifecycle grant; the search stub performs no reads.

### Remaining human (device) evidence — not claimed here

Chromium proves the web behavior. On Android/iOS the following stay
owner-side device evidence: rotation, real safe areas, the modal-sheet
dismiss gesture, real TalkBack/VoiceOver rendering of the new semantics,
hardware-keyboard Enter/Shift+Enter and IME behavior (the RN composer wires
the same `canSend` decision and `selectable` code copy), and the 44 pt/48 dp
walkthrough at large accessibility text.

### Next eligible task and open owner gates

Next ungated: **plan step 14** (local chat search) — the rail's Search
affordance is already its entry point. Steps 8, 10, 11, 12 and 17 still
await owner gate **B**; steps 9, 15, 16 await **C**; 19/20 await D-files;
23/24 await D-search; 26/29 await **E**.

### Explicit non-claims

No acceptance criterion (C1–C10) is claimed. The offline fakes and the
loopback Chromium run are not live-provider or device proof, and the search
stub performs no search.

---

## Entry 14 — Local saved-chat search, bounded scans and corpus measurement (plan step 14 / checklist 3.3)

Date: 2026-12-27 (local, SEAST). Row: `row-1` of run
`run-my5h18qm-orchestrator-work`. Offline product-code and evidence row on
HEAD `466967e4785b20e4579218c42515d0fef66142d8`, with the earlier uncommitted
family-chat work preserved. Worktree changes only: no staging, commit, amend,
reset, stash, revert or push; the existing 74-path index was not altered.
No dependency, manifest, lockfile, `.npmrc`, lifecycle, private-data, provider
or telemetry change was made.

### Reproductions and fixes

1. A disposable copy of the index-version normalization/engine was tested with
   the new boundary assertions. `corepack pnpm exec vitest run
packages/core/src/search/index-prefix-regression.tmp.test.ts` exited **1**
   with **2 failed**: the old fold returned `a😀` instead of `a` at a UTF-16
   boundary, and the old total-body-budget path returned one out-of-budget
   match. The temporary source/test files were removed; the real index and
   worktree were not used for this negative control.
2. The retained regressions were then run against the pre-fix worktree:
   `corepack pnpm exec vitest run packages/core/src/search/search.test.ts
packages/storage/src/search/repository-corpus.test.ts` exited **1** with
   **5 failed** (three core and two storage). They reproduced quoting raw text
   beyond a truncated fold, splitting a surrogate pair in snippet context, an
   early empty metadata page reported as complete, and failed workspace
   listings reported with `partial=false` on both stores.
3. Fixes preserve the existing two-tier design: never consume half a surrogate
   pair; carry the consumed raw prefix in `FoldedText`; bound snippet context
   to that prefix and to whole surrogate pairs; enforce the remaining total
   body budget; propagate incomplete metadata pages as `partial`; and mark an
   early empty page partial instead of claiming a complete scan. The existing
   surrogate fix, total-budget fix, paged ordering and shell invalidation
   changes were retained and strengthened, not weakened.

### Search behavior and privacy evidence

- Metadata is read first through the existing encrypted workspace repository;
  body reads go only through the existing encrypted session repository. The
  corpus is scoped to caller-supplied workspace IDs, sorted by
  `updatedAt DESC, id ASC`, and never invents project storage.
- Core and real-store tests cover title, body, archive-state and
  `recoverableDeleted` seam matches; archived inclusion/exclusion; deleted
  records absent from both tiers; result limits/truncation; partial reads;
  stable paged ordering; cancellation; and unchanged stored revisions after a
  full scan. No current store produces a deletion tombstone, so deleted
  sessions are not recoverable by search.
- Web supports visible current/all-workspace scope and archived inclusion;
  native exposes its current-workspace scope and archived inclusion. Query,
  scope/option changes, cancellation, lock/unmount and stale gate tokens
  invalidate old work. Results distinguish idle, refused, cancelled, partial,
  truncated and limited states.
- Incognito records are structurally unreachable because they never enter the
  repository ports. The storage suite proves an unstored incognito-shaped
  payload cannot match; Chromium proves an unsent incognito draft does not
  appear in local results. Deleting a saved chat removes it from subsequent
  results.
- Local search is explicitly labeled as device-only and is not the gated
  provider web-search feature. No search module imports a transport or fetch
  path. Both Chromium search tests recorded **zero fake-provider requests**;
  storage snapshots stayed unchanged. `check:purity` passed all 25
  effective-config negatives, including core/storage/web/mobile fetch and
  beacon refusals. No external network request was made by this row.

### Large-corpus measurement

`corepack pnpm corpus:measure` exited **0** in **8 s** against the verified
500-session synthetic corpus (10 workspaces). Final output:

- artifact: 937,984 bytes; measured workspace page: 50 sessions, page size 50;
- page query: **1.037 ms median of 5** (minimum 0.713 ms);
- local search: **266.161 ms median of 3** (minimum 259.375 ms);
- local search scanned **500 metadata rows and 500 decrypted bodies**, found
  **500 matches**, returned the bounded **50 results**, with
  `partial=false` and `truncated=true`;
- visible window: **0.0008 ms per call over 1000 runs**.

The measurement uses only the local SQLite artifact and synthetic text; it
makes no provider request. An initial measurement query containing `corpus`
correctly matched workspace metadata and therefore did not exercise bodies;
it was replaced with the body-only synthetic term `generated`, retaining the
same 500-body/500-match assertions.

### Focused and browser verification

- `corepack pnpm build:packages && corepack pnpm exec vitest run
packages/core/src/search/search.test.ts
packages/storage/src/search/repository-corpus.test.ts
packages/storage/src/store/session-page.test.ts
packages/core/src/i18n/messages.test.ts` — exit **0**, **11 s**, **4 files /
  75 tests passed**.
- `corepack pnpm --filter @pi-mobile/web exec playwright test
e2e/local-search.spec.ts` — exit **0**, **2 Chromium tests passed**.
- `corepack pnpm lint` — final exit **0**, **11 s**. An intermediate lint run
  found an unused initial assignment in the new engine code; that assignment
  was removed and lint was rerun successfully.
- `corepack pnpm typecheck` — exit **0**, **23 s**, including web and mobile.

### Full serial offline verification

Run serially from the repository root after the final formatting pass. Every
command exited on its own; no skipped, pending or hung work is counted as a
pass.

- `corepack pnpm lint` — exit **0**, **11 s**.
- `corepack pnpm typecheck` — exit **0**, **23 s**.
- `corepack pnpm test` — exit **0**, **11 s**; **81 files, 1318/1318 tests
  passed**.
- `corepack pnpm check:storage-fixtures` — exit **0**, **8 s**; 8 fixture
  entries matched.
- `corepack pnpm corpus:check` — exit **0**, **11 s**; 10 workspaces and 500
  sessions matched the manifest.
- `corepack pnpm build` — exit **0**, **12 s**; web build and dist check
  passed, 456 emitted files.
- `corepack pnpm check:dist` — exit **0**, **1 s**; 456 emitted files, no
  test-support leak.
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **75 s**;
  **36 Chromium tests passed**.
- `corepack pnpm format:check` — exit **1**, **10 s**; the sole flagged file is
  the inherited, protected `apps/mobile/expo-env.d.ts`. The earlier additional
  `packages/core/src/i18n/messages.ts` formatting finding was fixed and the
  complete block was rerun; that generated mobile file was not edited. A
  post-append recheck also exited **1** in **10 s** with the same sole file.
- `corepack pnpm check:docs` — exit **0**, **4 s**; capability matrix unchanged
  (5807 bytes, SHA-256 `4b6f575d…4e8fb9`).
- `corepack pnpm check:repo` — exit **0**, **1 s**; all repository checks
  passed.
- `corepack pnpm check:fixtures` — exit **0**, **4 s**; 85 files and 9 reviewed
  findings matched.
- `corepack pnpm check:guards` — exit **0**, **19 s**; all disposable-repo
  positive and negative probes passed.
- `corepack pnpm check:purity` — exit **0**, **2 s**; all 25 negatives passed.
- `corepack pnpm check:process-tree` — exit **0**, **4 s**; teardown and
  immediate-exit probes passed.
- `corepack pnpm check:expo` — exit **0**, **16 s**; config identity and offline
  Android export passed with confirmed teardown.

### Paths

Row-owned worktree edits/new files (the index was not changed):

- `apps/mobile/components/SearchPanel.tsx`
- `apps/web/src/screens/SearchPanel.tsx`
- `apps/web/e2e/local-search.spec.ts` (new)
- `packages/core/src/i18n/messages.ts` (formatting only)
- `packages/core/src/search/engine.ts`
- `packages/core/src/search/normalize.ts`
- `packages/core/src/search/search.test.ts`
- `packages/storage/src/search/repository-corpus.ts`
- `packages/storage/src/search/repository-corpus.test.ts`
- `tooling/corpus/measure.mjs`

Pre-existing staged step-14 integration reviewed and preserved, not staged or
otherwise altered by this row: `apps/mobile/app/workspace/[workspaceId].tsx`,
`apps/web/src/App.tsx`, `apps/web/src/screens/ChatScreen.tsx`,
`apps/web/src/styles.css`, `apps/web/e2e/shell.spec.ts`,
`packages/core/src/index.ts`, `packages/core/src/search/gate.ts`,
`packages/core/src/search/index.ts`, and `packages/storage/src/index.ts`.
Earlier family-chat paths outside this list remain untouched.

### Migration, privacy and recovery impact

No stored document version, schema, export, storage port or migration changed.
Decrypted metadata is flattened only for the lifetime of a per-run in-memory
corpus; decrypted bodies are transient scan inputs, with no plaintext search
index, cache, log or durable query record. Existing encrypted records and
revisions remain recoverable; failed listing/body reads are surfaced as
partial rather than silently treated as empty. No new secret, personal data,
fixture or network endpoint was introduced.

### Remaining human evidence and next eligible task

Chromium and offline Node/SQLite/IndexedDB evidence do not prove Android/iOS
search, lock, cancellation, incognito or large-text behavior on physical
devices. Owner/device evidence (H4) and separately authorized live-provider
evidence (H5/H6) remain pending; no live provider was called. Owner hygiene
and security review (H1–H3) also remains pending.

Next eligible product task is **plan step 15 only after owner decision C is
recorded**; it remains gated. Provider-hosted web search remains separately
gated by D-search (steps 23–25) and was not enabled. No acceptance criterion
(C1–C10), owner decision, device result or live-provider result is claimed.

---

## Entry 15 — Local two-prefix hosting rehearsal, artifact/cache scans and forward-fix evidence (plan step 28 / checklist 8.1)

Date: 2026-12-27 (local, SEAST). Row: `row-1` of run
`run-my5lnbkh-orchestrator-work`. Pre-feature rehearsal/documentation only on
HEAD `466967e4785b20e4579218c42515d0fef66142d8` plus the preserved uncommitted
family-chat work. Worktree changes only: no staging, commit, amend, reset,
stash, revert or push. The pre-existing 74-path index stayed byte-identical
(`git write-tree` `587db2d3cc33931581bfa2481ce1a30a1137c453`; cached diff hash
`0724f5f3272f3a31c21b91966329380af626ff35` before and after). `DIRECTOR.md`
stayed at SHA-256 `8a735d3daf1bdf2b22e4154269b7670f00c535e1fc210a102b79ea7f982f2138`.
No dependency, manifest, lockfile, `.npmrc`, lifecycle, private-data, provider,
telemetry or publication change was made. The acceptance log is updated and
this repair round adds `tooling/check-artifact.mjs` and
`tooling/check-artifact.test.mjs`; all other harness scripts and synthetic
browser profiles were disposable and are not retained in the repository.

### Loopback discipline and both-prefix rehearsal

The exact built `apps/web/dist` was served by a disposable Node static server,
bound only to `127.0.0.1`, with no fallback-port selection:

| Case                    | App URL                             | Strict port | Fake provider            |
| ----------------------- | ----------------------------------- | ----------- | ------------------------ |
| proposed project prefix | `http://127.0.0.1:43181/pi-mobile/` | 43181       | `http://127.0.0.1:43998` |
| root                    | `http://127.0.0.1:43182/`           | 43182       | `http://127.0.0.1:43998` |

The existing strict-port baseline (Chromium preview 4173 and fake provider 8787) was left intact and was used only by the repository's own focused/full
Playwright runs. Both disposable rehearsal servers were stopped before the
serial clean/build block. Browser contexts and their IndexedDB/vault data were
ephemeral and synthetic; no real credential, personal record, export or private
path was used.

For **both** prefixes, Chromium proved direct open and reload of the vault
entry, 200 responses with correct MIME types for the hashed JS and CSS under
the same prefix, and the existing state-based Back path from Providers to the
chat and then to **Select workspace** without a URL change. The app has no URL
route/history implementation; browser deep-link/back history and offline
history remain pending rather than being inferred from the internal Back
buttons. Each run made six requests, all to its own app origin, with zero
external origins, request failures or console errors.

The existing concurrent-tab journey also passed: the focused
`model-selection.spec.ts` run passed **1/1**, and the full Chromium run passed
its concurrent-edit case. The second tab's conflicting write surfaced the
reload-and-retry conflict; the stale name did not overwrite the newer record
and the saved model choice survived. This is revision-conflict evidence, not
an offline/update claim.

### Pre-feature PWA items explicitly pending

The artifact contains only `index.html` and two hashed static assets. There is
no `public/` payload, manifest, icon, service worker or worker scope. The
rehearsal requested `manifest.webmanifest`, `icon.svg` and `sw.js` under both
prefixes; each returned **404**. Chromium reported **0 CacheStorage keys** and
**0 service-worker registrations** in both disposable contexts. Therefore:

- manifest, start URL/scope, icons and installability: **pending**;
- service worker, worker scope, offline boot/offline history and safe-update
  prompting: **pending**;
- a versioned static-asset cache allowlist and update/stale-worker behavior:
  **pending**;
- production hosting decision E, explicit deployment base/headers and
  publication: **pending owner action**.

No cache interception exists to exercise. The empty CacheStorage and absent
worker prove that this build does **not** cache static or provider traffic;
they do not prove offline caching. Only the three unversioned-entry/versioned-
asset static files were served, and no generated export, transcript,
authorization or provider response entered a cache.

### Artifact, cache and network scans

The final artifact has **3 files**. Its reproducible packaging digest is
SHA-256 `fa13d74c049de7e0ea8b06924efb249a43d9ef38f7526c3220383d041305b358`
over the sorted per-file `sha256sum` output. Per-file hashes:

| File                        | SHA-256                                                            |
| --------------------------- | ------------------------------------------------------------------ |
| `assets/index-C8zPB9Ag.css` | `c03797b9f503a4d902c86a0bcce8f20db52f0c78875505267799f67a12dadb79` |
| `assets/index-DWmJmdtK.js`  | `61fa62ad33406a64ba72c18535d8fee6699de4f01870b4f4ef1e55b421e6e8ea` |
| `index.html`                | `d90cbe84faab3d68d90d896ca10084267e44de357ef46d64baaff76e2142a827` |

The artifact-specific scanner exited **0** with no findings for known fixture
credential literals, private-key/token/secret-ref/bearer shapes, deployment
secret names, private absolute/harness paths, URL userinfo, source maps,
exports, JSONL, databases or env files. A second replay used the built shared
scanner on all nine reviewed scanner-positive fixture findings and searched
for each exact finding in the artifact: **9/9 absent**, exit **0**, without
printing fixture material. CacheStorage was empty and no worker existed.
Static URL literals found were only library documentation/schema origins
(`json-schema.org`, `w3.org`, `react.dev`); runtime request capture found no
request to any of them.

The repair-round method is `node tooling/check-artifact.mjs --dist
apps/web/dist --cache <disposable-cache>`. It runs the shared
`scanExportText` over every complete file first and retains every raw finding.
A TypeScript AST classifier suppresses only proven non-literal JavaScript
contexts: optional-schema calls, boolean prefix expressions, one/two-character
minified identifiers, and a conditional selecting between two known credential
header names. Every other finding, parse/read error, truncation, private path,
export-looking file or deployment-secret marker remains unresolved and fails
closed. No scanner rule, fixture exception or allowlist was broadened.

Redacted AST review proved the five raw matches benign: four were non-literal
property initializers (optional-schema calls, a boolean prefix and a short
minified identifier), and one was a conditional selecting header names rather
than credential values. The fresh-build report retained `rawFindingCount=5`
and `benignCount=5`, with `unresolved=[]`, `errors=[]` and `clean=true`; the
scan exited **0**. `node --test tooling/check-artifact.test.mjs` exited **0**
with **4/4 tests passed**, including literal credential, header, token, PEM,
JWT, long-identifier, parse-error and cache negative controls. A disposable
cache negative control exited **1** with an unresolved `scan.credential-json`;
removing only that synthetic control returned the final scan to exit **0**.
No secret material was printed or retained.

Provider Test and Send were exercised from both app origins against the
synthetic loopback fake. Each origin produced one CORS preflight and two POSTs
(explicit Test and chat Send) to `/v1/chat/completions` on
`127.0.0.1:43998`; Test passed and a streamed reply arrived in both cases.
There were **zero external origins**. The fake recorded method/path/origin
only, never request bodies or header values. Source composition and the
focused transport suite kept provider connections inside
`packages/storage/src/transport`: **9 files, 146/146 tests passed**. The full
purity block below additionally passed all **25** effective-config negatives.

### Newer-schema refusal and tested forward-fix path

The focused contract/storage run passed **3 files, 67/67 tests**. It proved
that a previous client refuses an unknown newer product document with
`UnsupportedSchemaVersion` / `newer-version` at `schemaVersion`, without a
partial read or guessed projection. It also refused newer storage revision 4
and downgrade/invalid revisions without changing the existing database.

For record preservation, disposable SQLite and IndexedDB harnesses migrated
checked-in v1 fixture rows forward; canonical workspace/session/vault row
dumps remained identical. Injected step failures left the previous revision,
schema objects and every prior row intact and readable. Thus the tested
recovery path is a **forward fix**, not a destructive artifact rollback:

1. Package only the reviewed three-file web distribution, record its digest,
   and reject source maps, tests, fixtures, exports, private roots,
   credentials and deployment configuration.
2. Keep the previous artifact for diagnosis, but never downgrade a newer
   stored schema or guess at unknown fields. A previous client must visibly
   refuse it; the newer client applies only registered forward migrations in
   one transaction per adapter and revalidates.
3. If migration fails, retain the previous revision and rows and surface the
   failure. Do not delete or rewrite records to make an old artifact fit.
4. Owner incident action remains to disable a bad build, preserve redacted
   evidence/digest, revoke any exposed keys at the provider and notify affected
   users. No production rollback, publication or incident was performed.

### Commands and results

Rehearsal-focused commands, serially from the repository root:

| Command                                                                                                                                                              | Exit  | Wall      | Result                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | --------- | ------------------------------------------------ |
| `corepack pnpm build` (initial artifact)                                                                                                                             | 0     | 11 s      | 456 emitted files; dist check passed             |
| disposable two-prefix Chromium rehearsal                                                                                                                             | 0     | 2 s       | both prefixes passed; caches/worker empty        |
| `corepack pnpm --filter @pi-mobile/web exec playwright test e2e/model-selection.spec.ts`                                                                             | 0     | 9 s       | **1 passed**, including concurrent edit          |
| disposable two-origin provider Test/Send rehearsal                                                                                                                   | 0     | 3 s       | both passed; only `127.0.0.1:43998`              |
| artifact-specific and exact-fixture replay scans                                                                                                                     | 0 / 0 | <1 s each | no targeted finding; 9/9 fixture findings absent |
| `corepack pnpm exec vitest run packages/storage/src/transport`                                                                                                       | 0     | 3 s       | **9 files, 146 tests passed**                    |
| `corepack pnpm exec vitest run packages/core/src/contracts/documents.test.ts packages/storage/src/schema.test.ts packages/storage/src/store/indexeddb-store.test.ts` | 0     | 2 s       | **3 files, 67 tests passed**                     |

Full offline verification, serially from the repository root:

| #   | Command                                          | Exit  | Wall | Result                                                   |
| --- | ------------------------------------------------ | ----- | ---- | -------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0     | 10 s | eslint clean                                             |
| 2   | `corepack pnpm typecheck`                        | 0     | 21 s | all projects clean                                       |
| 3   | `corepack pnpm test`                             | 0     | 10 s | **81 files, 1318/1318 tests passed**                     |
| 4   | `corepack pnpm check:storage-fixtures`           | 0     | 6 s  | 8 fixture entries matched                                |
| 5   | `corepack pnpm corpus:check`                     | 0     | 11 s | 10 workspaces / 500 sessions matched                     |
| 6   | `corepack pnpm build`                            | 0     | 10 s | web build and inline dist check passed                   |
| 7   | `corepack pnpm check:dist`                       | 0     | 1 s  | **456 emitted files**, no test-support leak              |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0     | 73 s | **36 Chromium tests passed**                             |
| 9   | `corepack pnpm format:check`                     | **1** | 9 s  | sole flagged file: inherited `apps/mobile/expo-env.d.ts` |
| 10  | `corepack pnpm check:docs`                       | 0     | 5 s  | matrix unchanged, 5807 bytes, SHA-256 `4b6f575d…e8fb9`   |
| 11  | `corepack pnpm check:repo`                       | 0     | 1 s  | all repository checks passed                             |
| 12  | `corepack pnpm check:fixtures`                   | 0     | 4 s  | 85 files / 9 reviewed findings matched                   |
| 13  | `corepack pnpm check:guards`                     | 0     | 20 s | all disposable positive/negative probes passed           |
| 14  | `corepack pnpm check:purity`                     | 0     | 2 s  | all **25** negatives passed                              |
| 15  | `corepack pnpm check:process-tree`               | 0     | 5 s  | teardown and immediate-exit probes passed                |
| 16  | `corepack pnpm check:expo`                       | 0     | 18 s | config identity and offline Android export passed        |

### Repair-round final verification

The repair round reran the complete serial block after adding the precise
scanner and its tests. Every command exited on its own; no skipped, pending or
hung work is counted as a pass.

| #   | Command                                          | Exit  | Wall | Result                                                   |
| --- | ------------------------------------------------ | ----- | ---- | -------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0     | 7 s  | eslint clean                                             |
| 2   | `corepack pnpm typecheck`                        | 0     | 13 s | all projects clean                                       |
| 3   | `corepack pnpm test`                             | 0     | 8 s  | **81 files, 1318/1318 tests passed**                     |
| 4   | `corepack pnpm check:storage-fixtures`           | 0     | 4 s  | 8 fixture entries matched                                |
| 5   | `corepack pnpm corpus:check`                     | 0     | 7 s  | 10 workspaces / 500 sessions matched                     |
| 6   | `corepack pnpm build`                            | 0     | 8 s  | web build and inline dist check passed                   |
| 7   | `corepack pnpm check:dist`                       | 0     | 1 s  | **456 emitted files**, no test-support leak              |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0     | 56 s | **36 Chromium tests passed**                             |
| 9   | `corepack pnpm format:check`                     | **1** | 5 s  | sole flagged file: inherited `apps/mobile/expo-env.d.ts` |
| 10  | `corepack pnpm check:docs`                       | 0     | 3 s  | matrix unchanged                                         |
| 11  | `corepack pnpm check:repo`                       | 0     | 1 s  | all repository checks passed                             |
| 12  | `corepack pnpm check:fixtures`                   | 0     | 3 s  | 85 files / 9 reviewed findings matched                   |
| 13  | `corepack pnpm check:guards`                     | 0     | 16 s | all disposable positive/negative probes passed           |
| 14  | `corepack pnpm check:purity`                     | 0     | 1 s  | all **25** negatives passed                              |
| 15  | `corepack pnpm check:process-tree`               | 0     | 4 s  | teardown and immediate-exit probes passed                |
| 16  | `corepack pnpm check:expo`                       | 0     | 13 s | config identity and offline Android export passed        |

Later checks in the block clean `apps/web/dist`; a post-block
`corepack pnpm build` exited **0 in 7 s**. The final precise artifact/cache
scan then exited **0 in 1 s** with the five raw findings retained and
classified, zero unresolved findings and an empty disposable clean cache.
The inherited protected Expo type-file formatting failure was not edited or
hidden. A post-append `corepack pnpm format:check` exited **1 in 6 s** with
the same sole flagged file, `apps/mobile/expo-env.d.ts`.

### Migration, privacy and recovery impact

No product schema, storage port, migration, export, transport or UI source was
changed by this row. No real data was migrated. All migration/rollback proofs
used disposable databases and synthetic/checked-in fixture rows. The rehearsal
created only ephemeral synthetic vault/workspace/provider state. No plaintext
secret, personal content, data export, telemetry or unintended outbound call
was introduced. Provider traffic remained confined to the reviewed loopback
destination; caches remained empty.

### Remaining owner/device/live evidence and next eligible task

Owner hygiene/security/fixture/staging review (H1–H3), physical-device and
installed-PWA evidence (H4), separately authorized live-provider checks
(H5), and family-device/home-server verification (H6) remain pending. Real
HTTPS hosting, delivered response headers, manifest/icons/worker scope,
offline boot/history, safe updates and stale-worker behavior also remain
pending. Android/iOS and cross-platform readiness are not claimed.

Next eligible action is **owner review of this rehearsal and hosting decision
E**. Plan step 26 (PWA implementation) and step 29 (release evidence) remain
gated/pending; this row did not choose E, enable a workflow or publish.

### Explicit non-claims

No acceptance criterion (C1–C10), owner decision, hosted result, physical-
device result or live-provider result is claimed. The precise artifact/cache
scan retains and reviews all five raw code-fragment findings and has zero
unresolved findings; the targeted artifact and exact-fixture scans also passed.
---

## Entry 16 — Memory export, manual protection and redacted support previews (plan step 22 / checklist 6.2)

Date: 2026-12-27 (local, SEAST). Row: `row-1` of run
`run-my5zzb0r-orchestrator-work`, attempt `row-1-attempt-my60259p-1`.
Worktree changes only; nothing was staged, committed, amended, reset, stashed,
reverted or pushed. The pre-existing index remained byte-identical: `.git/index`
SHA-256 was `98630f200f562c5d80f8b8a7e28c7ee074ce0b87135f6c7a874bb73a4b452cf8`
before and after. `DIRECTOR.md`, `.pi/`, `agent/`, private data and
`apps/mobile/expo-env.d.ts` were not edited. No dependency, lifecycle grant,
`.npmrc`, lockfile, telemetry, provider call, real key or private data was added.

### Reproduction and implementation

The first focused regression run,
`corepack pnpm exec vitest run packages/core/src/memory/export.test.ts packages/core/src/security/support-bundle.test.ts packages/storage/src/transport/session-lock.test.ts`,
exited **1 in 1.43 s**: the memory and support modules were absent and
`clearSession` was not a function. Those synthetic regressions remain in the
worktree. The implementation adds:

- one-record portable `memory/<id>.md` Markdown export with preview before
  explicit web download or native share; viewer/edit/delete/retention controls
  remain intact, and both shells explain that memory enters future context
  snapshots while deleting source memory does not erase earlier chat snapshots;
- manual use of the existing vault `lock()` only. Web and native compositions
  clear session-only secret slots and destroy the live vault key; route/chat
  cleanup aborts controllers and discards turn identities, drafts, incognito
  payloads and unsaved reply recoveries. No auto-lock, biometric/PIN or new key
  model was added. Confirmed clear-local-data uses the existing destructive
  reset path;
- a fixed-projection redacted support preview containing only numeric aggregate
  counts, fixed platform/state metadata, numeric semantic version and recovery
  guidance. Keys, secret refs, prompts, transcripts, attachments, memory bodies,
  raw provider errors and private paths have no input representation. A
  store-only ZIP is created only after preview and complete-file/final-byte
  secret scans; web has an explicit download. Native has the same offline
  preview but **no native ZIP file export** because no approved file-sharing
  dependency/path exists; no text substitute was exported;
- local-only backup/recovery guidance. Support bundles are diagnostics, not a
  backup. Existing vault unlock/reset, stale-tab conflict and missing-key
  refusals were preserved; no signup, hosted database or mandatory sync was
  introduced.

### Changed paths

Modified: `packages/core/src/memory/index.ts`,
`packages/core/src/security/index.ts`, `packages/core/src/i18n/messages.ts`,
`packages/core/src/i18n/messages.test.ts`, `packages/storage/src/ports.ts`,
`packages/storage/src/vault/vault.ts`,
`packages/storage/src/transport/secrets.ts`,
`packages/storage/src/transport/secrets.test.ts`, `apps/web/src/App.tsx`,
`apps/web/src/lib/storage.ts`, `apps/web/src/screens/ChatScreen.tsx`,
`apps/web/src/screens/MemoryScreen.tsx`, `apps/mobile/app/_layout.tsx`,
`apps/mobile/app/memory/index.tsx`,
`apps/mobile/app/session/[workspaceId]/[sessionId].tsx`,
`apps/mobile/app/workspace/[workspaceId].tsx`,
`apps/mobile/app/workspace/index.tsx`, `apps/mobile/components/VaultGate.tsx`,
`apps/mobile/lib/storage.ts`, `apps/mobile/lib/incognito-store.ts`.
Added: `packages/core/src/memory/export.ts`,
`packages/core/src/memory/export.test.ts`,
`packages/core/src/security/support-bundle.ts`,
`packages/core/src/security/support-bundle.test.ts`,
`packages/storage/src/transport/session-lock.test.ts`,
`apps/web/src/screens/SupportScreen.tsx`, `apps/web/e2e/privacy.spec.ts`,
`apps/mobile/app/privacy.tsx`, `apps/mobile/lib/recovery-store.ts`, and this
appended entry.

### Verification (serial, from the repository root)

| Command                                           |  Exit | Result                                                                    |
| ------------------------------------------------- | ----: | ------------------------------------------------------------------------- |
| Initial focused regression command above          | **1** | 3 failed suites/tests; expected missing-feature reproduction, 1.43 s      |
| Focused memory/support/session/secrets Vitest run |     0 | **50 passed**, 2.08 s                                                     |
| `corepack pnpm lint`                              |     0 | clean after correcting two new lint findings                              |
| `corepack pnpm typecheck`                         |     0 | core, storage, web and mobile clean                                       |
| `corepack pnpm test`                              |     0 | **84 files, 1327/1327 tests**, 6.11 s                                     |
| `corepack pnpm build`                             |     0 | web build and dist check, 464 emitted files                               |
| `corepack pnpm check:dist`                        |     0 | 464 emitted files; no test-support/sentinel leak                          |
| `corepack pnpm check:storage-fixtures`            |     0 | 8 fixture entries matched                                                 |
| `corepack pnpm check:docs`                        |     0 | matrix unchanged, 5807 bytes, SHA-256 `4b6f575d…e8fb9`                    |
| `corepack pnpm check:repo`                        |     0 | all repository checks passed                                              |
| `corepack pnpm check:fixtures`                    |     0 | 85 files and 9 reviewed findings matched                                  |
| `corepack pnpm check:guards`                      |     0 | all disposable positive/negative probes passed                            |
| `corepack pnpm check:purity`                      |     0 | all 25 effective-config negatives passed                                  |
| `corepack pnpm check:process-tree`                |     0 | teardown and immediate-exit probes passed                                 |
| `corepack pnpm check:expo`                        |     0 | config identity and offline Android export passed                         |
| `corepack pnpm --filter @pi-mobile/web test:e2e`  |     0 | **39 Chromium tests passed**, including the 3 new privacy journeys; 1.1 m |
| `corepack pnpm format:check`                      | **1** | sole flagged file: inherited `apps/mobile/expo-env.d.ts`; untouched       |

Two intermediate privacy-spec runs exited **1** because of test selectors (a
duplicate `<pre>` match and Chromium's slash-to-underscore download-name
sanitization), not product failures; the corrected spec then passed 3/3 and the
full suite passed 39/39. An independent synthetic archive was generated with
the built core and checked using `unzip -t` plus `unzip -Z1`: exit **0**, exactly
`diagnostics.json` and `README.md`, no errors. The disposable archive was
removed. No network was used for these checks.

### Migration, privacy and recovery impact

No stored document version, schema, migration, transport or durable ciphertext
format changed. Memory Markdown export intentionally includes the inspected
memory body only after explicit user action; it is separate from diagnostics.
Support exports contain aggregate counts and fixed guidance only. Manual lock
preserves durable data while clearing live plaintext/session state; confirmed
local-data clearing deletes local records through the existing reset path.
Incognito remains zero-durable-write. Native ZIP file export, physical-device
lock/recovery, suspension/backgrounding, browser eviction, offline reading,
missing-key recovery and stale-tab/update behavior remain **owner/device
evidence pending**, not passes.

### Remaining owner/device evidence and next eligible task

Owner hygiene/security/fixture/staging review (H1–H3), physical Android/iOS and
installed-PWA evidence (H4), separately authorized live-provider checks (H5)
and family-device/home-server verification (H6) remain pending. Native ZIP file
export requires a separately reviewed native file-sharing path; it was not
implemented under this row's no-new-dependency constraint. Next eligible action
is owner review of this entry and the existing lock-model decision; no owner
decision or acceptance criterion is inferred.

### Explicit non-claims

No C1–C10 acceptance, owner decision, hosted result, physical-device result,
live-provider result, offline-reading result or native ZIP export result is
claimed.

---

## Entry 17 — Native support export control repair (repair round, plan step 22)

Date: 2026-12-27 (local, SEAST). Attempt: `row-1-attempt-my61kgbh-2`.
Worktree changes only; the staged index remained byte-identical at SHA-256
`98630f200f562c5d80f8b8a7e28c7ee074ce0b87135f6c7a874bb73a4b452cf8`.
Earlier acceptance entries were preserved.

`apps/mobile/app/privacy.tsx` previously showed an enabled Export button that
only set `support.nativeUnavailable`. The control is now permanently disabled
with a no-op handler, while the redacted preview and unavailable explanation
remain visible. No native file-sharing API was imported and no manifest,
lockfile, dependency, lifecycle, or generated Expo file was changed.

**Native `support-bundle.zip` file export remains blocked on an owner-approved
native file-sharing path/dependency.** It is not implemented or claimed.

### Repair-round verification

- `corepack pnpm exec vitest run packages/core/src/security/support-bundle.test.ts packages/core/src/security/export-scan.test.ts packages/storage/src/transport/session-lock.test.ts` — exit **0**, **41 tests**, 742 ms.
- `corepack pnpm lint` — exit **0**. The first post-edit `corepack pnpm typecheck` exited **1** with TS2741 because the shared button requires `onPress`; adding the disabled no-op handler made the final typecheck exit **0**.
- `corepack pnpm test` — exit **0**, **84 files / 1327 tests**, 6.27 s.
- `corepack pnpm build` — exit **0**, 9 s; `corepack pnpm check:dist` — exit **0**, 1 s; `corepack pnpm check:storage-fixtures` — exit **0**, 6 s; `corepack pnpm check:docs` — exit **0**, 4 s.
- `corepack pnpm check:repo` — exit **0**, 1 s; `corepack pnpm check:fixtures` — exit **0**, 4 s; `corepack pnpm check:guards` — exit **0**, 15 s; `corepack pnpm check:purity` — exit **0**, 2 s; `corepack pnpm check:process-tree` — exit **0**, 5 s; `corepack pnpm check:expo` — exit **0**, 16 s.
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **39 Chromium tests**, 53.8 s test run / 62 s command.
- `corepack pnpm format:check` — exit **1**, sole inherited `apps/mobile/expo-env.d.ts`; untouched.

No device, hosted, live-provider, offline-reading, or acceptance-criterion
evidence is claimed. Physical-device lock/recovery and the other owner/device
items listed in Entry 16 remain pending.

---

## Entry 18 — Parent plan-wide verification and policy-blocked row disposition

Date: 2026-12-27 (local, SEAST). Run `run-my5zzb0r-orchestrator-work`, row 1,
final attempt `row-1-attempt-my61kgbh-2`. The row was closed as
`policy_undone`, **not accepted**, because native `support-bundle.zip` file
export requires an owner-approved native file-sharing path/dependency. No
accepted row or completed native export is claimed.

Candidate HEAD was `466967e4785b20e4579218c42515d0fef66142d8`. The staged
index SHA-256 was `98630f200f562c5d80f8b8a7e28c7ee074ce0b87135f6c7a874bb73a4b452cf8`
before and after the serial verification; 78 staged paths were preserved. No
staging, commit, history operation, dependency, lockfile or generated Expo
file change was made by this parent verification.

The complete plan `## Verification` block was run serially from the repository
root. Each command exited on its own; results and wall times are recorded from
the actual commands:

- `corepack pnpm lint` — exit **0**, **11 s**.
- `corepack pnpm typecheck` — exit **0**, **24 s**.
- `corepack pnpm test` — exit **0**, **13 s**; **84 files / 1327 tests passed**.
- `corepack pnpm check:storage-fixtures` — exit **0**, **7 s**; 8 entries matched.
- `corepack pnpm corpus:check` — exit **0**, **12 s**; 10 workspaces / 500 sessions matched.
- `corepack pnpm build` — exit **0**, **12 s**; web build and dist check passed, 464 emitted files.
- `corepack pnpm check:dist` — exit **0**, **1 s**; 464 emitted files, no test-support leak.
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **69 s**; **39 Chromium tests passed**.
- `corepack pnpm format:check` — exit **1**, **7 s**; sole flagged file is the inherited, untouched `apps/mobile/expo-env.d.ts`.
- `corepack pnpm check:docs` — exit **0**, **3 s**; capability matrix unchanged.
- `corepack pnpm check:repo` — exit **0**, **1 s**; all repository checks passed.
- `corepack pnpm check:fixtures` — exit **0**, **3 s**; 85 files / 9 reviewed findings matched.
- `corepack pnpm check:guards` — exit **0**, **14 s**; all disposable positive and negative probes passed.
- `corepack pnpm check:purity` — exit **0**, **1 s**; all 25 effective-config negatives passed.
- `corepack pnpm check:process-tree` — exit **0**, **4 s**; the intentional timeout probe tore down its process group and fast-exit checks passed.
- `corepack pnpm check:expo` — exit **0**, **14 s**; config identity and offline Android export passed with confirmed teardown.

The aggregate verification exit was **1** solely because of the inherited
`format:check` failure. No pending, skipped, hung or failed check is counted as
a pass. Native ZIP export, physical-device lock/recovery, owner H1–H6 review,
hosted evidence and live-provider checks remain not run/pending. Worktree
changes remain uncommitted; the index was not altered.

### Explicit non-claims

No C1–C10 acceptance, owner decision, native file-export result, physical-device
result, hosted result or live-provider result is claimed.

---

## Entry 19 — Shared transport enforcement audit across Test, Probe and Send (plan step 27 / checklist 8.1 part 2)

Date: 2026-12-28 (local, SEAST). Run `run-my6l7qic-orchestrator-work`, row 1,
attempt `row-1-attempt-my6l83ao-1`. Candidate HEAD was
`f7ddb72db11aa6b43572d0ad962a18add702fd68`. Worktree changes only: nothing was
staged, committed, amended, reset, stashed, reverted or pushed. The staged index
and `DIRECTOR.md` (SHA-256
`8a735d3daf1bdf2b22e4154269b7670f00c535e1fc210a102b79ea7f982f2138`, pinned)
were untouched by this row.

### Decision / ADR posture

Owner decisions A–E and the dependency-review dispositions remain
Proposed/unrecorded. ADR 0005 stays Proposed; no new provider policy, preset,
project schema, attachment flow, model listing, provider web search or
dependency was added. The audit applied the existing reviewed endpoint, peer,
TLS, origin, redirect, timeout and byte rules to every implemented operation:

- Test, Probe and Send now share `authorizeTransportRequest`,
  `authorizePeerConnection` and `authorizeTransportResponse` before any host
  fetch/driver dispatch; the Test/Probe outcome origin comes from the
  classifier/policy gate, never a naive URL split.
- Literal HTTP peers no longer return `url-literal` before consulting the
  verifier. Web `secureContext` and Expo `cleartextPermitted` refusals
  (`MixedContent` / `PlatformBlocked`) happen before dispatch, while allowed
  literal HTTP still returns `url-literal` evidence.
- Web and mobile shell compositions pass explicit runtime flags to the driver,
  verifier and Test/Probe runtime. The mobile composition encodes the recorded
  platform posture: iOS scoped `NSAllowsLocalNetworking` permits local
  cleartext; Android has no cleartext flag and keeps its blocked default.
- **Not implemented by design (owner gates remain unrecorded):** List models
  (gate C), attachments (gate D-files) and provider web search (gate
  D-search). They are blocked/not implemented, not passed. Local saved-chat
  search remains a local-only operation with no provider transport.

### Reproduction and fixes

Failing regressions were captured first in `provider-check.test.ts` and
`peer.test.ts` (9 failures) before the fix: Test/Probe sent to a denied/LAN
no-consent endpoint, treated 3xx as an ordinary status, built metadata from a
raw origin, and literal HTTP returned before the verifier. After the shared
gating and explicit flags were implemented, the focused suite passed:
`corepack pnpm exec vitest run packages/storage/src/transport packages/core/src/endpoints/classify.test.ts`
— exit **0**, **12 files / 196 tests**, 2.4 s.

Coverage added and kept:

- Test and Probe refuse denied endpoints, LAN HTTP without consent, redirects,
  oversize, timeout, cancellation, missing TLS capability and Web/Expo platform
  blocks before dispatch; auth headers stay in headers, base query/fragment is
  dropped, and the canonical origin is reported.
- Actual loopback fake-provider origin: Test streams with recorded header
  names only (no credential value), Probe maps the 404 error from the real
  origin and parses metadata from a loopback metadata server, and preflight
  OPTIONS grants only the app origin/allowed auth headers.
- Send negative matrix across Web, Expo and Node: cross-origin URL, HTTPS→HTTP
  downgrade, redirect without body read, oversize byte cap, timeout and
  mid-stream cancellation; the existing Node fake-provider enforcement suite
  remains intact.
- C8 classifier negative test for `https://api.example.com` is retained and an
  offline display-only case in `classify.test.ts` keeps that literal denied as
  a connection target while presenting it for owner disposition.

### Changed paths (worktree, uncommitted)

- `packages/storage/src/transport/provider-check.ts`
- `packages/storage/src/transport/peer.ts`
- `packages/storage/src/transport/web-peer.ts`
- `packages/storage/src/transport/expo-peer.ts`
- `packages/storage/src/transport/node-peer.ts`
- `packages/storage/src/transport/web-driver.ts`
- `packages/storage/src/transport/expo-driver.ts`
- `packages/storage/src/transport/node-driver.ts`
- `packages/storage/src/transport/provider-check.test.ts`
- `packages/storage/src/transport/peer.test.ts`
- `packages/storage/src/transport/enforcement.test.ts`
- `packages/storage/src/transport/driver-equivalence.test.ts`
- `packages/storage/src/transport/transport-audit.test.ts` (new)
- `packages/core/src/endpoints/classify.test.ts`
- `apps/web/src/lib/transport.ts`
- `apps/mobile/lib/transport.ts`
- `docs/acceptance/family-chat.md` (this entry)

### Full serial offline verification (Node v24.22.2, pnpm 10.34.9)

Run serially from the repository root; each command exited on its own:

- `corepack pnpm lint` — exit **0**, **14.4 s**.
- `corepack pnpm typecheck` — exit **0**, **18.1 s**.
- `corepack pnpm test` — exit **0**, **9.4 s**; **85 files / 1362 tests passed**.
- `corepack pnpm check:storage-fixtures` — exit **0**, **5.0 s** (8 entries matched).
- `corepack pnpm corpus:check` — exit **0**, **6.9 s** (10 workspaces / 500 sessions matched).
- `corepack pnpm build` — exit **0**, **9.0 s** (464 emitted files; no test-support leak).
- `corepack pnpm check:dist` — exit **0**, **0.8 s** (464 emitted files).
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **66.6 s**; **39 Chromium tests passed** (includes provider origin/Test/LAN warning and streamed Stop journeys).
- `corepack pnpm format:check` — exit **1**, **8.2 s**; flagged the new transport-audit test file (formatted by this row) and the inherited, untouched `apps/mobile/expo-env.d.ts`. After formatting the new file, the re-run exited **1** solely on `apps/mobile/expo-env.d.ts`.
- `corepack pnpm check:docs` — exit **0**, **3.8 s** (capability matrix unchanged).
- `corepack pnpm check:repo` — exit **0**, **1.2 s**.
- `corepack pnpm check:fixtures` — exit **0**, **3.9 s** (85 files / 9 reviewed findings matched).
- `corepack pnpm check:guards` — exit **0**, **17.9 s** (all disposable probes passed).
- `corepack pnpm check:purity` — exit **0**, **1.6 s** (all 25 effective-config negatives passed).
- `corepack pnpm check:process-tree` — exit **0**, **4.2 s**.
- `corepack pnpm check:expo` — exit **0**, **21.1 s** (config identity and offline Android export, teardown confirmed).

The aggregate verification exit was **1** solely because of the inherited
`apps/mobile/expo-env.d.ts` formatting failure. No pending, skipped, hung or
failed check is counted as a pass.

### Migration, privacy and recovery impact

No schema, migration, dependency, manifest, lockfile, lifecycle or generated
artifact change. No real provider, DNS lookup, remote host, telemetry or secret
was used; all tests ran offline against loopback fakes and injected fakes. Test
and Probe errors remain the fixed secret-free transport codes; header values
are never logged, returned or placed in query strings, and TLS validation is
never disabled. Platform refusals fail before dispatch without leaking platform
text. Recovery paths and stored records were untouched.

### Remaining owner/human evidence, next eligible task and non-claims

- **Owner disposition pending:** C8's literal `https://api.example.com` display
  example (offline display-only case added; classifier denial retained) and
  live proof on an allowed origin. Not claimed.
- **Human/device evidence pending:** real Android/iOS cleartext-platform
  observation and physical-device runs (H4/H5), hosted/live-provider checks
  (H5/H6), and owner H1–H3 review. No Node shell composition exists; the Node
  adapters were exercised directly in tests.
- **Next eligible task:** none ungated remains in the planned sequence.
  Plan step 28 was already recorded as a pre-feature local rehearsal in
  Entry 15 (to be repeated after later product work); steps 8–12, 15–20,
  23–26 and 29 remain blocked on owner decisions B/C/D-files/D-search/E
  (step 21 also awaits the archive dependency disposition), and steps 30–32
  follow all product steps or owner-only gates.
- **Explicit non-claims:** no C1–C10 acceptance, full C8 claim, owner decision,
  platform/device pass, hosted result, live-provider result or release
  authorization is claimed.

---

## Entry 20 — Owner dispositions recorded for decisions A–E, dependency review, lock model and C8 literal

Date: 2026-12-28 (local, SEAST). Human owner disposition was received directly from the repository
owner in the session on 2026-12-28 (owner reply: items 1–5 “go with your recommendations”; item 6
“use cloudflare pages. use account …”; item 7 “go with your recommendation”; item 8 “no
biometric/pin now”; item 9 “go with your recommendation”). This entry records that human decision
and infers nothing from tests, builds or plan text. Candidate HEAD was
`f7ddb72db11aa6b43572d0ad962a18add702fd68`; the worktree contains the uncommitted step-27 changes
from run `run-my6l7qic-orchestrator-work` plus this documentation/ADR update. No product code,
dependency, manifest, lockfile, `.npmrc`, lifecycle grant, generated output or private data was
changed by this recording.

### Recorded dispositions

| Decision             | Recorded human disposition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Plan effect                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| A · Web key custody  | **Approved** ADR 0006 as recommended: automatic encrypted web history under an origin-scoped, non-extractable history key separate from the passphrase vault; provider keys default session-only; existing passphrase vaults preserved and never auto-converted; temporary chat warning when storage/policy is unavailable; honest Settings disclosure. This amends ADR 0004; the fresh security review and `threat-model.md` revisit remain required at plan step 31/H2 before release.                                                                                                                                                                     | Unblocks plan step **11**; no new lock key model.                                                                  |
| B · Project identity | **Approved** ADR 0007 as recommended: Workspace stays the portable security/export boundary; projects live inside it with a forward workspace revision, stable project IDs, default project ID, last-active pointer and per-session membership; one-time default “My chats” project per existing workspace with all data and Pi JSONL preserved; project defaults overlay inside workspace limits; per-chat destination with explicit “Use for new chats”; trusted context provenance and stored assistant identity/version; incognito zero durable writes.                                                                                                  | Unblocks plan steps **8, 10, 11, 12, 17**.                                                                         |
| C · Provider policy  | **Approved** ADR 0008 items 1–7 as recommended, including canonical destination binding and credential detach, the two credential lifetimes, per-route verified support, versioned presets with Custom OpenAI-compatible at the same level, the discovery sequence, the metadata-only bounded **List models** action (32 KiB / 200 models, user-initiated, no background polling), and capability/wire-ID mapping. **ADR 0005 accepted as written** (item 8). Direct browser routes for paid vendors and live route proof remain subject to explicit per-vendor approval/verification and are not inferred here.                                             | Unblocks plan steps **9, 15, 16, 17, 18**.                                                                         |
| D-files              | **Approved** ADR 0009 with the proposed budgets and policies: PDF + JPEG first (PNG only after proof; `clip.mp4`/`voice.m4a` blocked or redirected with zero transmission); **≤ 5 files per message, ≤ 10 MiB per file, ≤ 25 MiB total per message** plus encoded-request/device-space limits; encrypted blobs outside JSONL with identity binding, retention, cascade/orphan cleanup and incognito zero artifacts; metadata removal only where guaranteed; explicit user-initiated disclosed resend policy; versioned typed parts and manifest; no provider upload API/public URL without separate approval.                                                | Unblocks plan steps **19, 20** (native picker subject to the approved dependency install).                         |
| D-search             | **Approved** ADR 0010 scope/bounds/consent/audit recommendation: disabled by default, explicit per-turn consent and disclosure, one provider-hosted path, ≤ 5 queries/60 s/byte limits with hard stops, versioned permission registry with execution policy separate from data, returned-source-bound citations and `citations.md`, minimal redacted audit, **incognito: tool disabled**, prompt-injection posture. **First approved provider/protocol is still not named**, so plan steps 23–25 stay blocked until the owner names it. C10 remains open for sync/preprocessing.                                                                             | Partial — steps **23–25** remain pending the first provider/protocol choice.                                       |
| E · Hosting          | Owner chose **Cloudflare Pages** as the target for the **isolated app origin** with the owner-controlled Cloudflare account (handle `dieuluucanh`; personal address intentionally not copied into the repository). Deployment base **`/`** for that isolated origin; credential-free GitHub Pages entry not selected. Credential policy and isolated-origin model approved as recommended; publication stays owner-only and never agent-run. Pre-publication owner verification (exact Pages project name/origin, repository visibility/ownership, publication rights, same-origin content, current terms/limits) remains pending before plan step 29/31–32. | Partial — step **26** base/target known; step **29** and release gates **31–32** await the verification checklist. |
| Dependencies         | **Approved as recommended:** `fflate` (run `fflate` version resolved at the single reviewed install; MIT, no scripts), `expo-document-picker` (SDK 54 exact pin resolved at the same reviewed install), declare `expo-file-system` at exactly `19.0.24` (already the pinned transitive). Deferrals confirmed: `expo-image-picker` deferred, `expo-local-authentication` deferred; no new Markdown or PWA dependency. The reviewed install has **not run yet**; lockfile stays frozen until it does. Native `support-bundle.zip` file-sharing dependency/path is still not approved; native preview-only gap remains unless separately proposed and approved. | Unblocks plan steps **19, 21** only after the single reviewed install; step 3 disposition complete.                |
| Lock key model       | **Confirmed: no biometric/PIN key model now.** Existing vault `lock()` / manual lock stands; step 22's delivered manual-lock scope remains and the biometric/PIN gap stays explicitly recorded.                                                                                                                                                                                                                                                                                                                                                                                                                                                              | No new key-model work; step 22 remains as recorded.                                                                |
| C8 literal display   | **Option A approved:** treat `https://api.example.com` in C8 as an illustrative display string; keep the intentional classifier denial and offline display-only case; live proof on an allowed origin remains owner/H5 evidence and is not claimed. No `DIRECTOR.md` edit.                                                                                                                                                                                                                                                                                                                                                                                   | C8 literal disposition recorded; live allowed-origin proof still pending.                                          |

### Remaining owner inputs (not inferred)

- **D-search:** name the first approved provider/protocol for the provider-hosted search path (or refuse the capability).
- **E verification before step 29/publication:** exact Cloudflare Pages project name/origin, repository
  ownership/visibility/publication rights, same-origin sibling content and current hosting terms;
  plus explicit per-vendor approval for any advertised direct paid browser route.
- **Native support-bundle.zip export:** decide later whether to commission a separately reviewed native
  file-sharing dependency/path or accept the recorded preview-only native gap.
- **Inherited formatting ownership:** `apps/mobile/expo-env.d.ts` remains the sole `format:check`
  failure (inherited, untouched); its ownership/remedy still requires an owner decision.
- **Human gates H1–H6** (security review, device evidence, live-provider checks, family home-server
  verification and final C1–C10 disposition) remain later owner actions.

### Commands run (this recording)

`corepack pnpm exec prettier --write docs/acceptance/family-chat.md docs/adr/0004-vault.md docs/adr/0005-transport-peer-policy.md docs/adr/0006-web-key-custody.md docs/adr/0007-project-identity.md docs/adr/0008-provider-policy.md docs/adr/0009-file-attachments.md docs/adr/0010-web-search-scope.md docs/adr/0011-hosting-and-credentials.md docs/dependency-review.md` and `corepack pnpm exec prettier --check …` — exit **0**; `git diff --check` — exit **0**. No product test run is claimed by this documentation recording.

### Migration, privacy and recovery impact

Documentation/decision-record update only: no schema, storage, crypto, transport, dependency or
runtime behavior changed by this entry. The accepted decisions authorize the later product rows to
implement their scoped changes; each such row must still record its own reproductions, tests,
migration/privacy/recovery impact and evidence.

### Explicit non-claims

No C1–C10 acceptance, live-provider/device/hosted result, publication, dependency installation,
step 29/31–32 release authorization or D-search provider choice is claimed by this entry.
