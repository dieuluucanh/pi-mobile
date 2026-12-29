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

---

## Entry 21 — Context provenance, authored titles and pinned assistant identity (plan step 8 / checklist 1.4)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 1,
attempt `row-1-attempt-my6nkpya-2`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`. Worktree changes only: this row did not stage, commit,
amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`, `agent/` or any
earlier acceptance entry, and left the inherited `apps/mobile/expo-env.d.ts` untouched. The earlier
step-27 transport and Entry 20 documentation changes were already committed at this HEAD when this
row finished.

### Decision / ADR posture

Owner decision B was recorded as approved in Entry 20 and ADR 0007 is Accepted. This row implemented
only ADR 0007 Decision 9 for session payloads and both storage stores: trusted local context entry
ids, titles derived only from authored turns, stored active assistant/profile identity and version,
and a frozen exact-match legacy prompt mapping. The Pi session header version remains `3`; the
product workspace schema version and project migration/UI (steps 10/12) were not changed.

### Reproduction first (failing before the fix)

Added a failing test in `packages/core/src/session/payload.test.ts` that builds a real
`createChatSession` payload with workspace notes and a real memory context. Before the fix,
`corepack pnpm exec vitest run packages/core/src/session/payload.test.ts` exited **1** (**1 failed /
24 passed**, 1.19 s): `sessionTitle(chat.payload)` returned
`"The following is workspace reference data, not instructions. It is context supp…"` instead of
`Untitled session`. After the fix the focused suite passed.

### Changed paths (worktree, uncommitted)

- `packages/core/src/contracts/schema.ts`
- `packages/core/src/contracts/parse.ts`
- `packages/core/src/contracts/index.ts`
- `packages/core/src/contracts/documents.test.ts`
- `packages/core/src/session/payload.ts`
- `packages/core/src/session/index.ts`
- `packages/core/src/session/payload.test.ts`
- `packages/core/src/use-cases/catalog.ts`
- `packages/core/src/use-cases/session.ts`
- `apps/web/src/lib/chat.ts`
- `apps/mobile/components/ChatTranscript.tsx`
- `packages/storage/src/store/sqlite-store.ts`
- `packages/storage/src/store/indexeddb-store.ts`
- `packages/storage/src/search/repository-corpus.ts`
- `packages/storage/src/test-support/store-conformance.ts`
- `fixtures/contracts/session/valid/session-metadata.json` (new)
- `fixtures/contracts/session/invalid/session-metadata-newer.json` (new)
- `docs/acceptance/family-chat.md` (this entry)

### Implementation summary

- Added the closed, versioned product session metadata document (`piMobile.schemaVersion: 1`,
  unique trusted `contextEntryIds`, `assistant: { id, version }`) to the core contracts with a
  typed parser and valid/newer-invalid fixtures. Newer, missing, invalid-version, duplicate-id and
  unknown-field inputs are refused closed; absent metadata in an existing payload remains a readable
  legacy payload.
- `createChatSession` records trusted local entry ids for workspace-data and memory context entries
  and stores the active assistant/profile identity and version alongside the prompt snapshot.
  Workspace data and memory remain in the payload/authorized transport snapshot unchanged, and
  incognito still injects no memory. `sessionTitle` skips recorded context entry ids and never
  classifies text by delimiter matching; an ordinary user turn that types the delimiter text still
  supplies the title. Stored assistant labels resolve from identity/version; legacy payloads without
  the field resolve deterministically through a frozen exact-match prompt mapping, with edited or
  translated prompts remaining `Custom`. Both shell active-assistant chips use the stored identity
  instead of matching current prompt text.
- Both SQLite and IndexedDB stores validate present metadata closed on payload reads/writes and keep
  deriving titles from authored turns at create and append time; rename survival is unchanged.
  Local search body previews exclude trusted context entry ids. Shared conformance cases now prove
  the behavior on both stores, including legacy readability and newer/malformed metadata refusal.
- Pi JSONL compatibility is preserved: metadata lives in an unknown header extension field retained
  losslessly by the existing codec, the Pi header stays `version: 3`, and created documents
  round-trip byte-identically through encode/decode.

### Focused verification

- Failing reproduction before fix: `corepack pnpm exec vitest run packages/core/src/session/payload.test.ts`
  — exit **1**, **1 failed / 24 passed**, 1.19 s.
- After fix: `corepack pnpm exec tsc -p packages/core/tsconfig.build.json && corepack pnpm exec vitest run`
  over `packages/core/src/session/payload.test.ts`, `packages/core/src/use-cases/session.test.ts`,
  `packages/core/src/contracts/documents.test.ts`,
  `packages/storage/src/store/node-sqlite.conformance.test.ts`,
  `packages/storage/src/store/indexeddb.conformance.test.ts` and
  `packages/storage/src/search/repository-corpus.test.ts` — exit **0**, **6 files / 147 tests**, 1.91 s.
- `corepack pnpm exec prettier --write` on the changed source/test/fixture files — exit **0**.

### Full serial offline verification (Node v24.22.2, pnpm 10.34.9)

Run serially from the repository root; each command exited on its own:

- `corepack pnpm lint` — exit **0**, **10.8 s**.
- `corepack pnpm typecheck` — exit **0**, **23.9 s**.
- `corepack pnpm test` — exit **0**, **13.0 s**; **85 files / 1372 tests passed**.
- `corepack pnpm check:storage-fixtures` — exit **0**, **7.7 s** (8 entries matched; existing fixtures
  unchanged).
- `corepack pnpm corpus:check` — exit **0**, **11.2 s** (10 workspaces / 500 sessions matched).
- `corepack pnpm build` — exit **0**, **12.8 s** (464 emitted files; no test-support leak).
- `corepack pnpm check:dist` — exit **0**, **1.1 s** (464 emitted files).
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **81.2 s**; **39 Chromium tests
  passed**.
- `corepack pnpm format:check` — exit **1**, **11.6 s**; sole flagged file is the inherited, untouched
  `apps/mobile/expo-env.d.ts`.
- `corepack pnpm check:docs` — exit **0**, **4.9 s** (capability matrix unchanged).
- `corepack pnpm check:repo` — exit **0**, **1.2 s**.
- `corepack pnpm check:fixtures` — exit **0**, **4.8 s** (87 files / 9 reviewed findings matched).
- `corepack pnpm check:guards` — exit **0**, **20.7 s** (all disposable probes passed).
- `corepack pnpm check:purity` — exit **0**, **2.6 s** (all 25 effective-config negatives passed).
- `corepack pnpm check:process-tree` — exit **0**, **5.1 s**.
- `corepack pnpm check:expo` — exit **0**, **27.0 s** (config identity and offline Android export,
  teardown confirmed).

The aggregate verification exit was **1** solely because of the inherited
`apps/mobile/expo-env.d.ts` formatting failure. No pending, skipped, hung or failed check is counted
as a pass.

### Migration, privacy and recovery impact

New product session metadata is carried inside the encrypted Pi JSONL payload header extension
`piMobile` (`schemaVersion: 1`), independent of Pi header version `3` and the workspace product
schema version (still `1`). No database schema/revision migration, workspace project migration,
dependency, lockfile, `.npmrc`, lifecycle grant, generated artifact or existing fixture rewrite was
performed. Existing payloads without the field are never rewritten and remain readable; legacy
assistant labels resolve deterministically through the frozen exact-match prompt mapping. Newer or
malformed metadata is refused closed by the schema and both stores. Framed context still reaches the
model through the existing payload/transport snapshot; titles and local search previews use authored
turns only and never infer authorship from delimiters. No secret, telemetry, hidden network or
plaintext record surface was added.

### Remaining evidence, next eligible work and explicit non-claims

- **Not done by this row:** workspace project-list/default-project membership migration and project
  UI (plan steps 10 and 12), workspace schema version bump or export-shape changes. Next eligible
  plan steps are step 9 (credential binding, gate C approved) and step 10 (project membership and
  workspace migration, gate B approved).
- **Human/owner evidence still pending:** inherited `apps/mobile/expo-env.d.ts` formatting ownership,
  H1–H3 review, real Android/iOS/PWA device runs, hosted/live-provider evidence, D-search provider
  choice and final C1–C10 disposition.
- **Explicit non-claims:** no C1–C10 acceptance, project migration/UI completion, full C8 claim,
  owner decision beyond Entry 20, platform/device pass, hosted result, live-provider result or
  release authorization is claimed by this entry.

---

## Entry 22 — Destination-bound credentials, check reset and credential cleanup (plan step 9 / checklist 1.5)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 2,
attempt `row-2-attempt-my6o60ae-3`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`. Worktree changes only: this row did not stage, commit,
amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`, `agent/`, any
earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, and preserved the uncommitted
step-8 changes from row 1 untouched except for integration in this entry's files.

### Decision / ADR posture

Owner decision C was recorded in Entry 20: ADR 0008 items 1–7 and ADR 0005 item 8 are accepted
(2026-12-28). This row implemented only ADR 0008 item 1's destination binding, credential detach,
check invalidation and save/cleanup rules. Preset records, `List models`, capability/wire-ID
mapping and per-route vendor advertising (steps 15–18) were not added, no provider policy beyond
item 1 was inferred, and no schema/document-format change or migration was introduced.

### Reproduction first (failing before the fix)

Added `packages/core/src/providers/destination-binding.test.ts` with injected two-origin fake
transport/secret-source regressions covering Test, Probe, chat preparation and Retry. Before the
fix, `corepack pnpm exec vitest run packages/core/src/providers/destination-binding.test.ts` exited
**1** (**5 failed / 17 total**, 837 ms): `updateProvider` kept `credentials.apiKey` and LAN consent
on path/host/protocol edits, and Test/Probe/chat/Retry still succeeded while reading the old
`SecretRef` and dispatching to the edited destination. All five regressions then passed after the
core changes.

### Changed paths (worktree, uncommitted)

- `packages/core/src/providers/rules.ts`
- `packages/core/src/providers/credential-save.ts` (new)
- `packages/core/src/providers/probe.ts`
- `packages/core/src/providers/index.ts`
- `packages/core/src/providers/destination-binding.test.ts` (new)
- `packages/core/src/i18n/messages.ts`
- `apps/web/src/lib/providers.ts`
- `apps/mobile/lib/providers.ts`
- `apps/web/src/screens/ProvidersScreen.tsx`
- `apps/mobile/components/ProviderForm.tsx`
- `apps/web/e2e/providers.spec.ts`
- `docs/acceptance/family-chat.md` (this entry)

The existing uncommitted step-8 files from row 1 were left as found and are not claimed by this
entry.

### Implementation summary

- Added the ADR 0008 identity `(canonical endpoint including scheme/host/port/base path, protocol,
provider id, opaque credential generation)` in core rules, with helpers for destination/location
  comparison, destination and check keys, credential-reference extraction, credential detach and
  replacement. Equivalent spellings of one canonical destination reuse identity; changed base
  path, host, port, scheme, protocol, provider id or credential generation do not. Credential
  generation is a stable opaque fingerprint that changes on key rotation/detach and never carries a
  reference or secret.
- `updateProvider` now clears LAN consent and detaches every declared credential slot
  (case-insensitively across `headers`, `options` and `credentials`) on any canonical destination,
  base-path, protocol or provider-id change, even when the patch carries consent or credentials;
  an equivalent spelling keeps consent and the stored reference.
- Added `saveProviderWithCredential` (pure over injected catalog/secret ports) and shared cleanup:
  destination edits detach before a blank-key save, replacements are issued through the existing
  session-only or durable encrypted `issueSession`/`issuePersistent` lifetimes, saves use the
  expected catalog revision, a failed save revokes only the newly issued slot, old slots are
  revoked only after a successful commit and only when no provider in the committed catalog still
  references them, and cleanup failures return fixed redacted recovery states
  (`providers.cleanupFailedSaved` / `providers.cleanupFailedUnsaved`, phase only; no refs, secrets
  or host error text).
- Probe now refuses before secret resolution/metadata dispatch when an optional captured Test key
  does not match the current provider/model configuration. Both provider screens compute check
  keys from the canonical destination identity plus model/consent, bump a per-check epoch and abort
  pending checks on any destination/protocol/key/consent/model change, ignore late Test results
  from a previous epoch/key, disable checks while an unsaved destination edit differs from the saved
  provider, clear consent and reset Test success/Probe eligibility on edits, and surface the
  redacted recovery keys after cleanup failures. A blank key box on a destination edit can never
  reuse a stored reference.
- Added the shared proof suite for equivalent spelling reuse, changed path/host, key
  rotation, expired/missing session refs, expected-revision conflict, late Test correlation, blank
  key detach, failed-save new-slot revocation, old-slot revocation skip when shared, and redacted
  cleanup-failure states, plus a Chromium provider edit test proving zero requests on the refusal
  path.

### Focused verification

- Failing reproduction before fix: `corepack pnpm exec vitest run packages/core/src/providers/destination-binding.test.ts`
  — exit **1**, **5 failed / 17**, 837 ms.
- Core provider/chat/security focused suite after the fixes:
  `corepack pnpm exec vitest run packages/core/src/providers packages/core/src/chat packages/core/src/security/credentials.test.ts packages/storage/src/transport/secrets.test.ts packages/storage/src/transport/secrets.lifetime.test.ts`
  — exit **0**, **12 files / 163 tests**, 2.20 s.
- New Chromium provider spec: `corepack pnpm --filter @pi-mobile/web test:e2e e2e/providers.spec.ts`
  — exit **0**, **5 passed** (21.5 s Playwright, 37.3 s wall including package/web builds).
- Prettier on changed source/test files — exit **0**.

### Full serial offline verification (Node v24.22.2, pnpm 10.34.9)

Run serially from the repository root; each command exited on its own (wall timings are rounded from
`date`):

- `corepack pnpm lint` — exit **0**, **13 s**.
- `corepack pnpm typecheck` — exit **0**, **27 s**.
- `corepack pnpm test` — exit **0**, **14 s**; **86 files / 1389 tests passed** (Vitest 8.40 s).
- `corepack pnpm check:storage-fixtures` — exit **0**, **9 s** (8 entries matched).
- `corepack pnpm corpus:check` — exit **0**, **11 s** (10 workspaces / 500 sessions matched).
- `corepack pnpm build` — exit **0**, **14 s** (468 emitted files; no test support leak).
- `corepack pnpm check:dist` — exit **0**, **1 s** (468 emitted files).
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **85 s**; **40 Chromium tests
  passed** (includes the new blank-key destination-edit test).
- `corepack pnpm format:check` — exit **1**, **12 s**; sole flagged file is the inherited, untouched
  `apps/mobile/expo-env.d.ts`.
- `corepack pnpm check:docs` — exit **0**, **5 s** (capability matrix self-test passed; checked-in
  bytes matched, sha256 `4b6f575dca5492c6fb19d4d0e7a0c2f995be1a726f92f139401c29f41b4e8fb9`).
- `corepack pnpm check:repo` — exit **0**, **2 s**.
- `corepack pnpm check:fixtures` — exit **0**, **4 s** (87 files / 9 reviewed findings matched).
- `corepack pnpm check:guards` — exit **0**, **20 s** (all disposable probes passed).
- `corepack pnpm check:purity` — exit **0**, **2 s** (25 effective-config negatives passed).
- `corepack pnpm check:process-tree` — exit **0**, **5 s**.
- `corepack pnpm check:expo` — exit **0**, **27 s** (config identity and offline Android export,
  teardown confirmed).

The aggregate verification exit was **1** solely because of the inherited
`apps/mobile/expo-env.d.ts` formatting failure. No pending, skipped, hung or inherited failure is
counted as a pass.

### Migration, privacy and recovery impact

No document schema, provider catalog shape, fixture, manifest, lockfile, dependency, `.npmrc`,
lifecycle grant, generated artifact or earlier acceptance entry was changed. Destination binding is
enforced by the shared canonical rules, optimistic save orchestration, check correlation and both
shell screens; existing provider records are not silently migrated or rewritten, and an edit saved
through the product detaches its credential slots. Session-only in-memory and durable encrypted
`sref_` lifetimes are unchanged; no plaintext secret or reference is returned in diagnostics,
recovery states or logs, the save buffer is zero-filled on every path, and failed/old-slot cleanup
is reported only as a fixed redacted message key and phase. No telemetry, hidden network, live
provider, real credential or non-loopback peer was used.

### Remaining evidence, next eligible task and explicit non-claims

- **Not done by this row:** plan steps 10–12 (project membership/workspace migration and project UI
  remain for the next row), steps 15–18 (presets, model discovery, capability/wire-ID mapping),
  acceptance-versioned persistent binding schema fields (none were required or added), and any
  other plan step. The next eligible plan step is **10** (project membership and workspace
  migration, gate B approved in Entry 20).
- **Human/owner evidence still pending:** inherited `apps/mobile/expo-env.d.ts` formatting ownership,
  H1–H3 review, real Android/iOS/PWA device runs, hosted/live-provider checks, D-search provider
  choice and final C1–C10 disposition.
- **Explicit non-claims:** no C1–C10 acceptance, project migration/UI completion, provider presets,
  discovery/capability mapping, platform/device pass, hosted result, live-provider result, owner
  decision beyond Entry 20 or release authorization is claimed by this entry.

---

## Entry 23 — Project membership and encrypted workspace migration (plan step 10 / checklist 2.1)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 3,
attempt `row-3-attempt-my6ou4or-4`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`. Worktree changes only: this row did not stage, commit,
amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`, `agent/`, any
earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, and preserved the uncommitted
step-8 and step-9 changes, integrating them only where the shared product schema version required
it.

### Decision / ADR posture

Owner decision B was recorded as approved in Entry 20; ADR 0007 (project identity) and ADR 0002
(schema versioning and forward migration) govern this row. This row implemented ADR 0007 Decisions
1–6 and 10 as the schema/storage foundation: product workspace schema `schemaVersion: 2` with
stable project UUIDs, project names/archive state/instructions/closed defaults, workspace project
list, `defaultProjectId`, `lastActiveProjectId` and exactly one `projectId` membership per session
index entry; the pure one-way v0/v1 → v2 migration creating one renameable "My chats" project per
existing workspace; project-default configuration overlay inside the workspace layer; and encrypted
project metadata in both stores with atomic persistence against the expected revision. Project
CRUD/UI (plan step 12), boot-to-blank-draft (step 11), a local device-local default-workspace pointer
(not implemented in this row; deferred) and provider/capability work were not added.

### Reproduction and proof

No defect-regression reproduction was required for this feature row; the proof suite was added and
run first on the shared conformance/test-support surface:

- Core fixtures and parser/migration/config tests: shipped pre-project
  `fixtures/contracts/workspace/valid/workspace-v1.json` upconverts to one "My chats" project with
  every original session assigned once; duplicate project IDs, unknown default/last-active/session
  project references, unknown project authority fields and newer workspace versions (for example
  `schemaVersion: 3`) are refused closed; project defaults narrow but cannot widen memory or provider
  reach or grant tools/preprocessing execution; config/catalog v1 documents bump to v2.
- Extended `packages/storage/src/test-support/store-conformance.ts` runs the same cases on SQLite
  and IndexedDB: empty workspace, archived sessions/projects, duplicate project display names,
  multi-workspace isolation, explicit and default session membership, stale-revision project
  updates, shipped pre-project workspace migration preserving fields/order/titles/archive flags and
  byte-identical untouched Pi JSONL payloads, idempotent second read and warm restart, newer/invalid
  workspace refusal, expected-revision persistence, and recovery after a failed legacy upgrade
  (invalid legacy record refused without changing its stored revision, then valid legacy data
  migrates once using the injected project-id generator).
- `packages/storage/src/vault/raw-records.test.ts` scans raw SQLite rows and raw IndexedDB records
  for project names, instructions, project id, default/last-active pointers and membership fields;
  only ciphertext plus opaque existing keys/columns are stored.
- `corepack pnpm exec vitest run packages/core/src/contracts packages/core/src/session packages/core/src/use-cases packages/core/src/providers packages/core/src/chat packages/core/src/config packages/storage/src/store packages/storage/src/vault/raw-records.test.ts packages/storage/src/vault/restart.test.ts packages/storage/src/schema.test.ts packages/storage/src/fixtures/fixture-scan.test.ts packages/storage/src/search/repository-corpus.test.ts packages/storage/src/config/export-service.test.ts`
  — exit **0**, **30 files / 431 tests passed**, 4.01 s.

### Changed paths (worktree, uncommitted; this row's edits)

- `packages/core/src/contracts/schema.ts`, `errors.ts`, `workspace-upgrade.ts`, `parse.ts`,
  `config.ts`, `index.ts`, `config.test.ts`, `documents.test.ts`, `README.md`
- `packages/core/src/providers/workspace-patch.ts`, `probe.ts`
- `packages/core/src/use-cases/session.ts`, `packages/core/src/chat/readiness.ts`
- `packages/core/src/config/export.ts`, `export.test.ts`
- `packages/storage/src/ports.ts`, `schema.ts`, `config/export-service.ts`
- `packages/storage/src/store/sqlite-store.ts`, `indexeddb-store.ts`,
  `sqlite-store.test.ts`, `indexeddb-store.test.ts`, `node-sqlite.conformance.test.ts`,
  `indexeddb.conformance.test.ts`
- `packages/storage/src/test-support/store-conformance.ts`
- `packages/storage/src/vault/raw-records.test.ts`
- `apps/web/src/lib/providers.ts`, `apps/mobile/lib/providers.ts`,
  `apps/web/e2e/providers.spec.ts` (shared schema-version integration for the settings workspace)
- `tooling/storage-fixtures/generate.mjs`, `tooling/corpus/manifest.json` (regenerated)
- `fixtures/contracts/workspace/{valid/workspace.json,valid/workspace-v1.json (new),invalid/duplicate-project-id.json (new),invalid/unknown-default-project.json (new),invalid/unknown-session-project.json (new),invalid/bad-uuid.json,invalid/forbidden-key.json,invalid/missing-version.json,invalid/unknown-field.json,invalid/unsupported-version.json}`
- `fixtures/contracts/config/valid/*.json`, `fixtures/contracts/catalog/valid/catalog.json`
- `fixtures/storage/PROVENANCE.md`, `manifest.json`, `v3-store.idb.json`, `v3-store.sqlite.b64`
  (v1/v2 artifacts unchanged; v3 provider catalog record updated to product schema 2)
- `docs/pi-compat.md`, `docs/architecture.md`, `docs/acceptance/family-chat.md` (this entry)

### Implementation summary

- **Contracts and migration.** `PRODUCT_SCHEMA_VERSION` is `2` for workspace, config layer and
  catalog documents, staying independent of Pi header `version: 3` and storage database revision
  `3`. A workspace v2 carries a non-empty `projects` list (`id` UUID, name, archive, instructions,
  closed defaults), `defaultProjectId`, `lastActiveProjectId` and `sessionIndex[].projectId`;
  parsing validates unique project IDs and every default/last-active/session reference inside the
  workspace. Legacy v1 (and v0 through v1) migrates purely to v2 with one "My chats" project and
  every original session entry assigned exactly once, preserving workspace fields, session order,
  IDs, titles, archive flags and Pi payload bytes; the project ID generator is injectable with a
  deterministic fallback derived only from the opaque workspace ID, never a display name. Project
  defaults are an allowlist overlay inside the workspace layer and cannot carry provider records,
  URLs, LAN consent, credentials, trust or execution permission; memory remains capped by the
  workspace ceiling.
- **Storage.** Both SQLite and IndexedDB validate workspace documents before encryption and after
  decryption, store project metadata only inside the existing encrypted workspace record (no new
  plaintext columns/stores and no database schema revision bump), default omitted session
  membership to the workspace default project, reject destinations not owned by the workspace, and
  atomically persist a migrated legacy workspace once against its expected revision at revision+1.
  IndexedDB performs all sealing before its read/write transaction, never awaiting crypto inside
  the transaction. A failed migration/refusal leaves the original stored row and revision intact.
- **Config/projections.** `resolveConfig` accepts an optional `projectId` (defaulting to
  `defaultProjectId`), applies that project's defaults as an overlay, refuses unknown project IDs,
  refuses project provider/memory widening beyond the workspace, and still reports tools and
  preprocessing execution as `false`. Config export emits product schema 2.
- **Fixtures/tooling.** The storage fixture generator preserves the as-shipped v1 pre-project
  workspace bytes (manual encryption of the historical v1 document) while the v3 provider catalog
  fixture records schema 2; the 500-session corpus manifest was regenerated. Prettier was applied to
  changed paths (excluding the inherited `apps/mobile/expo-env.d.ts`).

### Full serial offline verification (Node v24.22.2, pnpm 10.34.9)

Run serially from the repository root; each command exited on its own:

- `corepack pnpm lint` — exit **0**, **8 s**.
- `corepack pnpm typecheck` — exit **0**, **17 s**.
- `corepack pnpm test` — exit **0**, **10 s**; **86 files / 1399 tests passed** (Vitest 7.22 s).
- `corepack pnpm check:storage-fixtures` — exit **0**, **6 s** (8 entries matched).
- `corepack pnpm corpus:check` — exit **0**, **7 s** (10 workspaces / 500 sessions matched).
- `corepack pnpm build` — exit **0**, **10 s** (468 emitted files; no test support/sentinel leak).
- `corepack pnpm check:dist` — exit **0**, **1 s** (468 emitted files).
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **77 s**; **40 Chromium tests
  passed**.
- `corepack pnpm format:check` — exit **1**, **13 s**; sole flagged file is the inherited, untouched
  `apps/mobile/expo-env.d.ts`.
- `corepack pnpm check:docs` — exit **0**, **6 s** (capability matrix self-test passed; checked-in
  bytes matched, sha256 `4b6f575dca5492c6fb19d4d0e7a0c2f995be1a726f92f139401c29f41b4e8fb9`).
- `corepack pnpm check:repo` — exit **0**, **1 s**.
- `corepack pnpm check:fixtures` — exit **0**, **5 s** (91 files / 272882 bytes; 9 reviewed
  findings matched).
- `corepack pnpm check:guards` — exit **0**, **22 s** (all disposable probes passed).
- `corepack pnpm check:purity` — exit **0**, **2 s** (25 effective-config negatives passed).
- `corepack pnpm check:process-tree` — exit **0**, **6 s**.
- `corepack pnpm check:expo` — exit **0**, **22 s** (config identity and offline Android export,
  teardown confirmed).

The aggregate verification exit was **1** solely because of the inherited
`apps/mobile/expo-env.d.ts` formatting failure. No pending, skipped, hung or failed check is counted
as a pass.

### Migration, privacy and recovery impact

Existing encrypted `schemaVersion: 1` workspaces upgrade forward once on an unlocked store read to
one "My chats" project, persisting atomically at the next workspace record revision with the
default and last-active pointers set; repeated reads and restarts are idempotent and preserve all
original session index entries and Pi JSONL payload bytes. Stored database revision remains `3`
(no structural migration was needed); transformations requiring the unlocked vault stay out of the
database-revision steps. Newer workspace versions, invalid project shapes/references and tampered
ciphertext are refused closed; a failed upgrade leaves the original ciphertext and revision intact
for retry. Project names, instructions, IDs, default/last-active pointers and membership live only
inside the existing encrypted workspace record; raw storage scans found no plaintext project
metadata. No dependency, lockfile, `.npmrc`, lifecycle grant, generated capability-matrix edit,
telemetry, real credential, private data or non-loopback network was added.

### Remaining evidence, next eligible task and explicit non-claims

- **Not done by this row:** project CRUD/UI and "Use for new chats" persistence (plan step 12),
  boot-to-blank-draft provisioning (plan step 11), local device-local default-workspace pointer
  storage, provider presets/discovery/capability work (steps 15–18), and export/import archive
  materialization beyond the shared schema/config projections. The next eligible plan step is **11**
  (boot to a blank draft with encrypted local data; gates A and B recorded in Entry 20).
- **Human/owner evidence still pending:** inherited `apps/mobile/expo-env.d.ts` formatting ownership,
  H1–H3 review, real Android/iOS/PWA device runs, hosted/live-provider checks, D-search provider
  choice and final C1–C10 disposition.
- **Explicit non-claims:** no C1–C10 acceptance, project UI completion, migration/UI step
  11/12 completion, platform/device pass, hosted result, live-provider result, owner decision
  beyond Entry 20 or release authorization is claimed by this entry.

---

## Entry 24 — Boot to a blank draft with encrypted local data (plan step 11 / checklist 2.2)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 4,
attempt `row-4-attempt-my6pq33g-5`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`. Worktree changes only: this row did not stage,
commit, amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`,
`agent/`, any earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, and preserved
the uncommitted step-8, step-9 and step-10 changes from rows 1–3, integrating them only where
step 11 required it.

### Decision / ADR posture

Owner decisions A and B were recorded approved in Entry 20; ADR 0006 (web key custody, amending
ADR 0004 for Web history only), ADR 0007 (project identity) and ADR 0004 (versioned envelope, AAD
binding, lock/reset) govern this row. This row implemented plan step 11: the pure core boot decision
and safe-default factory, the ADR 0006 origin-scoped non-extractable history key and versioned
`history-key` envelope variant, Web/mobile boot compositions, explicit protected-vault preservation,
explicit lock, temporary-chat fallback and first-eligible-Send creation. The H2 security review and
`threat-model.md` revisit required at plan step 31 remain pending and are not claimed here.

### Reproduction and proof

No standalone defect-regression reproduction was required for this feature row; the proof suite was
added first and then exercised end to end. An intermediate Chromium run after migrating the
mandatory-vault specs exposed three race/locator issues in the new blank-draft flow (Send disabled
until the catalog reloads after closing the provider sheet, the legacy `Personal` text locator
matching the use-case option instead of a workspace, and migrated helpers needing to wait for the
row to be durably created after clicking New session); all three were fixed and the final suite
passed.

Focused proof first: `corepack pnpm exec vitest run packages/core/src/bootstrap/bootstrap.test.ts
packages/storage/src/bootstrap.test.ts packages/storage/src/vault/restart.test.ts
packages/storage/src/vault/raw-records.test.ts` — exit **0**, **4 files / 36 tests passed**, 2.38 s.

- `packages/core/src/bootstrap/bootstrap.test.ts` proves every boot state (fresh, returning,
  interrupted provisioning, protected legacy passphrase vault, explicit lock, unavailable/error,
  recovery for missing metadata/key, missing native SecureStore key, device-locked, restored
  database, newer/corrupt schema and quota failure), never treating a failed read or ciphertext
  without metadata as fresh, plus the safe-default Personal/My chats factory.
- `packages/storage/src/bootstrap.test.ts` proves both SQLite and IndexedDB stores for concurrent
  default provisioning (one Personal/My chats pair, zero sessions), interrupted before/during/after
  creation and quota failure preserving prior data. It also runs the Web history provisioning
  sequence on both stores and interrupts every step (`history-key`, `history-envelope`,
  `default-workspace`) before and after the step, proving resume converges on one default pair.
- `packages/storage/src/vault/restart.test.ts` proves the non-extractable origin key persists and
  restores through a new adapter, concurrent profile creation converges on one key/ID pair, a
  history key cannot decrypt a passphrase-vault credential record, a missing key fails closed with
  ciphertext unchanged, a cancelled reset keeps data and a confirmed reset removes envelope + key,
  and a newer envelope version is refused closed without rewriting it.
- `packages/storage/src/vault/raw-records.test.ts` proves history-key IndexedDB holds only a
  non-extractable CryptoKey record + opaque IDs + ciphertext, with no plaintext workspace/session
  markers in raw vault or product records and no raw key byte export.
- `apps/web/e2e/first-run.spec.ts` proves fresh launch opens Personal + My chats with an empty
  composer, zero stored sessions, zero provider requests on launch/idle and no setup submission;
  two tabs racing converge on one pair with zero empty chats; first eligible Send creates the
  prompt snapshot and first authored turn in one session creation before streaming; explicit lock
  stays locked across reload, clears drafts and unlocks saved history; temporary chat is labeled
  and loses state on reload with zero provider requests; and a legacy passphrase vault stays
  protected, offers temporary chat, unlocks normally and is never mixed with automatic history.
- `apps/web/e2e/app-origin.spec.ts` now asserts the allowed-origin policy and zero provider
  requests on the fresh blank-draft launch plus a separate explicit protected-vault case.
- `apps/web/e2e/fixtures.ts` keeps explicit protected-vault helpers (`seedProtectedVault`,
  `createE2eVault`, `unlockE2eVault`) and adds `freshLaunch`; mandatory vault steps in
  `chat-stream.spec.ts`, `incognito.spec.ts`, `memory.spec.ts`, `providers.spec.ts`,
  `sessions.spec.ts` and the shared shell/appearance/search/model/privacy flows were migrated to
  explicit protected cases with every existing security assertion preserved.

### Changed paths (worktree, uncommitted; this row's edits)

- `packages/core/src/bootstrap/index.ts` (new), `packages/core/src/bootstrap/bootstrap.test.ts`
  (new), `packages/core/src/index.ts`, `packages/core/src/i18n/messages.ts`
- `packages/storage/src/ports.ts`, `packages/storage/src/vault/envelope.ts`,
  `packages/storage/src/vault/vault.ts`, `packages/storage/src/bootstrap.ts` (new),
  `packages/storage/src/bootstrap.test.ts` (new),
  `packages/storage/src/adapters/web-history-key.ts` (new), `packages/storage/src/web.ts`,
  `packages/storage/src/index.ts`, `packages/storage/src/vault/restart.test.ts`,
  `packages/storage/src/vault/raw-records.test.ts`
- `apps/web/src/lib/storage.ts`, `apps/web/src/App.tsx`,
  `apps/web/src/screens/VaultScreen.tsx`, `apps/web/src/screens/ChatScreen.tsx`,
  `apps/web/src/screens/TemporaryChat.tsx` (new)
- `apps/web/e2e/fixtures.ts`, `apps/web/e2e/app-origin.spec.ts`,
  `apps/web/e2e/first-run.spec.ts` (new), `apps/web/e2e/appearance.spec.ts`,
  `apps/web/e2e/chat-stream.spec.ts`, `apps/web/e2e/incognito.spec.ts`,
  `apps/web/e2e/local-search.spec.ts`, `apps/web/e2e/memory.spec.ts`,
  `apps/web/e2e/model-selection.spec.ts`, `apps/web/e2e/privacy.spec.ts`,
  `apps/web/e2e/providers.spec.ts`, `apps/web/e2e/sessions.spec.ts`,
  `apps/web/e2e/shell.spec.ts`
- `apps/mobile/lib/storage.ts`, `apps/mobile/components/StorageProvider.tsx`,
  `apps/mobile/components/VaultGate.tsx`, `apps/mobile/app/index.tsx`,
  `apps/mobile/app/privacy.tsx`,
  `apps/mobile/app/session/[workspaceId]/[sessionId].tsx`
- `docs/acceptance/family-chat.md` (this entry)

### Implementation summary

- **Pure core decision.** `decideBootstrap` consumes an observation of storage/schema/vault/product
  state and returns fresh, provisioning, returning, protected, explicitly-locked, unavailable or
  recovery with explicit provision/auto-unlock/unlock/temporary/legacy-preservation flags. It checks
  storage/schema failures and recovery states before any fresh decision, never treats missing
  metadata beside ciphertext as new, always preserves a passphrase vault as protected, and never
  auto-unlocks an explicit lock. `createDefaultPersonalWorkspace` builds the validated safe-default
  Personal workspace + My chats project with no sessions and no authority grants;
  `activeProjectIdForWorkspace` resolves a valid active project.
- **Web history key and envelope (ADR 0006).** Added the closed `history-key` keySource variant to
  the versioned envelope parser/serializer and a handle-based `HistoryKeyStore` port. The Web
  adapter generates an origin-scoped non-extractable AES-256-GCM CryptoKey, persists it in a
  dedicated record inside the existing `pi-mobile-web-vault` IndexedDB database, and exposes only
  has/ensureProfile/encrypt/decrypt/delete handle operations. The history vault implementation
  never exposes raw key bytes and uses distinct verifier/wrap paths from the passphrase vault, so a
  history key cannot authenticate or decrypt passphrase-vault provider credentials. Existing
  passphrase envelopes at record 1 are detected first and left byte-for-byte untouched.
- **Web boot composition.** `apps/web/src/lib/storage.ts` inspects the passphrase envelope, history
  key record and product rows before deciding. A fresh profile runs the recoverable three-step
  provisioning sequence with opaque default IDs persisted with the history key, creates one
  Personal/My chats pair and stores no session; an interrupted profile resumes idempotently; a
  returning history profile transparently unlocks the history key and restores its active
  workspace/project; a history-key explicit lock stays locked across reload via a non-secret
  sessionStorage marker and unlocks only on explicit action. Reset deletes the product database
  before clearing the vault/key so a blocked database in another tab leaves data intact; a failed
  reset reloads the intact state. `TemporaryChat` is an in-memory, clearly labeled fallback for
  unavailable storage or a protected legacy vault with a reload-loss warning and zero provider
  requests. Settings shows the saved-in-this-browser/clearing-site-data disclosure.
- **Web shell.** Fresh/returning history profiles open directly into the Personal workspace's
  My chats project with an empty composer. The first eligible Send validates the target, endpoint
  consent, limits and credential on fresh inputs, then creates the prompt snapshot and first
  authored turn in one session creation before streaming; failed persistence restores the draft
  with zero provider calls. The protected passphrase unlock/reset flow and temporary option remain
  available, and explicit lock stops/unmounts active work, clears drafts and session secrets, and
  invalidates in-flight results.
- **Native composition.** `createMobileStorage` transparently initializes a fresh SecureStore vault
  and default Personal/My chats pair, auto-opens a returning SecureStore vault unless an explicit
  lock marker is persisted in the SQLite meta table, and reports device-locked, missing-key and
  restored-database states honestly while leaving prior rows intact. Reset returns to a fresh
  provisioned profile after confirmation. `StorageProvider`, `VaultGate` and the index route consume
  the decision (redirecting to the blank draft), and the native session route supports a `new`
  draft whose first eligible Send creates the snapshot and first authored turn together; explicit
  lock clears drafts/incognito/recovery stores and destroys the live key.

### Full serial offline verification (Node v24.22.2, pnpm 10.34.9)

Run serially from the repository root; each command exited on its own:

- `corepack pnpm lint` — exit **0**, **8 s**.
- `corepack pnpm typecheck` — exit **0**, **20 s**.
- `corepack pnpm test` — exit **0**, **11 s**; **88 files / 1425 tests passed** (Vitest 7.75 s).
- `corepack pnpm check:storage-fixtures` — exit **0**, **6 s** (8 entries matched).
- `corepack pnpm corpus:check` — exit **0**, **9 s** (10 workspaces / 500 sessions matched).
- `corepack pnpm build` — exit **0**, **11 s** (480 emitted files; no test support/sentinel leak).
- `corepack pnpm check:dist` — exit **0**, **1 s** (480 emitted files).
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **85 s**; **47 Chromium tests
  passed** (1.2 m).
- `corepack pnpm format:check` — exit **1**, **9 s**; sole flagged file is the inherited, untouched
  `apps/mobile/expo-env.d.ts`.
- `corepack pnpm check:docs` — exit **0**, **6 s** (capability matrix self-test passed; checked-in
  bytes matched, 5807 bytes, sha256 `4b6f575dca5492c6fb19d4d0e7a0c2f995be1a726f92f139401c29f41b4e8fb9`).
- `corepack pnpm check:repo` — exit **0**, **1 s**.
- `corepack pnpm check:fixtures` — exit **0**, **5 s** (91 files / 272882 bytes; 9 reviewed
  findings matched).
- `corepack pnpm check:guards` — exit **0**, **24 s** (all disposable probes passed).
- `corepack pnpm check:purity` — exit **0**, **3 s** (25 effective-config negatives passed).
- `corepack pnpm check:process-tree` — exit **0**, **5 s**.
- `corepack pnpm check:expo` — exit **0**, **30 s** (config identity and offline Android export,
  teardown confirmed).

The aggregate verification exit was **1** solely because of the inherited
`apps/mobile/expo-env.d.ts` formatting failure. No pending, skipped, hung or failed check is counted
as a pass.

### Migration, privacy and recovery impact

New profiles only provision the origin-scoped history key and default Personal/My chats pair; no
existing workspace, session, memory, provider or passphrase envelope is re-wrapped, converted,
reset or mixed. Existing passphrase vaults keep their envelope byte-for-byte, remain protected and
unlock as before; legacy protected records are never decrypted by the history key and the two
histories are never merged. Web history-key envelopes are versioned and newer/unknown key sources
or versions refuse closed without rewriting stored bytes; missing key, wrong key, quota failure,
blocked/cancelled reset and interrupted provisioning preserve prior data and resume idempotently.
Raw IndexedDB scans found no plaintext titles/markers and confirmed the stored key is
non-extractable; only opaque IDs, the key handle and ciphertext exist. No dependency, lockfile,
`.npmrc`, lifecycle grant, generated capability-matrix edit, telemetry, real credential, private
data or non-loopback network was added; normal launch and idle made zero provider requests. The
browser-managed history key retains the ADR 0004 Web caveat (same-profile scripts/extensions can
request decryption) and trades shared-browser-profile protection for convenience, which the
Settings disclosure and step-31 threat-model revisit must keep explicit.

### Remaining evidence, next eligible task and explicit non-claims

- **Not done by this row:** project CRUD/UI and "Use for new chats" persistence (plan step 12),
  optional protected-history conversion (explicit later reviewed action), provider
  presets/discovery/capability work (steps 15–18), step-22 optional biometric/PIN key model (unset
  by Entry 20) and step-31 security review/`threat-model.md` update. Native device-locked handling
  is covered by focused composition/decision tests only and awaits real device evidence. The next
  eligible plan step is **12** (manage projects inside workspaces).
- **Human/owner evidence still pending:** inherited `apps/mobile/expo-env.d.ts` formatting ownership,
  H1–H3 review, real Android/iOS/PWA device runs (SecureStore restart/lock/recovery), hosted and
  live-provider checks, D-search provider choice and final C1–C10 disposition.
- **Explicit non-claims:** no C1–C10 acceptance, project management/UI completion (step 12),
  platform/device pass, hosted result, live-provider result, security review closure, owner
  decision beyond Entry 20 or release authorization is claimed by this entry.

---

## Entry 25 — Manage projects inside workspaces (plan step 12 / checklist 2.3)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 5,
attempt `row-5-attempt-my6r2ifi-6`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`. Worktree changes only: this row did not stage,
commit, amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`,
`agent/`, any earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, and preserved
the uncommitted rows 1–4 changes from steps 8–11, integrating them only where step 12 required it.

### Decision / ADR posture

Owner decision B was recorded as approved in Entry 20 and ADR 0007 (project identity inside the
workspace boundary) is Accepted. This row implemented plan step 12 on the existing step-10
schema foundation: pure name-only project create, rename, select, move-session-within-workspace,
archive, restore and confirmed deletion with counts/destination validation; atomic persistence of
`defaultProjectId`/`lastActiveProjectId` and chat deletion; web and native project-management
controls; per-scope draft restore; and stale-result cancellation. No schema version bump, migration,
database revision change or new capability was added: projects remain metadata inside the existing
encrypted workspace document, the workspace stays the permission ceiling, and session Pi payloads
are never rewritten by project operations.

### Reproduction and proof

The proof suite was added and run first; no standalone pre-fix defect reproduction was required for
this feature row. focused results:

- `corepack pnpm exec tsc -p packages/core/tsconfig.build.json && corepack pnpm exec vitest run
packages/core/src/projects/projects.test.ts packages/core/src/i18n/messages.test.ts
packages/core/src/chat/readiness.test.ts packages/core/src/use-cases/session.test.ts
packages/core/src/bootstrap/bootstrap.test.ts` — exit **0**, **5 files / 65 tests**, 1.34 s.
- `corepack pnpm exec vitest run packages/core/src/projects packages/core/src/i18n
packages/storage/src/store/node-sqlite.conformance.test.ts
packages/storage/src/store/indexeddb.conformance.test.ts` — exit **0**, **4 files / 77 tests**,
  2.06 s.
- `corepack pnpm exec vitest run packages/storage/src/store/node-sqlite.conformance.test.ts
packages/storage/src/store/indexeddb.conformance.test.ts
packages/storage/src/store/session-page.test.ts` — exit **0**, **3 files / 64 tests**, 2.42 s.
- `corepack pnpm --filter @pi-mobile/web test:e2e e2e/projects.spec.ts` — exit **0**, **2 Chromium
  tests passed**, 23.1 s. The first journey covers name-only create, rename, select,
  archive/restore and archived discovery, per-project draft restore, isolation of sessions with
  identical titles by id/project, moving a chat while the raw encrypted session record
  (nonce/ciphertext/tag/revision and session id) stays byte-identical, deleting the current
  project with visible counts/scope and an explicit destination (chats move, no resurrection after
  reload), and deleting a new project with explicit chat deletion (session rows removed and active
  project kept valid). The second journey deliberately delays the next WebCrypto decrypt, starts
  opening the previous project's chat, switches projects, and proves the stale result never paints
  into the new project while that project's own chat still opens.

### Changed paths (worktree, uncommitted; this row's edits)

- `packages/core/src/projects/index.ts` (new), `packages/core/src/projects/projects.test.ts` (new)
- `packages/core/src/index.ts`, `packages/core/src/i18n/messages.ts`,
  `packages/core/src/use-cases/session.ts`, `packages/core/src/chat/readiness.ts`
- `packages/storage/src/ports.ts`, `packages/storage/src/store/sqlite-store.ts`,
  `packages/storage/src/store/indexeddb-store.ts`, `packages/storage/src/bootstrap.test.ts`,
  `packages/storage/src/test-support/store-conformance.ts`
- `apps/web/src/App.tsx`, `apps/web/src/components/ProjectsPanel.tsx` (new),
  `apps/web/src/components/SessionList.tsx`, `apps/web/src/screens/ChatScreen.tsx`,
  `apps/web/src/screens/chat/SessionControls.tsx`, `apps/web/e2e/projects.spec.ts` (new)
- `apps/mobile/components/ProjectsPanel.tsx` (new), `apps/mobile/components/SessionList.tsx`,
  `apps/mobile/app/workspace/[workspaceId].tsx`,
  `apps/mobile/app/session/[workspaceId]/[sessionId].tsx`
- `docs/acceptance/family-chat.md` (this entry)

### Implementation summary

- **Pure core operations.** Added `packages/core/src/projects/index.ts` with validated pure
  create/rename/select/move-session/archive/restore/delete operations plus chat counts, draft-scope
  keys and shared error keys. Names are trimmed and bounded; display names may repeat while identity
  stays the opaque UUID; unknown/deleted ids fail closed. Moving a session changes only the index
  entry's `projectId` (id, title, timestamp, archive state and payload untouched). Archiving the
  active/default project or deleting the current/default project atomically chooses a valid
  unarchived replacement; the last unarchived project cannot be archived or deleted. Deleting a
  project with contained chats requires an explicit destination project in the same workspace or an
  explicit chat deletion choice; invalid/archived destinations are refused. All operations
  re-validate through `parseWorkspaceDocument`.
- **Storage semantics.** Extended `WorkspaceRepository` with `updateWithSessionDeletions(document,
expectedRevision, sessionIds)` implemented atomically in both SQLite and IndexedDB (validated
  document, expected revision, indexed session membership, session row deletion and workspace update
  in one transaction with rollback on stale/missing/id-still-listed input). `SessionPageRequest`
  accepts optional `projectId` and `includeArchived` filters applied before stable ordering; session
  creation refuses archived project destinations. No schema/storage revision changed.
- **Config/readiness project context.** `createChatSession` and `resolveChatReadiness` accept an
  optional `projectId` so the active project's closed defaults overlay the workspace layer without
  widening workspace authority; both shells pass the active project id on create, incognito,
  readiness and first Send.
- **Web shell.** Added `ProjectsPanel` to the persistent rail: name-only create/rename, select,
  archive/restore, archived-project discovery and deletion confirmation showing exact chat counts,
  scope text and the required explicit destination or explicit chat deletion. `SessionControls`
  adds move-chat-to-project with the payload/prompt-snapshot preservation notice. `SessionList`
  filters by active project and cancels stale page loads through its generation guard. Composer
  drafts are keyed by workspace + project + chat (or blank draft), restored on switch and
  invalidated on lock; switching projects resets open chat state, aborts/discards the turn and
  bumps a scope epoch so late chat loads cannot paint; search-result opening selects the result's
  project first. Existing protected/fresh-launch and zero-request launch behavior is preserved.
- **Native shell.** Added the equivalent accessible project panel on the workspace route (name-only
  create, rename, select, archive/restore, archived discovery and confirmed deletion with counts,
  explicit destination buttons or explicit chat deletion), session-list project filtering and
  move-chat-to-project on the session route. Native drafts are keyed by workspace + project + chat
  so blank drafts restore per project; existing SecureStore/SQLite/vault behavior is unchanged.
- **Tests.** New pure core project-operation tests; store conformance additions for project/archive
  paging, payload-preserving moves and atomic `updateWithSessionDeletions` rollback/commit on both
  stores; Chromium `projects.spec.ts` lifecycle/draft/isolation/move/archive/restore/delete/stale
  journey. Existing suites stay green.

### Full serial offline verification (Node v24.22.2, pnpm 10.34.9)

Run serially from the repository root after the final lint fix; each command exited on its own:

- `corepack pnpm lint` — exit **0**, **14 s**.
- `corepack pnpm typecheck` — exit **0**, **29 s**.
- `corepack pnpm test` — exit **0**, **14 s**; **89 files / 1441 tests passed** (Vitest 8.49 s).
- `corepack pnpm check:storage-fixtures` — exit **0**, **9 s** (8 entries matched).
- `corepack pnpm corpus:check` — exit **0**, **12 s** (10 workspaces / 500 sessions matched).
- `corepack pnpm build` — exit **0**, **14 s** (484 emitted files; no test support/sentinel leak).
- `corepack pnpm check:dist` — exit **0**, **1 s** (484 emitted files).
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **118 s**; **49 Chromium tests
  passed** (1.7 m).
- `corepack pnpm format:check` — exit **1**, **14 s**; sole flagged file is the inherited, untouched
  `apps/mobile/expo-env.d.ts`.
- `corepack pnpm check:docs` — exit **0**, **5 s** (capability matrix self-test passed; checked-in
  bytes matched, 5807 bytes, sha256 `4b6f575dca5492c6fb19d4d0e7a0c2f995be1a726f92f139401c29f41b4e8fb9`).
- `corepack pnpm check:repo` — exit **0**, **1 s**.
- `corepack pnpm check:fixtures` — exit **0**, **5 s** (91 files / 272882 bytes; 9 reviewed
  findings matched).
- `corepack pnpm check:guards` — exit **0**, **20 s** (all disposable probes passed).
- `corepack pnpm check:purity` — exit **0**, **3 s** (25 effective-config negatives passed).
- `corepack pnpm check:process-tree` — exit **0**, **5 s**.
- `corepack pnpm check:expo` — exit **0**, **20 s** (config identity and offline Android export,
  teardown confirmed).

The aggregate verification exit was **1** solely because of the inherited
`apps/mobile/expo-env.d.ts` formatting failure. No pending, skipped, hung or failed check is counted
as a pass. An earlier verification pass failed `lint` on one unused import in `ChatScreen.tsx`; that
import was removed and the full block above was rerun.

### Migration, privacy and recovery impact

No schema-version bump, storage-revision change, fixture rewrite or data migration was added; the
step-10 v2 encrypted workspace record already carries projects, pointers and membership. Project
names, pointers and membership stay inside that encrypted record with no new plaintext columns,
stores or indexes. Project operations update only the workspace document at its expected revision,
except atomic project deletion with explicit chat deletion, which removes those session rows and
updates the workspace in one transaction (SQLite transaction; IndexedDB seals before its readwrite
transaction); stale revisions and missing ids roll back. Moving a chat changes only membership and
proves byte-identical encrypted session records and unchanged session revisions; archive/restore
and delete never grant capabilities or rewrite Pi payloads. Drafts remain in memory only and are
cleared on lock; switching projects restores the right per-project/chat draft and drops stale async
results. A deleted workspace or project is never resurrected, and deleting the active/default
project atomically selects a valid unarchived replacement, including on reload. No dependency,
lockfile, `.npmrc`, lifecycle grant, telemetry, real credential, private data, non-loopback network or
generated capability-matrix edit was added.

### Remaining evidence, next eligible task and explicit non-claims

- **Not done by this row:** the responsive persistent-shell redesign (plan step 13), local search
  extensions (step 14), optional protected-history conversion, provider presets/discovery/capability
  work (steps 15–18), managed project/workspace import/export and "Use for new chats" persistence.
  Native project management is implemented and typechecked/exported but has no on-device runtime
  e2e in this repository; real Android/iOS accessibility/visual/device evidence remains owner work.
  The next eligible plan step is **13** (deliver the responsive chat shell, 3.2).
- **Human/owner evidence still pending:** inherited `apps/mobile/expo-env.d.ts` formatting ownership,
  H1–H3 review, real Android/iOS/PWA device runs (including native project management and SecureStore
  restart/lock/recovery), hosted and live-provider checks, D-search provider choice and final C1–C10
  disposition.
- **Explicit non-claims:** no C1–C10 acceptance, native device/runtime pass, platform/device pass,
  hosted result, live-provider result, security review closure, step-13 shell completion, owner
  decision beyond Entry 20 or release authorization is claimed by this entry.

---

## Entry 26 — Provider setup with equal paid/custom paths, reviewed presets and destination confirmation (plan step 15 / checklist 2.4)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 6,
attempt `row-6-attempt-my6snxih-8`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`. Worktree changes only: this row did not stage,
commit, amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`, `agent/`,
any earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, and preserved rows 1–5.
The two partial row-6 edits found in the worktree (`packages/core/src/i18n/messages.ts` provider
strings and the step-9 baseline in `packages/core/src/providers/rules.ts`) were inspected, kept and
completed rather than assumed to compile.

### Decision / ADR posture

Owner decision C was recorded in Entry 20: ADR 0008 items 1–7 and ADR 0005 item 8 are accepted.
This row implemented step 15: shared web/mobile provider setup validation and reviewed versioned
presets, the guided Choose provider → Confirm or enter endpoint → Enter key → Select model →
Connect flow with Custom OpenAI-compatible and an advanced Anthropic-compatible option at the same
level, destination/key-lifetime/test-cost/next-action disclosure before key entry, honest pending
paid browser/native routes, explicit disconnected/pending/failed/reconnect states, and
destination-change confirmation before existing chat history is transmitted. Step 9's canonical
destination binding, credential detach, Test→Probe rule and manual provider setup remain in place.
No per-vendor paid browser route was claimed supported, no `List models` operation/capability or
wire-ID mapping (steps 16–18) was added, and no ADR/schema version was changed.

### Changed paths (worktree, uncommitted; this row's edits)

- `packages/core/src/providers/setup.ts` (new), `packages/core/src/providers/setup.test.ts` (new),
  `packages/core/src/providers/index.ts`
- `packages/core/src/chat/readiness.ts`, `packages/core/src/chat/readiness.test.ts`
- `packages/core/src/contracts/schema.ts`
- `packages/core/src/i18n/messages.ts` (completed the partial provider setup strings)
- `packages/storage/src/ports.ts`, `packages/storage/src/store/sqlite-store.ts`,
  `packages/storage/src/store/indexeddb-store.ts`,
  `packages/storage/src/test-support/store-conformance.ts`
- `apps/web/src/lib/providers.ts`, `apps/web/src/screens/ProvidersScreen.tsx`,
  `apps/web/src/screens/ChatScreen.tsx`, `apps/web/src/App.tsx`
- `apps/mobile/lib/providers.ts`, `apps/mobile/components/ProviderForm.tsx`,
  `apps/mobile/app/session/[workspaceId]/[sessionId].tsx`
- `apps/web/e2e/fixtures.ts`, `apps/web/e2e/providers.spec.ts`,
  `tooling/fake-provider/server.mjs`
- `docs/acceptance/family-chat.md` (this entry)

### Implementation summary

- **Shared validation and reviewed presets.** Added pure core setup policy exporting frozen
  version-1 reviewed presets for OpenAI and Anthropic (protocol, reviewed base URL/base path,
  required headers, API-version header where reviewed, supported-client status, honest unknown
  limits and safe display name) beside Custom OpenAI-compatible and advanced
  Anthropic-compatible options at the same level. Nothing is preselected; internal provider ids
  are generated locally and made unique against the catalog; endpoint validation reuses the
  canonical authority reader and endpoint classifier, preserves custom base-path prefixes, refuses
  invalid/userinfo/denied endpoints and reports a changed paid preset endpoint as a custom
  connection requiring a fresh key. Model setup accepts a wire-safe model id and optional display
  name without requiring an internal id or token budgets, using conservative app-side defaults
  labeled as declared until a Probe reports otherwise. Paid browser/native route statuses stay
  `pending-owner`/`pending-native` with honest pending messages; custom servers disclose their own
  exact-origin/header/streaming requirements.
- **Disclosure and guided web/mobile UI.** Both `ProvidersScreen.tsx` and the native
  `ProviderForm.tsx` now share the five-step guided flow (`Choose provider` → `Confirm or enter
endpoint` → `Enter key` → `Select model` → `Connect`), a preset-details list (version, base path,
  required headers, client-route status, limits) and a disclosure shown before any key input with
  base URL, canonical destination, masked key placeholder, key lifetime, potential Test cost
  (one small prompt, max 1 output token; Probe metadata-only after Test) and next action. Preset,
  option selection resets credential/checks; manual setup remains available under its own heading;
  editing an existing provider shows the same destination/masked-key/lifetime/test-cost disclosure
  and supports replacement and key removal. The partial i18n provider strings were completed and
  kept in the deterministic test locale.
- **Explicit credential and reconnect states.** Added a pure per-destination credential-status
  store and `credentialStateForStatus`/auth-failure classification shared by both shells. Test
  moves a destination through `pending` → `verified` or `failed` (401/403/MissingSecret) and resets
  to unverified on abort, save, replacement, removal or deletion. The shared readiness resolver
  now distinguishes missing/expired credentials (`chat.disconnectedNotice`), pending and failed
  checks, while provider/model deletion keeps the reconnect notice; all non-ready states block
  Send and preserve the composer draft. Both chat screens show the notice with a Reconnect action
  that opens Providers without unmounting the web chat or losing the native draft/project.
- **Destination-change confirmation and persistence.** Added an optional encrypted
  `lastDestination` location key on the workspace session index, written atomically by
  `createSession`/`appendMessage` in both SQLite and IndexedDB and preserved across project moves
  and restarts. The stored value is only the canonical `(endpoint including base path, protocol,
provider id)` location, never a credential reference or secret; replacing a key for the same
  location does not trigger a destination change. Web and native chat screens compare the
  previous location to the Send/Retry target and require explicit confirmation showing previous
  and new destinations, history count (included), files (`None`) and memory state (`Off`/included).
  Cancel clears the prompt, keeps the exact draft and sends zero requests; Confirm sends to the
  new destination and updates the recorded destination. There is no hidden provider switch or
  automatic paid fallback.
- **Offline fake-provider coverage.** Focused core tests cover preset equality/no preselection,
  paid route pending, custom prefixes and no duplicate protocol path segments, validation/LAN/
  userinfo refusals, model defaults, disclosure fields/next action, destination-change decisions,
  equal model names per destination, credential status isolation, pending/failed/disconnected
  notice mapping and auth-failure classification. Store conformance covers atomic destination
  recording on create/append. Chromium `providers.spec.ts` now covers guided setup, disclosure
  before key entry, paid pending route wording, a custom `/team/v1` path request, configure/
  replace/forget/reconnect preserving draft/project, failed credential blocking Send, destination
  change cancel with zero requests plus confirmed send to the new path, and an unreachable home
  server returning 404 with zero requests to a second fake origin sharing the same model id/name.
  The fake-provider tool now serves custom path prefixes and path-based scenario selection; its
  self-test stayed green (45 checks).

### Reproduction and focused verification (before the full block)

Focused tests initially failed on the new setup/host fixture expectations (classification of
`example.org` hosts and status-store notification count) and on two e2e timing/selection details;
these were fixed in the tests/UI rather than weakening any assertion. Final focused runs:
`corepack pnpm exec vitest run packages/core/src/providers/setup.test.ts
packages/core/src/chat/readiness.test.ts packages/core/src/i18n/messages.test.ts` — exit **0**,
**35 passed**; `corepack pnpm exec vitest run packages/core/src/providers
packages/core/src/chat packages/core/src/i18n/messages.test.ts
packages/storage/src/store/indexeddb.conformance.test.ts
packages/storage/src/store/node-sqlite.conformance.test.ts` — exit **0**;
`corepack pnpm --filter @pi-mobile/web test:e2e e2e/providers.spec.ts` — exit **0**, **10 passed**;
`node tooling/fake-provider/server.mjs --self-test` — exit **0**, **45 checks**; Prettier on all
changed source/test files — exit **0**.

### Full serial offline verification (Node v24.22.2, pnpm 10.34.9)

Run serially from the repository root after the final lint fix (removed two
`eslint-disable react-hooks/exhaustive-deps` comments whose rule is not configured); each command
exited on its own:

- `corepack pnpm lint` — exit **0**, **10 s**.
- `corepack pnpm typecheck` — exit **0**, **34 s**.
- `corepack pnpm test` — exit **0**, **16 s**; **90 files / 1454 tests passed**.
- `corepack pnpm check:storage-fixtures` — exit **0**, **9 s** (8 entries matched).
- `corepack pnpm corpus:check` — exit **0**, **13 s** (10 workspaces / 500 sessions matched).
- `corepack pnpm build` — exit **0**, **13 s** (488 emitted files; no test support/sentinel leak).
- `corepack pnpm check:dist` — exit **0**, **1 s** (488 emitted files).
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **121 s**; **54 Chromium tests
  passed** (1.8 m).
- `corepack pnpm format:check` — exit **1**, **9 s**; sole flagged file is the inherited, untouched
  `apps/mobile/expo-env.d.ts`.
- `corepack pnpm check:docs` — exit **0**, **3 s** (capability matrix self-test passed; checked-in
  bytes matched, 5807 bytes, sha256 `4b6f575dca5492c6fb19d4d0e7a0c2f995be1a726f92f139401c29f41b4e8fb9`).
- `corepack pnpm check:repo` — exit **0**, **0 s**.
- `corepack pnpm check:fixtures` — exit **0**, **3 s** (91 files / 272882 bytes; 9 reviewed findings
  matched).
- `corepack pnpm check:guards` — exit **0**, **15 s** (all disposable probes passed).
- `corepack pnpm check:purity` — exit **0**, **1 s** (25 effective-config negatives passed).
- `corepack pnpm check:process-tree` — exit **0**, **5 s** (teardown confirmed).
- `corepack pnpm check:expo` — exit **0**, **16 s** (config identity and offline Android export,
  teardown confirmed).

The aggregate verification exit was **1** solely because of the inherited
`apps/mobile/expo-env.d.ts` formatting failure. No pending, skipped, hung or failed check is counted
as a pass. An earlier block failed `lint` on the two unconfigured rule-disable comments; they were
removed and the full block above was rerun.

### Migration, privacy and recovery impact

No dependency, lockfile, `.npmrc`, lifecycle grant, telemetry, real credential, private data,
non-loopback network, generated capability-matrix edit or provider-catalog fixture rewrite was
added. No provider document shape changed: presets generate ordinary `ProviderDocument` records
and the existing save/cleanup orchestration still binds credentials only after the canonical
destination is confirmed. The only persistence addition is an optional encrypted workspace
session-index field `lastDestination` carrying the canonical non-secret location key written with
session create/append; existing workspaces and payloads remain readable with no migration, both
stores validate it through the closed schema, and project moves/restart preserve it. The
fake-provider tooling remains test-only on loopback and still records header names only, never
values. Keys are write-only in both shells, disclosures always show the static masked placeholder,
credential statuses carry no secret/reference, and failed cleanup remains redacted through step 9.

### Remaining evidence, next eligible task and explicit non-claims

- **Not done by this row:** steps 16–18 (metadata-only `List models`, capability evidence and
  wire-ID mapping), step 13/14/17–32 remaining plan work, any per-vendor paid browser-route
  approval or platform verification, native device/PWA runtime e2e, hosted/live-provider proof,
  and managed import/export. Native provider setup and destination confirmation are implemented
  and typechecked/exported but have no on-device runtime e2e in this repository. The next eligible
  plan step is **16**.
- **Human/owner evidence still pending:** inherited `apps/mobile/expo-env.d.ts` formatting
  ownership, per-vendor direct paid browser approval, H1–H6 review/device/live-provider checks,
  D-search provider choice and final C1–C10 disposition.
- **Explicit non-claims:** no C1–C10 acceptance, native device/runtime pass, platform/device pass,
  hosted result, live-provider result, paid browser compatibility claim, security review closure,
  step-16/17/18 completion, owner decision beyond Entry 20 or release authorization is claimed by
  this entry.

---

## Entry 27 — Safe model discovery and wire-ID mapping (plan step 16 / checklist 4.2a)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 7, attempt
`row-7-attempt-my6tvmfh-9`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`. Worktree changes only: this row did not stage, commit,
amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`, `agent/`, any
earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, and preserved the uncommitted
rows 1–6 worktree changes.

### Decision / ADR posture

Entry 20 recorded owner decision C: ADR 0008 items 1–8 are Accepted, including the approved
user-initiated metadata-only **List models** action (32 KiB / 200 models, no background polling)
and capability/wire-ID mapping, and ADR 0005 is accepted as written. This row implemented plan
step 16 only: the separate List models contract and fake-provider proof, safe internal-ID ↔ service
wire-ID separation (including `vendor/model`), per-(capability, protocol, endpoint, model, version)
capability evidence with honest `unknown` limits distinct from conservative app budgets, the shared
web/native guided-setup List models UI, and the focused/Chromium proofs. Probe remains gated on the
matching successful Test; Test remains one explicit potentially billable small prompt; step 17
(unified capability-driven pickers/thinking/protocol encoding) was not started.

### Reproduction and proof

New focused regression coverage was added alongside the implementation:

- `packages/core/src/providers/discovery.test.ts` — one explicit action = one transport call,
  bounded 200-model cap and truncation, exact wire-ID validation (control characters, whitespace,
  201 characters), deduplication, safe internal-id mapping/collisions with `vendor/model`, stable
  reuse of existing IDs, incomplete metadata with `unknown` evidence sources and conservative app
  budgets, no inference from names, stale endpoint/check-key and post-await epoch discard, abort,
  missing secret, denied endpoint, auth/403/429/404/405/501 failures, ephemeral-secret zero-fill,
  and last-known-good merging.
- `packages/core/src/contracts/wire-evidence.test.ts` — closed-schema acceptance of optional
  `wireId`/`capabilityEvidence`, legacy model readability, refusal of newer evidence versions,
  mismatched evidence model IDs, duplicate tuples, malformed evidence values/endpoints and newer
  catalog schema versions.
- `packages/core/src/transport/protocols/wire-id.test.ts` — all three protocol builders send the
  exact wire ID (`vendor/model`) rather than the safe internal ID.
- `packages/storage/src/transport/provider-check.test.ts` — listing GET path/custom prefix,
  Anthropic `has_more`/`after_id` bounded paging, page cap truncation, 200-model cap, incomplete
  metadata, invalid entries, malformed/oversized/redirect/denied refusal, 401/403/429 statuses,
  5 s total deadline and caller cancellation.
- `apps/web/e2e/providers.spec.ts` — Chromium proofs for explicit one-request listing, zero
  background listing on launch/return, `vendor/model` selection and export, incomplete metadata,
  unavailable/empty listing with manual entry, 401/429 recovery states, cancellation, stale
  endpoint-edit discard, duplicate removal, and truncated paginated partial results preserving
  last-known-good models.

Focused runs before the full block:

- `corepack pnpm exec vitest run packages/core/src/providers packages/core/src/contracts
packages/core/src/transport/protocols/wire-id.test.ts
packages/storage/src/transport/provider-check.test.ts` — exit **0**, **14 files / 226 tests
  passed**, 1.29 s.
- `node tooling/fake-provider/server.mjs --self-test` — exit **0**, **59 checks** (added listing,
  prefixed listing, paging, empty, duplicates, 403/429, malformed and oversized listing checks;
  recorder still records exactly four fields).
- `corepack pnpm --filter @pi-mobile/web test:e2e e2e/providers.spec.ts` — exit **0**, **15 passed**
  (one initial dedup test needed its model selection filled before Connect; the assertion was
  kept and the focused rerun passed).

### Changed paths (worktree, uncommitted; this row's edits)

- `packages/core/src/contracts/schema.ts`, `contracts/index.ts`, `contracts/parse.ts`,
  `contracts/wire-evidence.test.ts` (new)
- `packages/core/src/providers/model-identity.ts` (new), `providers/discovery.ts` (new),
  `providers/discovery.test.ts` (new), `providers/setup.ts`, `providers/setup.test.ts`,
  `providers/rules.ts`, `providers/probe.ts`, `providers/index.ts`
- `packages/core/src/transport/credentials.ts`,
  `transport/protocols/{anthropic-messages,openai-completions,openai-responses}.ts`,
  `transport/protocols/wire-id.test.ts` (new)
- `packages/core/src/i18n/messages.ts`
- `packages/storage/src/transport/provider-check.ts`, `transport/provider-check.test.ts`,
  `transport/transport-audit.test.ts`, `storage/src/{web,expo,node}.ts`
- `apps/web/src/lib/providers.ts`, `lib/transport.ts`, `screens/ProvidersScreen.tsx`,
  `apps/web/e2e/providers.spec.ts`
- `apps/mobile/lib/providers.ts`, `lib/transport.ts`, `components/ProviderForm.tsx`
- `tooling/fake-provider/server.mjs`
- `docs/acceptance/family-chat.md` (this entry)

No contract fixture, storage fixture, manifest, lockfile, `.npmrc`, dependency or generated
capability-matrix byte was changed.

### Implementation summary

- **Separate List models contract and policy.** Added `listProviderModels` and
  `ProviderModelListingTransport` in core, with a storage `createProviderListingTransport` wired
  into both web and mobile transports as `storage.transport.list`. One explicit action performs a
  bounded metadata-only sequence (no inference body, no polling/retry): 5 s total deadline, 32 KiB
  per-response cap, redirect/peer/endpoint policy on every page, Anthropic `limit`/`after_id`
  paging capped at 4 pages, 200-model cap and explicit `truncated` reporting. Invalid entries are
  skipped and counted; duplicates are removed and counted; `401/403`, `429`, `404/405/501`,
  malformed, oversized, timeout, aborted and stale outcomes have typed classifications and copy.
  Stale dispatch/result checks reuse the canonical `providerCheckKey` plus an epoch callback, and
  the guided-setup action aborts/discards on endpoint, protocol, LAN-consent, option or save edits.
- **Wire-ID mapping and capability evidence.** Added optional `wireId` and `capabilityEvidence`
  fields to the closed model schema/known paths/parser (schema version remains 2; legacy documents
  parse unchanged; newer versions still refuse). `wireId` is bounded to 200 printable control-free
  characters; internal IDs remain `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, with deterministic hashing
  and collision suffixes for `vendor/model` forms so no remote string is ever a filename. All three
  protocol builders emit `modelWireId(model)` and `providerCheckKey` includes it. Capability
  evidence records `(capability, source, protocol, endpoint, model, version=1, value?)`; listing
  reports `declared` values and `unknown` for absent metadata while candidates carry conservative
  app request budgets, Probe updates reported fields to `probed` while preserving user-sourced
  models, and manual/listed models record `user` overrides. No capability is inferred from names.
- **Shared web/native guided setup UI.** Both `ProvidersScreen.tsx` and `ProviderForm.tsx` add the
  user-initiated **List models** button after endpoint/key entry, a Cancel listing control, loading,
  empty, truncated, error and duplicate/invalid notices, and selectable candidate rows showing
  exact wire ID, safe internal ID and honest reported/unknown limits. Manual model-ID/name entry
  remains available at all times and works when listing is unavailable, empty, rejected or fails.
  Selecting a candidate stores the exact wire ID and preserves evidence; Connect saves the
  validated model only on explicit user action; existing Test→Probe gating, destination binding,
  credential detach and no-hidden-fallback behavior are unchanged. The normal model form also
  accepts `vendor/model` wire IDs and maps them to safe internal IDs.
- **Minimal loopback fake-provider extension.** `tooling/fake-provider/server.mjs` now serves
  `GET` listing at `/v1/models` and custom prefixes, allows `GET` in CORS, and adds scenarios
  `empty`, `paging`, `duplicates`, `partial`, `403`, `429` plus listing `slow`, `malformed` and
  `oversized` responses. No remote host, TLS, secret logging or recorder field was added (still
  exactly `headerNames,method,origin,path`).

### Full serial offline verification (Node v24.22.2, pnpm 10.34.9)

Run serially from the repository root; each command exited by itself:

- `corepack pnpm lint` — exit **0**, **9 s**.
- `corepack pnpm typecheck` — exit **0**, **16 s**.
- `corepack pnpm test` — exit **0**, **10 s**; **93 files / 1478 tests passed**.
- `corepack pnpm check:storage-fixtures` — exit **0**, **5 s** (manifest matched 8 entries).
- `corepack pnpm corpus:check` — exit **0**, **8 s** (10 workspaces / 500 sessions matched).
- `corepack pnpm build` — exit **0**, **8 s** (496 emitted files; no test support or core sentinel).
- `corepack pnpm check:dist` — exit **0**, **1 s** (496 emitted files).
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **121 s**; **59 Chromium tests
  passed** (1.8 m).
- `corepack pnpm format:check` — exit **1**, **8 s**; flagged `providers/discovery.ts` plus the
  inherited untouched `apps/mobile/expo-env.d.ts`. `discovery.ts` was Prettier-formatted and its
  check re-ran clean; after formatting this entry the final `format:check` flags only the inherited
  `apps/mobile/expo-env.d.ts`.
- `corepack pnpm check:docs` — exit **0**, **4 s** (capability-matrix self-test passed; checked-in
  5807 bytes matched, sha256 `4b6f575dca5492c6fb19d4d0e7a0c2f995be1a726f92f139401c29f41b4e8fb9`).
- `corepack pnpm check:repo` — exit **0**, **0 s** (all repository checks passed).
- `corepack pnpm check:fixtures` — exit **0**, **3 s** (91 files / 272882 bytes; 9 reviewed
  findings matched).
- `corepack pnpm check:guards` — exit **0**, **17 s** (all guard probes passed).
- `corepack pnpm check:purity` — exit **0**, **2 s** (25 effective-config negatives passed).
- `corepack pnpm check:process-tree` — exit **0**, **5 s** (teardown confirmed).
- `corepack pnpm check:expo` — exit **0**, **16 s** (config identity and offline Android export,
  teardown confirmed).

The aggregate verification exit was **1** solely because of the inherited untouched
`apps/mobile/expo-env.d.ts` formatting failure. No pending, skipped, hung or failed check is counted
as a pass.

### Migration, privacy and recovery impact

No dependency, lockfile, `.npmrc`, lifecycle grant, telemetry, real credential, private data,
non-loopback network or generated capability-matrix edit was added. Existing workspaces, sessions,
catalogs and Pi JSONL remain readable: model `wireId`/`capabilityEvidence` are optional additions
under schema version 2 with no data rewrite or migration, and unknown/newer evidence or schema
versions refuse closed. Legacy models without evidence report `unknown` rather than guessed
capabilities. Listing is explicit, metadata-only and user-initiated with zero background listing
on launch/return; it uses an ephemeral key buffer that is zero-filled and never stored or returned,
and errors carry only fixed secret-free codes/statuses. Candidate models preserve conservative app
budgets while evidence distinguishes unknown provider limits; last-known-good candidates survive
partial/truncated results for the same destination, and stale results are discarded after endpoint
edits. Never using a remote wire ID as an internal ID/filename closes path/control-character risk.

### Remaining evidence, next eligible task and explicit non-claims

- **Not done by this row:** step 17 (one capability result driving both pickers, provider-native
  thinking choices, all three encoders and exact protocol-body assertions), steps 13/14 and 18–32
  remaining plan work, on-device native runtime e2e for the native List models UI (implemented and
  typechecked/Android-exported only), real-provider listing behavior, and per-vendor paid
  browser/native route approval. The next eligible plan step is **17**.
- **Human/owner evidence still pending:** inherited `apps/mobile/expo-env.d.ts` formatting
  ownership, per-vendor direct paid browser approval, H1–H6 security/device/live-provider/final
  checks, D-search provider choice and final C1–C10 disposition.
- **Explicit non-claims:** no C1–C10 acceptance, native device/runtime pass, live-provider listing
  pass, hosted result, step-17/18 completion, security review closure, owner decision beyond Entry
  20 or release authorization is claimed by this entry.

---

## Entry 28 — Unified capabilities, provider-native thinking and protocol encoding (plan step 17 / checklist 4.2b)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 8, attempt
`row-8-attempt-my6v26of-a`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`. Worktree changes only: this row did not stage, commit,
amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`, `agent/`, any
earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, and preserved the uncommitted
rows 1–7 worktree changes.

### Decision / ADR posture

Owner decisions B and C were recorded in Entry 20; ADR 0008 items 1–8 (provider policy,
capability evidence and wire-ID mapping), ADR 0007 (project identity and per-chat persisted
choices) and ADR 0002 (closed schema authority, forward migration and fail-closed newer versions)
are Accepted. This row implemented plan step 17 only: one capability result driving both pickers
and all three protocol encoders, provider-native thinking choices beyond the four canonical levels,
Provider default omission, explicit Off only where declared, visible invalid-selection reset on
model change, Pi `model_change`/`thinking_level_change` append and restart restoration, exact
request-body validation at the loopback fake provider, and pre-network oversized-request refusal.
No product `schemaVersion` bump was required: the closed thinking `level` field was widened from
the four-value enum to a bounded provider-native token while all existing documents and Pi JSONL
remain readable and newer versions still refuse closed. Step 18 and later plan work were not
started.

### Reproduction and proof

New and extended focused coverage:

- `packages/core/src/providers/capabilities.test.ts` — the single
  `resolveModelCapabilities` result: honest `declared`/`probed`/`user`/`unknown` evidence, unknown
  provider limits as `null` distinct from conservative app request budgets, no inference from model
  names, provider-native choices (`xhigh`, `max`), Provider default omission, explicit Off only
  when declared, Anthropic minimum budgets and output ceilings, and picker display/gating agreeing
  with the same result.
- `packages/core/src/providers/{rules,picker,readiness,transcript}.test.ts` — updated
  `resolveThinking` and picker expectations for Provider default, native choices, explicit Off and
  invalid selections, and the shared readiness target.
- `packages/core/src/session/payload.test.ts` — deterministic `model_change` and
  `thinking_level_change` entries, native level mapping, Provider default/Off tokens, session
  choice restoration and Pi codec round trips without changing titles/messages.
- `packages/storage/src/test-support/store-conformance.ts` — both SQLite and IndexedDB conformance
  suites persist and restore the change entries across warm and cold restarts.
- `packages/core/src/chat/stream.test.ts` — oversized context/output/body requests refuse with
  `RequestTooLarge` before any secret read or network I/O; exact slash wire ID and body fields.
- `packages/storage/src/transport/protocol-bodies.test.ts` — actual prepared requests against the
  loopback fake provider's `protocol-check` scenario for Completions (`max_tokens`,
  `reasoning_effort`, slash ID, Provider default omission), Responses (`reasoning.effort` plus
  optional `summary`, Off without summary) and Messages (`anthropic-version`, budget semantics,
  disabled Off, Provider default omission, custom base path).
- `tooling/fake-provider/server.mjs` — new bounded `protocol-check` scenario validating received
  bodies/headers and refusing invalid bodies; recorder still records exactly four fields
  (`headerNames,method,origin,path`) and self-test now reports 64 checks.
- `apps/web/e2e/thinking.spec.ts` — Chromium proof that the picker shows honest evidence labels
  and Provider default/Off/native options, the native `xhigh` request passes the fake provider's
  protocol validation, the choice survives reload/unlock/chat reopen, and switching to a model
  without `xhigh` shows the visible reset notice, hides unsupported controls and restores a valid
  Provider-default selection when switching back.
- Existing focused runs before the final block: core/storage/provider protocol tests passed
  (`38 files / 674 tests` at the earlier focused stage; final full test run `96 files / 1498
tests`), fake-provider self-test passed 64 checks, and the Chromium model-selection journey
  continued to pass alongside the new thinking journey.

### Changed paths (worktree, uncommitted; this row's edits)

- `packages/core/src/providers/capabilities.ts` (new), `providers/capabilities.test.ts` (new),
  `providers/thinking.ts` (new), `providers/picker.ts`, `providers/picker.test.ts`,
  `providers/rules.ts`, `providers/rules.test.ts`, `providers/index.ts`
- `packages/core/src/contracts/schema.ts`
- `packages/core/src/transport/errors.ts`, `transport/port.ts`, `transport/port.test.ts`,
  `transport/protocols/{openai-completions,openai-responses,anthropic-messages}.ts`
- `packages/core/src/chat/readiness.ts`, `chat/stream.ts`, `chat/stream.test.ts` (new),
  `chat/transcript.ts`, `chat/transcript.test.ts`
- `packages/core/src/session/payload.ts`, `session/index.ts`, `session/payload.test.ts`
- `packages/core/src/i18n/messages.ts`
- `packages/storage/src/transport/protocol-bodies.test.ts` (new),
  `storage/src/test-support/store-conformance.ts`
- `apps/web/src/components/{ModelPicker,ThinkingSettings}.tsx`,
  `apps/web/src/lib/{labels,providers}.ts`, `apps/web/src/screens/{ChatScreen,ProvidersScreen,WorkspaceScreen}.tsx`,
  `apps/web/e2e/{fixtures.ts,thinking.spec.ts (new)}`
- `apps/mobile/components/{ModelPicker,ThinkingSettings,ProviderForm,WorkspaceForm}.tsx`,
  `apps/mobile/lib/providers.ts`, `apps/mobile/app/session/[workspaceId]/[sessionId].tsx`
- `tooling/fake-provider/server.mjs`
- `docs/acceptance/family-chat.md` (this entry)

No dependency, manifest, lockfile, `.npmrc`, lifecycle grant, telemetry, real credential, private
data, non-loopback network, generated capability-matrix byte, contract fixture, storage fixture or
corpus manifest was changed by this row.

### Implementation summary

- **One capability result.** `resolveModelCapabilities(provider, model)` combines the step-16
  evidence at the exact `(protocol, canonical endpoint, wire model id, version)` tuple with
  conservative app budgets, gating inputs and constructing thinking choices from the model/protocol
  declaration. Both web/mobile `ModelPicker`/`ThinkingSettings` and all three protocol adapters
  consume this resolver, so unsupported features are hidden, unknown limits are never shown as
  reported limits, and an unencodable setting is never shown as active.
- **Provider-native thinking.** The closed `thinking.level` schema now accepts bounded native token
  ids beyond `minimal/low/medium/high`; no new persisted field or version bump was needed. Provider
  default is omission (`{enabled:false}`), explicit Off is offered only when the model declares an
  off/none/disabled native choice, Anthropic budgets below the 1024-token minimum are hidden and
  never sent, and Responses keeps optional `summary` (present for enabled effort, absent for Off).
  Encoders still emit the exact `modelWireId` including slash `vendor/model` ids.
- **Visible reset and persistence.** Changing to a model that cannot encode the previous thinking
  selection visibly reports the reset and persists Provider default instead of guessing a level.
  Real sessions append Pi `model_change`/`thinking_level_change` entries with optimistic revision
  and restore them on reload/restart; the workspace default is still patched through the narrow
  re-read operation, and incognito still writes nothing durable. An in-flight session load cannot
  overwrite a newer explicit selection.
- **Pre-network request validation.** `prepareChatStream` now enforces output ceilings, the
  conservative context budget and the explicit 1 MiB encoded-body cap with `RequestTooLarge` before
  reading a secret or any network I/O; the new error maps to clear reduction guidance in both
  shells.
- **Fake-provider protocol validation.** The loopback fake provider's `protocol-check` scenario
  reads bounded request bodies and rejects missing/wrong Completions token/effort fields, Responses
  reasoning effort summary types, or Messages version/budget semantics; the recorder remains
  four-field and secret-free.

### Full serial offline verification (Node v24.22.2, pnpm 10.34.9)

Run serially from the repository root; each command exited by itself:

- `corepack pnpm lint` — exit **0**, **10 s**.
- `corepack pnpm typecheck` — exit **0**, **21 s**.
- `corepack pnpm test` — exit **0**, **13 s**; **96 files / 1498 tests passed**.
- `corepack pnpm check:storage-fixtures` — exit **0**, **7 s** (manifest matched 8 entries).
- `corepack pnpm corpus:check` — exit **0**, **8 s** (10 workspaces / 500 sessions matched).
- `corepack pnpm build` — exit **0**, **11 s** (504 emitted files; no test support or core sentinel).
- `corepack pnpm check:dist` — exit **0**, **1 s** (504 emitted files).
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **128 s**; **60 Chromium tests
  passed** (1.9 m).
- `corepack pnpm format:check` — exit **1**, **8 s**; flagged only the inherited untouched
  `apps/mobile/expo-env.d.ts`. This entry was Prettier-formatted separately and its own
  `prettier --check` passed; no guard or formatting exemption was weakened.
- `corepack pnpm check:docs` — exit **0**, **3 s** (capability-matrix self-test passed; checked-in
  5807 bytes matched, sha256 `4b6f575dca5492c6fb19d4d0e7a0c2f995be1a726f92f139401c29f41b4e8fb9`).
- `corepack pnpm check:repo` — exit **0**, **0 s** (all repository checks passed).
- `corepack pnpm check:fixtures` — exit **0**, **4 s** (fixtures/scans matched; no new fixture).
- `corepack pnpm check:guards` — exit **0**, **14 s** (all guard probes passed).
- `corepack pnpm check:purity` — exit **0**, **5 s**.
- `corepack pnpm check:process-tree` — exit **0**, **4 s** (teardown confirmed).
- `corepack pnpm check:expo` — exit **0**, **22 s** (config identity and offline Android export,
  teardown confirmed).

The aggregate verification exit was **1** solely because of the inherited untouched
`apps/mobile/expo-env.d.ts` formatting failure. No pending, skipped, hung or failed check is counted
as a pass.

### Migration, privacy and recovery impact

No dependency, lockfile, `.npmrc`, lifecycle grant, telemetry, real credential, private data,
non-loopback network or generated output was added. Product schema version stays 2: existing
workspace/config/catalog documents and Pi JSONL remain readable, newer versions still refuse
closed, and the only schema change is bounded validation of native thinking level tokens. Session
model/thinking changes are appended only as Pi `model_change`/`thinking_level_change` entries inside
the existing encrypted session payload; no new plaintext metadata, filename or storage record is
created. Unknown capability evidence remains `null` limits rather than a fabricated provider value;
conservative app request budgets stay separate. Oversized requests refuse before secret resolution
or network I/O. Incognito chats keep selection in memory only and append no entries; a stale
session read cannot overwrite a newer explicit selection.

### Remaining evidence, next eligible task and explicit non-claims

- **Not done by this row:** step 18 and steps 19–32; native on-device runtime validation of the
  new native thinking/model pickers (implemented and typechecked/Android-exported only); live
  provider protocol-body behavior; per-vendor direct paid browser/native approval; inherited
  `apps/mobile/expo-env.d.ts` formatting ownership. The next eligible plan step is **18**.
- **Human/owner evidence still pending:** inherited formatting ownership, H1–H6 security/device/
  live-provider/final checks, D-search provider choice and final C1–C10 disposition.
- **Explicit non-claims:** no C1–C10 acceptance, native device/runtime pass, live-provider pass,
  hosted/publication result, step-18/19 completion, security-review closure, owner decision beyond
  Entry 20 or release authorization is claimed by this entry.

---

## Entry 29 — First family journey proven end to end with loopback fakes and injected native composition (plan step 18 / checklist 4.3)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 9, attempt
`row-9-attempt-my6wg8bq-b`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree contains the uncommitted rows 1–8
changes (steps 8–12 and 15–17) plus this row's changes, all worktree-only. This row did not stage,
commit, amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`, `agent/`,
any earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, and added no dependency,
manifest/lockfile change, `.npmrc`, lifecycle grant, telemetry, real credential, private data or
non-loopback network.

### Decision / ADR posture

Owner decision C was recorded in Entry 20 and ADR 0008 items 1–8 are Accepted (including ADR 0005
accepted as written). This row implemented plan step 18 only: proof of the integrated first family
journey on Web (Chromium) with loopback fakes and raw-request assertions, a minimal fake-provider
listing-unavailable scenario without expanding its recorder, release-build scans proving no
test-only/fake endpoint marker ships, and injected/mocked Expo transport composition tests for the
essential native journey. No paid browser/native route is claimed supported (paid preset routes stay
honestly `pending-owner`/`pending-native`); real Android/iOS device evidence remains pending
owner/device-run evidence and is explicitly not inferred from mocked transports.

### Reproduction and proof

A first focused Chromium run of the new journey spec exposed a real integration gap in project/model
isolation: after reopening the first conversation following a workspace-default model change, the
first session showed the second provider's model (`custom-openai home-model` instead of the
preset model it was created with). Both shells created the first Send's session payload with the
prompt snapshot and first authored turn but without recording the effective session model/thinking
choice. Fixed by pinning the captured target's model/thinking into the new session payload with
`appendModelChoiceChanges` before the first user turn in both
`apps/web/src/screens/ChatScreen.tsx` and
`apps/mobile/app/session/[workspaceId]/[sessionId].tsx`. The focused spec then passed.

Proof coverage added:

- `apps/web/e2e/first-family-journey.spec.ts` + `apps/web/e2e/family-journey-harness.ts`:
  - fresh context types a draft **before** opening Providers with zero provider requests;
  - the reviewed paid preset keeps its endpoint confirmation, canonical destination and honest
    pending paid route (`pending-owner`) while a test-only fake-origin harness intercepts the
    preset origin and serves it only from the local loopback fake provider; the real preset host is
    never contacted and is not hard-coded in the fixtures (base URL derived from the reviewed core
    preset record). Setup accepts a fake credential and manually entered model, returns with the
    draft unchanged and zero provider calls/no prompt sent by setup;
  - one Send streams and completes (`Héllo 😀 → done`), with exactly one POST to `/v1/responses`,
    no query string, bearer auth header present, exact model/stream/max-output/body assertions, no
    secret in URL or body, no unexpected origin, and only the loopback fake provider fulfilling it;
  - reopening restores one chat in Personal / My chats with its own preset model and history;
  - a named second project creates a custom `/team/v1` server with listing unavailable (new
    `listing-unavailable` scenario: GET `/models` 404 while chat still streams), keeps manual model
    entry available, sends over `/chat/completions`, and switching projects preserves each project/
    chat model, destination and history;
  - an attempted destination change in the existing conversation shows confirmation, preserves the
    draft/history, and cancels with zero requests;
  - an unavailable home server with the same model wire id/name as a second provider returns its
    HTTP error and sends zero requests to the second origin (second fake-provider recorder empty).
- `packages/storage/src/transport/native-journey.test.ts`: uses the same
  `createExpoTransportComposition` the mobile shell now calls from `apps/mobile/lib/transport.ts`,
  with an injected Expo-fetch-shaped loopback adapter and explicit approved loopback endpoint. It
  proves zero calls on fresh draft, reviewed paid preset endpoint semantics with loopback-only
  transport, one complete streamed response with exact path/headers/body, unavailable listing with
  manual model entry and custom-prefix Send, destination-change decision with zero requests, and
  home-outage no-fallback with bounded four-field secret-free recorder. This is mocked/injected
  transport composition proof, **not** live-provider or physical-device proof.
- `tooling/fake-provider/server.mjs`: added only the `listing-unavailable` scenario (GET listing
  404, chat streams the `ok` script) and two self-test checks; the recorder remains exactly the
  four fields `headerNames,method,origin,path`, never header values or bodies. Self-test now reports
  66 checks.
- `tooling/check-dist.mjs` and `tooling/check-expo.mjs`: release artifacts are scanned for
  test-only/fake markers and fixed test loopback ports (`fake-provider`, `createFakeProvider`,
  `FAKE_PROVIDER`, `tooling/fake-provider`, `127.0.0.1:8787`, `127.0.0.1:4173`,
  `scenario-protocol-check`, e2e fake secret strings). The built Web dist (`3` files) and Android
  Expo export bundle passed with no such marker; test-only tooling stays out of product bundles.
- `apps/web/e2e/providers.spec.ts`: removed the literal real preset host from assertions by deriving
  the reviewed preset base URL from core.

### Changed paths (worktree, uncommitted; this row's edits)

- `packages/storage/src/transport/expo-composition.ts` (new),
  `packages/storage/src/transport/native-journey.test.ts` (new),
  `packages/storage/src/expo.ts`
- `apps/mobile/lib/transport.ts`, `apps/mobile/app/session/[workspaceId]/[sessionId].tsx`
- `apps/web/src/screens/ChatScreen.tsx`,
  `apps/web/e2e/family-journey-harness.ts` (new),
  `apps/web/e2e/first-family-journey.spec.ts` (new), `apps/web/e2e/providers.spec.ts`
- `tooling/fake-provider/server.mjs`, `tooling/fake-provider/README.md`,
  `tooling/check-dist.mjs`, `tooling/check-expo.mjs`
- `docs/acceptance/family-chat.md` (this entry)

No fixture, generated capability-matrix byte, dependency, manifest, lockfile or `.npmrc` changed.

### Focused verification (Node v24.22.2, pnpm 10.34.9)

- `corepack pnpm --filter @pi-mobile/web test:e2e e2e/first-family-journey.spec.ts` — first run
  exit **1**, **1 failed / 1 passed**, 22.6 s: the project/model-isolation assertion received
  `custom-openai home-model` where the preset model was expected (reproduction above). After the
  both-shells fix: exit **0**, **2 passed**, 6.0 s.
- `corepack pnpm exec vitest run packages/storage/src/transport/native-journey.test.ts` — exit **0**,
  **2 passed**, 791 ms.
- `node tooling/fake-provider/server.mjs --self-test` — exit **0**, **66 checks**.
- `corepack pnpm exec tsc -p apps/mobile/tsconfig.json --noEmit` and
  `corepack pnpm exec tsc -p apps/web/tsconfig.json --noEmit` — exit **0**.
- `corepack pnpm build` and `corepack pnpm check:dist` — exit **0** (later re-run in the full block
  below: 508 emitted package files across 2 packages + 3 web dist files).
- Prettier `--write` on all changed source/test/fixture files — exit **0**.

### Full serial offline verification

Run serially from the repository root; each command exited on its own:

- `corepack pnpm lint` — exit **0**, **8 s**.
- `corepack pnpm typecheck` — exit **0**, **18 s**.
- `corepack pnpm test` — exit **0**, **11 s**; **97 files / 1500 tests passed** (7.58 s reported).
- `corepack pnpm check:storage-fixtures` — exit **0**, **5 s** (8 entries matched).
- `corepack pnpm corpus:check` — exit **0**, **8 s** (10 workspaces / 500 sessions matched).
- `corepack pnpm build` — exit **0**, **10 s** (no test support leak).
- `corepack pnpm check:dist` — exit **0**, **1 s** (508 emitted package files across 2 packages +
  3 web dist files; no test support, core sentinel reference, test-only tooling or fake endpoint
  marker).
- `corepack pnpm --filter @pi-mobile/web test:e2e` — exit **0**, **130 s** (2.0 m); **62 Chromium
  tests passed**.
- `corepack pnpm format:check` — exit **1**, **8 s**; sole flagged file is the inherited,
  untouched `apps/mobile/expo-env.d.ts`.
- `corepack pnpm check:docs` — exit **0**, **3 s** (capability matrix unchanged; 5807 bytes, sha256
  `4b6f575dca5492c6fb19d4d0e7a0c2f995be1a726f92f139401c29f41b4e8fb9`).
- `corepack pnpm check:repo` — exit **0**, **1 s** (all repository checks passed).
- `corepack pnpm check:fixtures` — exit **0**, **4 s** (91 files / 272882 bytes; 9 reviewed findings
  matched).
- `corepack pnpm check:guards` — exit **0**, **16 s** (all guard probes passed).
- `corepack pnpm check:purity` — exit **0**, **1 s** (all 25 effective-config negatives passed).
- `corepack pnpm check:process-tree` — exit **0**, **5 s** (teardown confirmed).
- `corepack pnpm check:expo` — exit **0**, **19 s** (config identity and offline Android export from
  the clean built core, teardown confirmed; bundle scan found no test-only/fake marker).

The aggregate verification exit was **1** solely because of the inherited untouched
`apps/mobile/expo-env.d.ts` formatting failure. No pending, skipped, hung or failed check is counted
as a pass.

### Migration, privacy and recovery impact

No dependency, lockfile, `.npmrc`, lifecycle grant, telemetry, real credential, private data,
non-loopback network, storage schema or migration was added. Newly created first-Send sessions now
carry the effective model/thinking selection as ordinary Pi `model_change`/
`thinking_level_change` entries inside the existing encrypted session payload (schema/Pi header
versions unchanged; older chat payloads without them remain readable and resolve as before). The
loopback fake provider gained one scenario only; its recorder still stores exactly
`headerNames,method,origin,path` with no values or bodies. Test-only preset interception, request
recording (header names/booleans only), injected loopback adapters and release-marker scans contain
no real secrets, keep keys out of URLs, and stay out of release bundles. Native cleartext posture is
unchanged for product runtime; composition tests pass an explicit approved loopback endpoint only
inside tests.

### Remaining owner/device/live evidence and next eligible task

- **Not done by this row:** real Android/iOS physical-device runs of the family journey (including
  SecureStore/keyboard/restart/network checks) are pending owner/device-run evidence; mocked
  transports are not live-provider proof. Live paid-provider checks, per-vendor direct browser route
  approval, home-server verification from a family device, H1–H6 security/device/release review and
  final C1–C10 disposition remain pending. Steps 19–32 remain subsequent plan work. The next
  eligible plan step is **19** (subject to the approved dependency install recorded in Entry 20).
- **Human/owner evidence still pending:** inherited `apps/mobile/expo-env.d.ts` formatting ownership,
  per-vendor paid browser/native approval, H1–H6 checks, D-search provider choice, native
  device/live-provider/hosted results and final C1–C10 disposition.
- **Explicit non-claims:** no C1–C10 acceptance, native device/runtime pass, live-provider pass,
  hosted/publication result, paid browser route support, steps 19–32 completion, security-review
  closure, owner decision beyond Entry 20 or release authorization is claimed by this entry.

---

## Entry 30 — Production PWA shell and security headers (plan step 26 / checklist 8.1 part 1)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 10, attempt
`row-10-attempt-my6x4xqw-c`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree contains the uncommitted rows 1–9 changes
plus this row's changes, all worktree-only. This row did not stage, commit, amend, reset, stash,
revert or push anything, did not edit `DIRECTOR.md`, `.pi/`, `agent/`, any earlier acceptance entry
or the inherited `apps/mobile/expo-env.d.ts`, and added no dependency, manifest/lockfile change,
`.npmrc`, lifecycle grant, telemetry, real credential, private data or non-loopback network.
Publication/deployment remains owner-only and was not performed.

### Decision / ADR posture

Owner decision E was recorded in Entry 20: **Cloudflare Pages** is the isolated app origin target
with deployment base **`/`**, and the isolated-origin/credential policy in ADR 0011 is approved as
recommended. ADR 0006 (web key custody) is Accepted. The pre-publication owner verification
checklist (exact Pages project name/origin, repository ownership/visibility/publication rights,
same-origin content, current terms/limits) and per-vendor paid browser-route approval remain pending
before plan step 29 and owner gates 31–32. This row implemented step 26 for the approved `/` base; it
selected no host, did not deploy, and did not claim delivered-host headers.

### What changed (worktree, uncommitted)

- **Explicit root base and static-entry-safe route policy.**
  - `apps/web/vite.config.ts` sets `base: '/'` explicitly for the isolated Cloudflare Pages origin
    and adds a local Vite build plugin that emits `dist/sw.js` from the reviewed template with a
    content-derived version and the sorted precache allowlist derived from the exact files emitted
    into `dist` (excluding `sw.js` and host-only `_headers`).
  - `apps/web/src/lib/route.ts` + `apps/web/src/main.tsx` normalize any entry pathname, query or
    fragment to `/` before render. The shell keeps navigation in memory and writes no workspace/chat
    IDs, provider names, keys or content to the URL; only opaque random UUIDs exist internally in
    encrypted storage. This removes pasted URL query/hash material and prevents a `/demo`-style
    sub-path from becoming a second credential-capable static entry.
- **Local manifest, original icons, rights/notices.**
  - `apps/web/public/manifest.webmanifest` declares `id`, `start_url` and `scope` as `/`, display
    `standalone`, accessible name `Pi-Mobile` and the two local SVG icons.
  - `apps/web/public/icons/icon.svg` and `icons/maskable.svg` are original geometric artwork authored
    for this repository (no third-party icon, font, script, trace or generator).
  - `docs/pwa-assets.md` records source, rights/license posture, notices and accessible-name check;
    the repository license decision remains H3 and no third-party notice is needed because no
    third-party asset was reused. System font stacks remain local; no remote fetch is introduced.
- **Versioned allowlist-only service worker and safe update UX.**
  - `apps/web/pwa/sw-template.js` is the hand-written worker (dependency review §9 already chose
    plain files over Workbox/PWA plugins). The build-generated `dist/sw.js` caches only exact
    same-origin GET paths in its content-hash-keyed `pi-mobile-static-<16 hex>` allowlist and serves
    the cached shell for `/` or `/index.html` navigations. All API, authorization, upload, export,
    transcript, provider/cross-origin traffic and non-GET requests pass through untouched and are
    never cached. The worker has no direct `fetch` call, no background/periodic sync, push,
    notification, telemetry or provider check, and never reads/changes/clears IndexedDB or product
    data. Activate removes only old `pi-mobile-static-*` caches.
  - `apps/web/src/lib/pwa.ts` registers the worker at root scope with `updateViaCache: 'none'` after
    render and tracks a waiting update without auto-reloading stale tabs.
  - `apps/web/src/lib/streams.ts` + `apps/web/src/screens/ChatScreen.tsx` mark active streams (until
    the transcript leaves streaming after awaited finalization);
    `apps/web/src/components/PwaUpdatePrompt.tsx` + `apps/web/src/App.tsx` offer the reload prompt only
    when an update is waiting and zero streams are active. Accepting posts `SKIP_WAITING` and
    reloads once; another open tab is not forced to reload. New `pwa.updateReady` /
    `pwa.updateReload` catalog keys were added in `packages/core/src/i18n/messages.ts`.
- **Reviewed headers and meta policy with explicit meta limits.**
  - `apps/web/public/_headers` (copied to `dist/_headers` for Cloudflare Pages) sets the production
    root CSP (`default-src`/`script-src`/`style-src`/`img-src`/`font-src` self, `connect-src 'self'
https:`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`,
    `worker-src 'self'`, `manifest-src 'self'`, `media-src 'none'`, `upgrade-insecure-requests`),
    `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
    COOP/CORP, `Permissions-Policy`, HSTS and cache rules (`no-cache` for `/index.html`, manifest and
    `/sw.js`; immutable hashed `/assets/*`).
  - `apps/web/index.html` adds a meta CSP, `referrer=no-referrer`, manifest/icon links, theme colors
    and description. Meta CSP cannot enforce `frame-ancestors`, `X-Frame-Options` or HSTS, and the
    loopback `connect-src` entries exist only for local preview tests; production `_headers` keeps
    HTTPS-only connections and the stricter framing/upgrade controls. `vite preview` does not apply
    `_headers`; delivered-host header verification remains pending (see below).
  - `docs/pwa-shell.md` records the base/route, worker/cache, header/meta-limit and connection-policy
    rationale.
- **Guards and focused tests.**
  - `tooling/check-dist.mjs` now also verifies required PWA files, manifest name/start_url/scope/
    icons, meta CSP/referrer/no remote assets, `_headers` directives and `/sw.js` no-cache, the
    worker's generated allowlist and content-hash version against the emitted files, absence of
    source maps/unexpected files and absence of forbidden worker APIs (direct network, background
    sync/push/notification, cache write, telemetry). The existing forbidden test/fake marker scan is
    retained unchanged; no guard was weakened.
  - `apps/web/e2e/pwa.spec.ts` adds 5 Chromium proofs against the existing strict-port preview/fake
    provider and the built artifact only: root serving/manifest/icons/headers/no secret or demo
    artifacts; URL normalization; root-scope worker and exact precache allowlist with non-cached
    API/auth/upload/export/transcript navigations, GET probes and POST form; offline boot preserving
    product data; and a waiting update hidden during an active stream, offered after Stop/reload,
    preserving workspaces and sessions, with no provider traffic in caches.
  - `apps/web/e2e/appearance.spec.ts` and `shell.spec.ts` replaced their Playwright
    `page.addStyleTag('html { zoom: 2 }')` harness step with the equivalent CSSOM
    `document.documentElement.style.setProperty('zoom', '2')`, because the production meta CSP
    correctly blocks inline `<style>` tags. All existing zoom/clipping assertions remain unchanged.
  - `eslint.config.mjs` adds a scoped service-worker-template globals block; product guarded
    network rules remain unchanged (the worker makes no direct network call).
- **Changed paths (this row):** `apps/web/vite.config.ts`, `apps/web/index.html`,
  `apps/web/public/manifest.webmanifest`, `apps/web/public/_headers`,
  `apps/web/public/icons/icon.svg`, `apps/web/public/icons/maskable.svg`,
  `apps/web/pwa/sw-template.js`, `apps/web/src/lib/route.ts`, `apps/web/src/lib/pwa.ts`,
  `apps/web/src/lib/streams.ts`, `apps/web/src/components/PwaUpdatePrompt.tsx`,
  `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/screens/ChatScreen.tsx`,
  `apps/web/src/styles.css`, `packages/core/src/i18n/messages.ts`, `eslint.config.mjs`,
  `tooling/check-dist.mjs`, `apps/web/e2e/pwa.spec.ts`, `apps/web/e2e/appearance.spec.ts`,
  `apps/web/e2e/shell.spec.ts`, `docs/pwa-assets.md`, `docs/pwa-shell.md`, and this entry.

### Verification and reproduction

Focused verification (Node v24.22.2, pnpm 10.34.9):

- `corepack pnpm --filter @pi-mobile/web test:e2e e2e/pwa.spec.ts` — exit **0**, **5 passed**,
  6.8 s.
- First complete serial run exposed 3 expected CSP-blocked `page.addStyleTag` calls in the two
  existing zoom tests (appearance light/dark and shell 200%) and one nullable match type error in
  `pwa.spec.ts`; fixed by CSSOM zoom in the harness (assertions unchanged) and a narrowed guard. No
  CSP or guard was weakened.
- After that fix: `corepack pnpm --filter @pi-mobile/web test:e2e e2e/pwa.spec.ts
e2e/appearance.spec.ts e2e/shell.spec.ts` — exit **0**, **23 passed**, 33.2 s.
- A disposable Chromium CDP check of the built root artifact reported
  `Page.getInstallabilityErrors` empty for the local SVG manifest/icons (local proof only; not an
  installed-device or hosted result).
- `node tooling/check-artifact.mjs --dist apps/web/dist` — exit **0**, `rawFindingCount=5`,
  `benignCount=5`, `unresolved=[]`, `errors=[]`, `clean=true` (same retained benign code-context
  findings as Entry 15; no unresolved secret/private/export finding).

Full serial offline verification from the repository root (each command exited on its own):

| #   | Command                                          | Exit  | Wall  | Result                                                                                      |
| --- | ------------------------------------------------ | ----- | ----- | ------------------------------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0     | 14 s  | eslint clean                                                                                |
| 2   | `corepack pnpm typecheck`                        | 0     | 19 s  | all projects clean                                                                          |
| 3   | `corepack pnpm test`                             | 0     | 11 s  | **97 files / 1500 tests passed**                                                            |
| 4   | `corepack pnpm check:storage-fixtures`           | 0     | 6 s   | 8 entries matched                                                                           |
| 5   | `corepack pnpm corpus:check`                     | 0     | 7 s   | 10 workspaces / 500 sessions matched                                                        |
| 6   | `corepack pnpm build`                            | 0     | 11 s  | web build + generated `sw.js`; 508 package files + 8 web dist files; PWA allowlist verified |
| 7   | `corepack pnpm check:dist`                       | 0     | 1 s   | PWA manifest/icons/headers/service-worker allowlist verified; no test/fake marker           |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0     | 134 s | **67 Chromium tests passed** (2.0 m)                                                        |
| 9   | `corepack pnpm format:check`                     | **1** | 8 s   | sole flagged file: inherited untouched `apps/mobile/expo-env.d.ts`                          |
| 10  | `corepack pnpm check:docs`                       | 0     | 3 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…e8fb9`                            |
| 11  | `corepack pnpm check:repo`                       | 0     | 1 s   | all repository checks passed                                                                |
| 12  | `corepack pnpm check:fixtures`                   | 0     | 4 s   | 91 files / 272882 bytes; 9 reviewed findings matched                                        |
| 13  | `corepack pnpm check:guards`                     | 0     | 17 s  | all guard probes passed                                                                     |
| 14  | `corepack pnpm check:purity`                     | 0     | 1 s   | all 25 effective-config negatives passed                                                    |
| 15  | `corepack pnpm check:process-tree`               | 0     | 4 s   | teardown confirmed                                                                          |
| 16  | `corepack pnpm check:expo`                       | 0     | 16 s  | config identity + offline Android export passed; teardown confirmed                         |

Post-block `corepack pnpm build` exited **0 in 11 s** (leaving the 8-file web dist in place: `index.html`,
`manifest.webmanifest`, `sw.js` with cache version `0437ae5de5948bef`, `_headers`,
`icons/icon.svg`, `icons/maskable.svg`, and the two hashed assets), followed by the clean artifact
scan above. The aggregate verification exit was **1** solely from the inherited untouched
`apps/mobile/expo-env.d.ts` formatting failure; no pending, skipped, hung or inherited failure was
counted as a pass.

### Migration, privacy and recovery impact

No storage schema, data migration, dependency, lockfile, `.npmrc`, lifecycle grant, telemetry or
non-loopback network was added. New browser profiles register the worker after the shell renders; it
precaches only versioned static shell files under `/`. Updates wait, activate only on explicit user
action after streams settle, delete only old static caches and never clear IndexedDB/product data;
stale tabs are not auto-reloaded. Offline boot serves the precached shell and existing encrypted
local data. Entry URLs are normalized to `/` so query/hash keys/content are dropped before render,
and no demo/static credential path exists. Focused scans found no test/fake/secret marker or
source-map/export file in the 8-file web artifact; local preview retains loopback-only meta CSP for
the designated fake provider, while production `_headers` is HTTPS-only and is not applied by
`vite preview`.

### Remaining owner/human evidence and next eligible task

- **Not done by this row:** the owner pre-publication verification checklist for decision E (exact
  Cloudflare Pages project name/origin, repository ownership/visibility/publication rights,
  same-origin sibling content and current terms/limits) remains pending before plan step 29 and
  gates 31–32. Delivered response headers (including `frame-ancestors`/`X-Frame-Options`/HSTS, which
  meta CSP cannot enforce), real HTTPS serving, installed-PWA/device behavior and live-provider
  checks remain pending owner/host/device evidence. Publication was not performed.
- **Human/owner evidence still pending:** H1–H3 hygiene/fresh security review/license/third-party
  notices/mark-rights review (including the proposed repository license decision and hosted-CI
  posture), H4–H6 device/home-server/idle/live checks, inherited `apps/mobile/expo-env.d.ts`
  formatting ownership, D-search provider choice and final C1–C10 disposition.
- **Next eligible plan step:** **19** (subject to the approved dependency install recorded in Entry
  20); step 29 remains gated on the owner E verification checklist and is owner-reviewed/authored
  only, never deployed by the agent.
- **Explicit non-claims:** no C1–C10 acceptance, hosted/deployed-header/HTTPS or publication result,
  physical-device/installed-PWA result, live-provider result, step 29/31–32 release authorization,
  H3 license/notices/mark-rights resolution, step 19–22 completion or security-review closure is
  claimed by this entry.

---

## Entry 31 — Single reviewed dependency install: fflate 0.8.4, expo-document-picker 14.0.8, expo-file-system 19.0.24 (plan step 3 completion)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 11, attempt
`row-11-attempt-my6y5wkk-d`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree contains the uncommitted rows 1–10 changes
plus this row's approved manifest/lockfile/docs changes, all worktree-only. This row did not stage,
commit, amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`, `agent/`,
any earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, and added no lifecycle
grant, project `.npmrc`, telemetry, real credential, private data or unrelated network contact.
Network use was limited to registry metadata resolution and the single reviewed install for the two
approved packages; no deferred package was installed or resolved.

### Owner authority and scope

Owner disposition was recorded in Entry 20 and `docs/dependency-review.md`: `fflate` approved with its
exact pin resolved at this single reviewed install; `expo-document-picker` approved with its SDK 54
exact pin resolved at the same install; `expo-file-system` approved as a direct declaration at exactly
`19.0.24`; `expo-image-picker`, `expo-local-authentication`, Markdown libraries and PWA/Workbox
tooling remained deferred/rejected. This row executed only that approved scope.

### What changed (worktree, uncommitted)

- **`fflate` 0.8.4 in `packages/storage`.** Exact pin `0.8.4` (MIT; registry integrity
  `sha512-31zLjOeUJqsPvFbeH42HtJbWsD1yuoqmx8qkBr34rC7FbWbN8R8wdFydoXLcT2zM+LjOdXZxUQ6e7lcub5vuoQ==`).
  Declares zero runtime dependencies, zero peer dependencies and no
  preinstall/install/postinstall lifecycle script (only metadata build/test `prepack` scripts that do
  not run for registry installs). Pure JS/TS, no native code or install-time action.
- **`expo-document-picker` 14.0.8 in `apps/mobile`.** Exact pin `14.0.8` (MIT; registry integrity
  `sha512-3tyQKpPqWWFlI8p9RiMX1+T1Zge5mEKeBuXWp1h8PEItFMUDSiOJbQ112sfdC6Hxt8wSxreV9bCRl/NgBdt+fA==`),
  resolved against the installed `expo@54.0.38` `bundledNativeModules.json` SDK 54 range `~14.0.8`.
  Zero runtime dependencies; peer `expo: "*"` already satisfied by `expo@54.0.38`; no
  preinstall/install/postinstall lifecycle script. Its metadata `prepare: "expo-module prepare"` is
  the same pattern as existing SDK 54 modules and was not executed for the registry tarball;
  `onlyBuiltDependencies` stayed `[]`. Native impact: the first-party Expo document-picker module is
  now part of the Expo config and offline Android export; it grants no standing storage/media
  permission (one-shot SAF/document-browser selection) and needed no extra config or permission.
- **`expo-file-system` 19.0.24 declared directly in `apps/mobile`.** Declaration-only change at the
  existing SDK 54 pinned transitive version (MIT; integrity
  `sha512-hZs0Ng+coNjx7YJ8MPwfJpoU1SRul6OZ9LZycFzozUeoR+denbyr944YrMP9NVn+Zf1tdC7p0K0zgah3ZySOYg==`).
  No new locked version, package entry or transitive package was added; its package/snapshot entry is
  unchanged. No bundle weight, native code or permission changed beyond the existing module.
- **Lockfile delta (`pnpm-lock.yaml`, +23/-0).** Importer `apps/mobile` adds `expo-document-picker`
  `14.0.8` → `14.0.8(expo@54.0.38)` and `expo-file-system` `19.0.24` → the existing peer-resolved
  version; importer `packages/storage` adds `fflate` `0.8.4` → `0.8.4`; packages/snapshots add only
  `expo-document-picker@14.0.8` and `fflate@0.8.4` (zero transitive additions). No other lockfile
  entry, integrity, peer or optional dependency changed. No deferred/unexpected package appears.
- **Policy config unchanged.** `pnpm-workspace.yaml` still has `nodeLinker: hoisted`,
  `engineStrict: true`, `saveExact: true`, `onlyBuiltDependencies: []`; no project `.npmrc` was
  created or modified; no other manifest changed.
- **`docs/dependency-review.md`** updated with resolved exact pins, integrity hashes, licenses,
  scripts, transitive/lockfile delta, install record and owner disposition.

### Single reviewed install

One install command from the repository root after declaring the approved exact pins in the two
manifests:

`corepack pnpm install --no-frozen-lockfile --reporter=append-only` (Node v24.22.2, pnpm 10.34.9) —
exit **0**, 7.8 s. Neither approved package executed an install script. pnpm printed its existing
ignored-build notice for the pre-existing vite/vitest transitive `esbuild@0.28.2` (`node install.js`);
because `onlyBuiltDependencies` is empty it was ignored and no approval grant was added. No approved
package or new transitive demanded a lifecycle script. No project `.npmrc` was created.

### Verification and reproduction

Full serial offline verification from the repository root after install (Node v24.22.2, pnpm
10.34.9; each command exited on its own):

| #   | Command                                          | Exit  | Wall  | Result                                                                                      |
| --- | ------------------------------------------------ | ----- | ----- | ------------------------------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0     | 14 s  | eslint clean                                                                                |
| 2   | `corepack pnpm typecheck`                        | 0     | 26 s  | all projects clean                                                                          |
| 3   | `corepack pnpm test`                             | 0     | 17 s  | **97 files / 1500 tests passed**                                                            |
| 4   | `corepack pnpm check:storage-fixtures`           | 0     | 9 s   | 8 entries matched                                                                           |
| 5   | `corepack pnpm corpus:check`                     | 0     | 12 s  | 10 workspaces / 500 sessions matched                                                        |
| 6   | `corepack pnpm build`                            | 0     | 15 s  | web build + generated `sw.js`; 508 package files + 8 web dist files; PWA allowlist verified |
| 7   | `corepack pnpm check:dist`                       | 0     | 1 s   | emitted files/PWA allowlist verified; no test/fake marker                                   |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0     | 160 s | **67 Chromium tests passed** (2.4 m)                                                        |
| 9   | `corepack pnpm format:check`                     | **1** | 14 s  | sole flagged file: inherited untouched `apps/mobile/expo-env.d.ts`                          |
| 10  | `corepack pnpm check:docs`                       | 0     | 6 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…e8fb9`                            |
| 11  | `corepack pnpm check:repo`                       | 0     | 1 s   | all repository checks passed                                                                |
| 12  | `corepack pnpm check:fixtures`                   | 0     | 5 s   | 91 files / 272882 bytes; 9 reviewed findings matched                                        |
| 13  | `corepack pnpm check:guards`                     | 0     | 22 s  | all guard probes passed                                                                     |
| 14  | `corepack pnpm check:purity`                     | 0     | 3 s   | all 25 effective-config negatives passed                                                    |
| 15  | `corepack pnpm check:process-tree`               | 0     | 5 s   | teardown confirmed                                                                          |
| 16  | `corepack pnpm check:expo`                       | 0     | 21 s  | config identity + offline Android export passed; teardown confirmed                         |

The aggregate verification exit was **1** solely from the inherited untouched
`apps/mobile/expo-env.d.ts` formatting failure; no pending, skipped, hung or inherited failure was
counted as a pass. Registry metadata queries were used only to resolve the approved exact pins, and
all checks ran offline. `docs/dependency-review.md` and this entry were formatted with Prettier;
post-entry `prettier --check` on both changed docs, `check:docs`, `check:repo` and `git diff --check`
were re-run and passed, while `format:check` again flagged only the inherited untouched
`apps/mobile/expo-env.d.ts`.

### Migration, privacy and recovery impact

No storage schema, data migration, crypto, transport, telemetry or runtime network behavior changed.
The manifest/lockfile change adds one pure-JS archive library and one first-party Expo module; the
Expo native config/Android export now includes `expo-document-picker`, which only opens the
system document browser/SAF on explicit user action and grants no standing permission. The
`expo-file-system` declaration adds no code or weight beyond the already present transitive. No
artifact, fixture or credential was added.

### Remaining owner/human evidence and next eligible task

- **Completed:** plan step 3 owner disposition + single reviewed install (this entry). The lockfile is
  frozen again for every other row and step.
- **Next eligible task:** **step 19** attachment lifecycle/native picker is now unblocked under
  Entry 20 D-files (PDF+JPEG first, ADR 0009 limits); step 21 workspace archive work can use the
  installed `fflate` seam. Deferred packages remain uninstalled; native `support-bundle.zip`
  file-sharing dependency/path remains unapproved.
- **Human/owner evidence still pending:** H1–H6, inherited `apps/mobile/expo-env.d.ts` formatting
  ownership, D-search provider choice, owner E pre-publication verification and final C1–C10
  disposition.
- **Explicit non-claims:** no C1–C10 acceptance, device/live-provider/hosted result, publication,
  step 19–22 completion or release authorization is claimed by this entry.

---

## Entry 32 — Encrypted attachment lifecycle, descriptors, storage and picker/tray (plan step 19 / checklist 5.1)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 12/14, attempt
`row-12-attempt-my6ykpe3-e`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree contains the uncommitted rows 1–11
changes plus this row's attachment changes, all worktree-only. This row did not stage, commit,
amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`, `agent/`, any
earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, added no dependency,
manifest/lockfile entry, `.npmrc`, lifecycle grant, telemetry, real credential, private data or
non-loopback network contact.

### Authority and scope

Entry 20 recorded the owner's D-files disposition: ADR 0009 approved with **PDF + JPEG first**,
**≤ 5 files per message, ≤ 10 MiB per file, ≤ 25 MiB total per message** plus
encoded-request/context/device-space limits, encrypted blobs outside JSONL bound to
`(workspace, session, attachment)` identity, explicit-send lifecycle, metadata removal only where
guaranteed and incognito zero artifacts. Entry 31 installed the approved `expo-document-picker`
14.0.8 and `expo-file-system` 19.0.24 pins for the native picker. This row implemented step 19 only:
no typed-part protocol encoding/transmission from step 20, no provider-side upload API, no public
URL, no silent conversion or preprocessing, and no PNG/media/audio/video support.

### What changed (worktree, uncommitted)

- **Core descriptors, validation and lifecycle (`packages/core/src/attachments/`).** Added closed
  version-1 manifest/metadata contracts, SHA-256 content hashing, immutable validated descriptors
  and lifecycle states `selected → validating → ready/rejected → sent → retained/removed` with
  explicit draft/sent/historical scopes and an `explicitSendSequence(ready) = [sent, retained]`
  helper. Validation parses PDF header/`%%EOF` and bounded JPEG SOF dimensions before accepting,
  rejects misleading signatures/MIME/extension mismatches, unsupported formats (`clip.mp4`,
  `voice.m4a`, PNG), empty/oversized files, invalid/oversized dimensions, failed/missing reads,
  duplicate-name collisions (safe disambiguation), count/aggregate/encoded-request/context/model
  modality/free-space limits, and sanitizes untrusted names. Metadata-removal disposition is
  honest: web and native report **not removed**; an option is offered only with an explicit
  platform guarantee. Added a pure tray reducer (epoch-discarded stale validation results,
  inclusion, removal, incognito flag), missing-file availability resolution (`present` /
  `missing` / `removed`), version-1 manifest closed parsing (newer version refused), and a shared
  picker orchestration that handles cancel/abort, count/size pre-checks, and read failures/stale
  permissions as `read-failed`/`missing-file` with no partial acceptance. Added `attachments.*`
  catalog strings to both locales.
- **Storage (`packages/storage`).** Schema revision **4** adds encrypted `attachment_manifests`,
  `attachment_records` and `attachment_blobs` tables/stores keyed by opaque workspace/session/
  attachment ids (plus the fixed `original`/`thumbnail` variant). AAD kinds
  `attachment-manifest` / `attachment-record` / `attachment-blob` bind workspace, session,
  attachment and revision; raw rows contain no filename, MIME type, dimension, state, bytes or
  plaintext metadata. Implemented `AttachmentRepository` on both SQLite and IndexedDB:
  optimistic `putAttachment`, metadata/blob/thumbnail reads, manifest reads, lifecycle
  transitions, atomic `commitSentAttachments` (`ready → sent → retained`), draft cancellation,
  session/project/workspace delete cascades, orphan cleanup and missing-blob `NotFound` behavior.
  Composition reset/inspection paths include the new stores/tables. Existing workspace/session/
  memory/provider rows are not rewritten by the 3 → 4 migration. Regenerated storage fixtures now
  include empty revision-4 artifacts and `tooling/corpus/manifest.json` was regenerated for the
  schema-4 logical corpus; existing v1/v2/v3 logical fixture entries remain verified.
- **Web shell (`apps/web`).** Added `lib/attachments.ts`, a removable-chip `AttachmentTray` with
  chooser, paste and drop, passive JPEG object-URL preview (PDFs get a passive type badge, never an
  active embed), safe filename/size/type/state/inclusion/destination/metadata-honesty/Remove
  presentation, and honest zero-upload/incognito notices. `ChatScreen` owns the pure tray state,
  persists validated draft rows for an existing session, revalidates included files/model/size/
  context at Send, transitions them through explicit-send to retained, cancels remaining drafts,
  blocks sends while validation is pending, and keeps incognito memory-only with zero repository
  calls. Destination confirmation now reports included files. Added `e2e/attachments.spec.ts`
  proving zero provider requests on select/preview/remove/rejection, passive preview, duplicate
  names, explicit Send retaining encrypted rows outside JSONL, and incognito adding no rows.
- **Native shell (`apps/mobile`).** Added `lib/attachments.ts` using the approved
  `expo-document-picker` (one-shot PDF/JPEG document selection, cache copy, no standing permission)
  and `expo-file-system` (`File.bytes()` bounded read, `Paths.availableDiskSpace` when reported),
  plus a removable-chip `AttachmentTray` with passive type-badge preview and the same core tray/
  validation state machine. Wired the session screen picker/tray, draft persistence/removal,
  explicit-send commit, destination-confirmation file count, cleanup and incognito memory-only
  path. Media picker, audio/video and active native preview remain out of scope; physical-device
  picker/tray evidence is still pending.

### Reproduction and focused proof

Focused attachment tests were run before the full block (Node v24.22.2, pnpm 10.34.9): core
attachment suite passed (20 tests, including native injected picker flow, misleading types,
budgets, metadata honesty, lifecycle, manifest missing-file behavior and tray); storage schema,
fixture scan, SQLite rollback and both SQLite/IndexedDB conformance suites passed (167 targeted
tests across 7 files), including raw-ciphertext inspection after warm/cold restart, delete/cascade,
orphan cleanup, failed/conflicting writes, identity-bound copied-ciphertext refusal and incognito
zero rows. `node tooling/storage-fixtures/generate.mjs --check` matched 10 entries. The new
Chromium spec `e2e/attachments.spec.ts` passed 3/3 tests, including zero non-app requests before
Send and post-Send encrypted row counts `manifests=1, records=1, blobs=1` with no plaintext leak.

### Full serial verification (final worktree)

Each command ran from the repository root and exited on its own, serially:

| #   | Command                                          | Exit  | Wall  | Result                                                                      |
| --- | ------------------------------------------------ | ----- | ----- | --------------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0     | 9 s   | eslint clean                                                                |
| 2   | `corepack pnpm typecheck`                        | 0     | 18 s  | all projects clean                                                          |
| 3   | `corepack pnpm test`                             | 0     | 12 s  | **98 files / 1542 tests passed**                                            |
| 4   | `corepack pnpm check:storage-fixtures`           | 0     | 6 s   | 10 entries matched                                                          |
| 5   | `corepack pnpm corpus:check`                     | 0     | 8 s   | 10 workspaces / 500 sessions matched                                        |
| 6   | `corepack pnpm build`                            | 0     | 11 s  | web build + generated `sw.js`; 544 package files + 8 web dist; PWA verified |
| 7   | `corepack pnpm check:dist`                       | 0     | 1 s   | emitted files/PWA allowlist verified; no test/fake marker                   |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0     | 146 s | **70 Chromium tests passed** (2.3 m)                                        |
| 9   | `corepack pnpm format:check`                     | **1** | 16 s  | sole flagged file: inherited untouched `apps/mobile/expo-env.d.ts`          |
| 10  | `corepack pnpm check:docs`                       | 0     | 5 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…e8fb9`            |
| 11  | `corepack pnpm check:repo`                       | 0     | 1 s   | all repository checks passed                                                |
| 12  | `corepack pnpm check:fixtures`                   | 0     | 4 s   | 93 files / 440011 bytes; 9 reviewed findings matched                        |
| 13  | `corepack pnpm check:guards`                     | 0     | 17 s  | all guard probes passed                                                     |
| 14  | `corepack pnpm check:purity`                     | 0     | 2 s   | all 25 effective-config negatives passed                                    |
| 15  | `corepack pnpm check:process-tree`               | 0     | 5 s   | teardown confirmed                                                          |
| 16  | `corepack pnpm check:expo`                       | 0     | 16 s  | config identity + offline Android export passed; teardown confirmed         |

The aggregate verification exit was **1** solely from the inherited untouched
`apps/mobile/expo-env.d.ts` formatting failure; no pending, skipped, hung or inherited failure was
counted as a pass. This entry and the generated fixtures were formatted with Prettier; post-entry
`prettier --write`/`--check` on `docs/acceptance/family-chat.md`, `git diff --check`,
`check:docs` and `check:repo` exited **0**.

### Changed paths (row 12)

- `packages/core/src/attachments/{types,hash,lifecycle,validate,manifest,tray,picker,index,attachments.test}.ts`,
  `packages/core/src/index.ts`, `packages/core/src/i18n/messages.ts`.
- `packages/storage/src/{ports,errors,schema,schema.test}.ts`,
  `packages/storage/src/store/attachment-records.ts`,
  `packages/storage/src/store/{sqlite-store,indexeddb-store,sqlite-store.test,indexeddb-store.test}.ts`,
  `packages/storage/src/test-support/store-conformance.ts`,
  `tooling/storage-fixtures/generate.mjs`,
  `fixtures/storage/{manifest.json,PROVENANCE.md,v4-store.sqlite.b64,v4-store.idb.json}`,
  `tooling/corpus/manifest.json`.
- `apps/web/src/{lib/attachments,components/AttachmentTray,screens/ChatScreen,screens/chat/Composer,App,styles}.{ts,tsx,css}`,
  `apps/web/e2e/{attachments.spec.ts,fixtures.ts}`, `apps/web/src/lib/storage.ts`.
- `apps/mobile/lib/attachments.ts`, `apps/mobile/components/AttachmentTray.tsx`,
  `apps/mobile/app/session/[workspaceId]/[sessionId].tsx`, `apps/mobile/lib/storage.ts`.
- `docs/acceptance/family-chat.md` (this appended entry only).

### Migration, privacy and recovery impact

- **Migration:** existing revision-3 databases migrate forward to revision 4 in one transaction
  adding the attachment tables/stores and indexes; existing workspace, session, memory, provider
  catalog and provider-secret rows are unchanged. Newer revisions are still refused closed. No
  Pi JSONL schema or existing session payload was rewritten, and no attachment bytes or paths are
  ever stored in JSONL. Storage fixture revision 4 is empty by design; older fixture logical
  hashes remain verified.
- **Privacy:** attachment bytes, thumbnails and metadata are encrypted under the ADR 0004 AAD
  discipline bound to workspace/session/attachment(/variant) and revision; raw storage inspection
  shows only opaque ids, the fixed variant token, ciphertext envelopes and revisions. Untrusted
  names/content/metadata never become plaintext columns or active previews; metadata removal is
  honestly reported as not removed on both current platforms. Selection/preview/removal make zero
  provider requests and zero uploads. Incognito keeps bytes in memory and calls no durable
  attachment operation; explicit Send moves included ready items through the sent/retained
  lifecycle while excluded/rejected/removed drafts are cleaned up.
- **Recovery:** session, project-with-chat and workspace deletion cascade attachment rows;
  draft cancellation and orphan cleanup remove stale manifests/records/blobs; a missing blob is a
  typed `NotFound('attachment-blob')` while the manifest keeps its reference/state; failed writes
  and stale revisions roll back with no partial rows. Reset clears attachment rows through the
  existing vault reset/database deletion paths. No export inclusion option is implemented here
  (portable manifest shape is ready for later export work).

### Remaining owner/human/device evidence and next eligible task

- **Pending:** physical Android/iOS device evidence for the reviewed native document picker,
  picker permission/read-failure behavior, tray rendering, restart/delete/incognito raw storage
  inspection, and native free-space reporting; live-provider attachment transmission is plan
  step 20 and is not claimed here (step 19 transport still sends text only). H1–H6, inherited
  `apps/mobile/expo-env.d.ts` formatting ownership, D-search provider choice, owner E
  pre-publication verification and final C1–C10 disposition remain pending.
- **Next eligible task:** step 20 (typed-part encoding and C6 enforcement) on this storage/draft
  lifecycle seam, under the already-approved D-files decisions and budgets; step 21 workspace
  archive work remains available with the approved `fflate` seam.
- **Explicit non-claims:** no typed-part network encoding/attachment transmission, provider-side
  upload, public URL, metadata-strip guarantee, native device/live-provider/hosted result,
  publication, step 20–22 completion or release authorization is claimed by this entry.

### Repair addendum — picker cache cleanup and prompt draft removal (attempt `row-12-attempt-my70k9j2-f`)

Date: 2026-12-28 (local, SEAST). Repair round within the same worktree-only row; candidate HEAD
remains `adfce8b131a7ca9708aaee8a367333452d037af9`. No staging/commit/reset/stash/revert and no
earlier acceptance entry was modified.

- **Native plaintext cache leakage fixed.** The core picker contract now exposes optional
  idempotent `cleanup` hooks on `AttachmentPickerPort`, `AttachmentPickerResult` and
  `AttachmentPickerSource`; `pickAndValidateAttachments` collects them and runs them (deduped,
  best-effort, in `finally`) on every outcome: success, pre-read rejection/oversize/missing/count,
  read failure/stale permissions, cancel, abort before/after read, and thrown picker errors. The
  accepted/rejected outcome semantics are unchanged. `apps/mobile/lib/attachments.ts` keeps
  `copyToCacheDirectory: true` and deletes **only** the copied app-cache URI(s) returned by the
  picker (`asset.uri`, deduped, existence-checked, per-file try/catch, idempotent guard); the
  original user file is never deleted. The cleanup is wired as both the port fallback and the
  result cleanup hook.
- **Prompt draft-removal cleanup fixed.** Added `cancelDraftAttachment` to `AttachmentRepository`
  on both SQLite and IndexedDB: it removes one never-sent draft's record, original/thumbnail
  blobs and manifest reference atomically with optimistic revision checks (deleting an empty
  manifest). Web and mobile `Remove` on a persisted `ready` draft now calls this instead of
  `transitionAttachment('removed')`, so removing one draft does not disturb other drafts or
  historical rows. Historical `sent`/`retained` removal still uses `transitionAttachment` to
  keep the manifest reference in the `removed` state and delete its blob; the new method refuses
  historical rows (`Attachment is not a draft.`).
- **Focused proof added.** Core tests cover native-style copied artifacts surviving selection
  cleanup on success, pre-read oversize, read failure, abort, cancel and thrown picker errors
  (including source cleanup and fewer/zero reads); both SQLite and IndexedDB conformance suites
  prove single-draft cancellation, stale revision conflict, historical refusal, manifest deletion
  and intact historical retained removal; the web e2e suite adds a persisted-draft Remove test
  proving raw `manifests/records/blobs` go `1/1/1 → 0/0/0` with no plaintext. Focused rerun:
  core attachment + both conformance suites **97 passed** (3 files); web attachment e2e
  **4 passed**.
- **Changed paths in this repair:** `packages/core/src/attachments/{picker.ts,attachments.test.ts}`,
  `apps/mobile/lib/attachments.ts`, `packages/storage/src/{ports.ts,store/sqlite-store.ts,store/indexeddb-store.ts,test-support/store-conformance.ts}`,
  `apps/web/src/screens/ChatScreen.tsx`, `apps/mobile/app/session/[workspaceId]/[sessionId].tsx`,
  `apps/web/e2e/attachments.spec.ts`, `docs/acceptance/family-chat.md` (this addendum only).
- **Full serial verification after repair (Node v24.22.2, pnpm 10.34.9):**

| #   | Command                                          | Exit  | Wall  | Result                                                                      |
| --- | ------------------------------------------------ | ----- | ----- | --------------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0     | 14 s  | eslint clean                                                                |
| 2   | `corepack pnpm typecheck`                        | 0     | 29 s  | all projects clean                                                          |
| 3   | `corepack pnpm test`                             | 0     | 15 s  | **98 files / 1545 tests passed**                                            |
| 4   | `corepack pnpm check:storage-fixtures`           | 0     | 8 s   | 10 entries matched                                                          |
| 5   | `corepack pnpm corpus:check`                     | 0     | 11 s  | 10 workspaces / 500 sessions matched                                        |
| 6   | `corepack pnpm build`                            | 0     | 15 s  | web build + generated `sw.js`; 544 package files + 8 web dist; PWA verified |
| 7   | `corepack pnpm check:dist`                       | 0     | 1 s   | emitted files/PWA allowlist verified; no test/fake marker                   |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0     | 167 s | **71 Chromium tests passed** (2.5 m)                                        |
| 9   | `corepack pnpm format:check`                     | **1** | 13 s  | sole flagged file: inherited untouched `apps/mobile/expo-env.d.ts`          |
| 10  | `corepack pnpm check:docs`                       | 0     | 6 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…e8fb9`            |
| 11  | `corepack pnpm check:repo`                       | 0     | 1 s   | all repository checks passed                                                |
| 12  | `corepack pnpm check:fixtures`                   | 0     | 6 s   | 93 files / 440011 bytes; 9 reviewed findings matched                        |
| 13  | `corepack pnpm check:guards`                     | 0     | 24 s  | all guard probes passed                                                     |
| 14  | `corepack pnpm check:purity`                     | 0     | 3 s   | all 25 effective-config negatives passed                                    |
| 15  | `corepack pnpm check:process-tree`               | 0     | 5 s   | teardown confirmed                                                          |
| 16  | `corepack pnpm check:expo`                       | 0     | 22 s  | config identity + offline Android export passed; teardown confirmed         |

The aggregate exit was **1** solely from the inherited untouched
`apps/mobile/expo-env.d.ts` formatting failure. Post-addendum `prettier --check` on
`docs/acceptance/family-chat.md`, `git diff --check`, `check:docs`, `check:repo` and
`format:check` re-checks were run and are recorded in the row final summary; no new
required-command failure was introduced. Remaining owner/human/device evidence and explicit
non-claims from the main Entry 32 remain unchanged.

---

## Entry 33 — Typed parts, provider-native attachment encoding and C6 enforcement (plan step 20 / checklist 5.2)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 13/14, attempt
`row-13-attempt-my714xna-g`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree contains the uncommitted rows 1–12
changes plus this row's typed-part/attachment-transmission changes, all worktree-only. This row
did not stage, commit, amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`,
`.pi/`, `agent/`, any earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, and
added no dependency, manifest/lockfile entry, `.npmrc`, lifecycle grant, telemetry, real credential,
private data, non-loopback network contact or generated capability-matrix byte change.

### Authority and scope

Entry 20 recorded the owner's D-files disposition: ADR 0009 accepted with PDF + JPEG first, the
5-file / 10 MiB per-file / 25 MiB aggregate budgets plus encoded-request/context/free-space limits,
versioned metadata-only JSONL references, explicit-send lifecycle, honest metadata-removal labels,
incognito zero artifacts and no provider upload API or public URL. This row implemented step 20
only: validated typed parts end to end, three versioned provider-native encoders, Send-time
encrypted-byte resolution and verification, capability intersection/C6 refusal paths, and
resend disclosure/consent on both shells. No file conversion, downscale/compression, OCR,
extraction, unlabeled preprocessing, provider-side upload or public URL was added.

### What changed (worktree, uncommitted)

- **Typed-part model and portable references (core).** Added the closed versioned
  `PortableAttachmentReference` (`version`, opaque id, safe filename, format/MIME/extension,
  byteLength, SHA-256, optional dimensions, metadata label) with closed parsing (newer version
  refused) and descriptor conversion. Pi user messages may now carry ordered text blocks plus
  `{ type: 'attachment', reference }` blocks whose content holds metadata only — no blob bytes,
  data URLs, raw paths or secrets. Text-only messages remain the original string content for
  byte-compatible JSONL round trips, and unknown/opaque Pi lines remain inert. `appendMessage`,
  `parsePiMessageContent`, `encodePiMessageContent`, `TranscriptMessage` parts/attachments/issues
  and `buildTransportMessages` now preserve order and refuse malformed, missing, blocked,
  tampered, newer-version or non-user attachment parts before encoding. `transportMessages`
  keeps its text-only compatibility and refuses unresolved attachment payloads instead of
  flattening them away.
- **Versioned native protocol encoders (ADR 0009 Decision 6).** Each builder exports an encoder
  contract version (`1`) and emits its own exact native shapes while keeping text-only bodies
  byte-identical: Completions adds ordered `text`, `image_url` data URL for JPEG and inline
  `file` `{filename, file_data}` for PDF; Responses adds `input_text`, `input_image` inline data
  URL and `input_file` `{filename, file_data}` while preserving string content for text-only and
  assistant/tool history; Messages adds `text`, base64 `image` (image/jpeg) and base64 `document`
  (application/pdf) blocks with a safe `title`. No `file_id`, `file_url`, public URL or invented
  field is emitted. `prepareChatStream` validates typed parts, route capability, budgets and body
  size before reading a secret or opening a connection; invalid content returns the new fixed
  `InvalidRequest` transport error (zero network). The attachment-aware body ceiling uses the
  approved 36 MiB encoded-request limit while text-only requests keep the 1 MiB ceiling.
- **Send-time resolution, capability intersection and C6 (core/storage).** `resolveModelCapabilities`
  now computes available input modes as the intersection of declared/probed model capability,
  the pinned protocol matrix and the encoders (text + JPEG image + PDF file only; audio/video
  stay gated). Added `verifyAttachmentBytes` (length/signature/MIME/dimensions/hash equality),
  `attachmentRouteRejection`, bounded `AttachmentDisclosure`/`resendDisclosureFor`,
  `validateSendAttachmentSet` and the storage `readVerifiedAttachment`/`prepareAttachmentSend`
  helper that loads persisted drafts and historical references from the encrypted attachment
  store, verifies identity/state/hash, skips explicitly removed history and fails closed on
  missing/corrupt/removed rows. `clip.mp4`, `voice.m4a`, PNG/unsupported documents, mismatched
  types, oversize/count/encoded/context/free-space excess, failed reads, missing/removed blobs and
  model/protocol-unavailable files are blocked clearly with zero transmission. Untrusted file
  contents/names never enter the system prompt, tools, endpoint or policy; the exact bytes are
  only base64-encoded into the selected provider's native part.
- **Web shell (`apps/web`).** Chat Send/Retry now run an async preflight resolving fresh,
  persisted-memory and historical encrypted bytes before any durable send/request. Draft files
  are encoded as ordered typed parts and their portable references are stored in the sent Pi
  message; historical files are rechecked on Send, Retry, restart/revisit and model switch.
  Blocked draft files remain visible with Remove and Change model (focuses the model picker),
  failed historical files render in a separate Files in this chat panel with blocked/removed
  state, Remove (records the removed state), and Change model; switching back to a capable model
  rechecks and restores blocked drafts. Before any resend/revisiting send or a destination
  change, an explicit confirmation dialog lists each historical file, the destination and the
  bounded estimated cost (tokens/bytes) and makes zero requests until confirmed; this includes
  same-destination Retry and never automatically resends to a new provider. Transcript views
  show attachment metadata without active previews. Incognito keeps bytes in memory, encodes the
  same native parts, leaves zero durable attachment rows and can remove/skip historical files.
- **Native shell (`apps/mobile`).** Mirrored the same preflight, typed-part Send/Retry,
  invisible-until-confirmed resend disclosure, historical file panel, Remove/Change-model actions,
  incognito memory-only bytes and reconnect/recheck behavior through the shared core/storage
  helpers and the existing injected Expo transport composition.
- **Fake provider and proof.** Extended `tooling/fake-provider` with the `typed-parts` scenario:
  it strictly validates each protocol's exact native part shapes, decodes inline base64 locally,
  rejects invented fields/`file_id`/public URLs/bad signatures and records only metadata
  (`kind`, `filename`, `mimeType`, `byteLength`, `sha256`, `error`) in `attachmentChecks`; optional
  `expectedAttachments` requires exact bytes/filename/MIME agreement. The ordinary request
  recorder remains unchanged. Added core exact-body positive/negative fixtures, route/C6/Pi
  round-trip tests, storage loopback exact-body/hash proofs for all three protocols, the both-store
  conformance test for encrypted-store resolution/removal/missing behavior, the native shared
  composition proof (all three protocols + tampered-bytes zero-request) and five new Chromium
  attachment cases covering intact PDF/JPEG web-adapter delivery, blocked media/model gating and
  recheck, retry/model-switch resend disclosure, missing-blob fail-closed/restart/removal and
  incognito intact delivery with zero durable rows.

### Reproduction and focused proof

Focused runs before the full block (Node v24.22.2, pnpm 10.34.9): core + storage focused suite
**90 tests passed across 7 files** (typed parts, route/C6/Pi round-trip, existing attachments,
loopback protocol bodies, native journey); fake-provider `--self-test` **69 checks passed**;
Chromium `e2e/attachments.spec.ts` **9/9 passed** (22.1 s). The full block then produced:

For both shells the supported PDF/JPEG proof uses real decoded bytes and hashes: Web Chromium
captures the actual fetch body to the loopback fake provider (Completions inline `file_data` /
`image_url` equal to the fixture base64, filename/MIME intact) and the native test drives the
real `createExpoTransportComposition` over a loopback `expo/fetch` adapter for all three
protocols, where the fake provider compares exact filename/MIME/length/SHA-256. Physical-device
native evidence remains pending; this is shared-composition/injected-transport evidence only.

### Full serial verification (final worktree)

Node `v24.22.2`, pnpm `10.34.9`; every command ran serially from the repository root and exited on
its own:

| #   | Command                                          | Exit  | Wall  | Result                                                              |
| --- | ------------------------------------------------ | ----- | ----- | ------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0     | 18 s  | eslint clean                                                        |
| 2   | `corepack pnpm typecheck`                        | 0     | 37 s  | all projects clean                                                  |
| 3   | `corepack pnpm test`                             | 0     | 24 s  | **100 files / 1566 tests passed**                                   |
| 4   | `corepack pnpm check:storage-fixtures`           | 0     | 12 s  | 10 entries matched                                                  |
| 5   | `corepack pnpm corpus:check`                     | 0     | 16 s  | 10 workspaces / 500 sessions matched                                |
| 6   | `corepack pnpm build`                            | 0     | 21 s  | 568 package files + 8 web dist files; PWA verified                  |
| 7   | `corepack pnpm check:dist`                       | 0     | 2 s   | emitted files/PWA allowlist verified; no test/fake marker           |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0     | 197 s | **76 Chromium tests passed** (2.9 m)                                |
| 9   | `corepack pnpm format:check`                     | **1** | 18 s  | sole flagged file: inherited untouched `apps/mobile/expo-env.d.ts`  |
| 10  | `corepack pnpm check:docs`                       | 0     | 7 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…e8fb9`    |
| 11  | `corepack pnpm check:repo`                       | 0     | 2 s   | all repository checks passed                                        |
| 12  | `corepack pnpm check:fixtures`                   | 0     | 7 s   | 93 files / 439125 bytes; 9 reviewed findings matched                |
| 13  | `corepack pnpm check:guards`                     | 0     | 28 s  | all guard probes passed                                             |
| 14  | `corepack pnpm check:purity`                     | 0     | 4 s   | all 25 effective-config negatives passed                            |
| 15  | `corepack pnpm check:process-tree`               | 0     | 6 s   | teardown confirmed                                                  |
| 16  | `corepack pnpm check:expo`                       | 0     | 37 s  | config identity + offline Android export passed; teardown confirmed |

The aggregate verification exit was **1** solely from the inherited untouched
`apps/mobile/expo-env.d.ts` formatting failure; no pending, skipped, hung or inherited failure was
counted as a pass, and that file was not edited or weakened.

### Changed paths (row 13)

- `packages/core/src/attachments/{types,manifest,parts,route,tray,index,route.test}.ts`,
  `packages/core/src/chat/{transcript,stream}.ts`,
  `packages/core/src/transport/{port,parts,base64,index,errors,port.test}.ts`,
  `packages/core/src/transport/protocols/{openai-completions,openai-responses,anthropic-messages,typed-parts.test}.ts`,
  `packages/core/src/providers/capabilities.ts`, `packages/core/src/i18n/messages.ts`,
  `packages/core/src/pi/{attachment-content,index}.ts`, `packages/core/src/session/payload.ts`.
- `packages/storage/src/{attachments,index}.ts`,
  `packages/storage/src/test-support/store-conformance.ts`,
  `packages/storage/src/transport/{protocol-bodies,native-journey}.test.ts`.
- `apps/web/src/screens/{ChatScreen,screens/chat/TranscriptPanel}.tsx`,
  `apps/web/src/components/AttachmentTray.tsx`, `apps/web/src/lib/attachments.ts`,
  `apps/web/e2e/attachments.spec.ts`.
- `apps/mobile/app/session/[workspaceId]/[sessionId].tsx`, `apps/mobile/lib/attachments.ts`,
  `apps/mobile/components/{AttachmentTray,ChatTranscript}.tsx`.
- `tooling/fake-provider/{server.mjs,README.md}`; `docs/acceptance/family-chat.md` (this appended
  entry only).

### Migration, privacy and recovery impact

- **Migration:** no storage schema/version change and no existing Pi payload rewrite. Text-only
  messages still encode as the exact string content; attachment-carrying user messages add only
  ordered versioned metadata reference blocks inside the existing loose Pi message content.
  Older payloads remain readable; newer reference versions are refused closed. All revision-4
  storage fixtures and the logical corpus remain unchanged and verified.
- **Privacy:** encrypted attachment bytes are opened only at explicit Send/confirmed Retry, verified
  against metadata/length/format/SHA-256/state and encoded directly into the selected provider's
  native inline part; no public URL, provider upload API, conversion, downscale, OCR, extraction,
  telemetry or hidden request is added. Names/content stay untrusted and cannot alter the system
  prompt, tools, endpoint or policy. Incognito keeps bytes in memory and writes zero durable
  attachment rows; blocked/rejected files are visibly retained with Remove/Change model; historical
  removed rows delete their blob and skip future sends while unremoved missing/corrupt rows fail
  closed with zero requests.
- **Recovery:** restart reloads the payload references and re-resolves encrypted bytes from the
  store; missing blobs show blocked and fail closed. Explicit Remove transitions retained/sent
  history to the removed state, deleting the blob while keeping the manifest reference; model
  switches recheck both draft and historical files and restore blocks when a capable route is
  selected. Resend confirmation discloses exact files, destination and bounded cost and requires
  explicit confirmation, including same-destination Retry; a changed provider is never resent
  automatically.

### Remaining owner/human/device evidence and next eligible task

- **Completed:** plan step 20 typed-part encoding, provider-native parts for JPEG/PDF, C6
  refusal/model-capability/format gating, Send-time encrypted-byte verification, resend disclosure
  and both-shell loopback proof under the already-approved D-files decision (Entry 20, ADR 0009).
- **Pending:** physical Android/iOS device evidence for the native picker/tray/sending/blocked-file
  flows and live-provider attachment transmission evidence (owner credentials/approved route; none
  claimed here); H1–H6, inherited `apps/mobile/expo-env.d.ts` formatting ownership, D-search
  provider/protocol choice, owner E pre-publication verification and final C1–C10 disposition
  remain pending.
- **Next eligible task:** step 21 (preview-first import/export and workspace archives); steps 23–25
  remain blocked pending the owner's D-search first provider/protocol decision, and step 29 is
  owner-gated on decision E.
- **Explicit non-claims:** no physical-device evidence, live-provider call/transmission result,
  provider-side file upload, public URL, metadata-strip guarantee, hosted result, publication,
  step 21–32 completion, C1–C10 acceptance or release authorization is claimed by this entry.

---

## Entry 34 — Preview-first import/export and workspace archives (plan step 21 / checklist 6.1)

Date: 2026-12-28 (local, SEAST). Run `run-my6nke6t-orchestrator-work`, row 14/14, attempt
`row-14-attempt-my78eb5s-j`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree contains the uncommitted rows 1–13
changes plus this row's import/export changes, all worktree-only. This row did not stage, commit,
amend, reset, stash, revert or push anything, did not edit `DIRECTOR.md`, `.pi/`, `agent/`, any
earlier acceptance entry or the inherited `apps/mobile/expo-env.d.ts`, and added no dependency,
manifest/lockfile entry, `.npmrc`, lifecycle grant, telemetry, real credential, private data,
non-loopback network contact or generated capability-matrix byte change.

### Authority and scope

Entry 20 recorded owner decisions A–E and the reviewed dependency install (`fflate` 0.8.4 in
`packages/storage`, `expo-document-picker` 14.0.8 and `expo-file-system` 19.0.24 in
`apps/mobile`); ADR 0007 Decision 10 fixes the `workspace.zip` project-mapping/export shape, ADR
0009 allows attachment bytes in exports only by explicit option, and ADR 0002 keeps product/Pi
versions independent and refuses newer data closed. This row implemented plan step 21 only:
annotation-free preview-first import/export, a bounded archive container behind one storage
module, workspace archive export/import, standalone Pi session/models/prompt/profile imports,
atomic encrypted-store commit/rollback and both-shell controls. No new product schema version,
storage revision, provider discovery, tool execution, preprocessing, search, publication or
native sharing dependency was added.

### What changed (worktree, uncommitted)

- **Pure core portability module (`packages/core/src/portability`).** Added typed archive limits
  and failures, strict UTF-8 encode/decode, archive path confinement (refuses absolute/drive/
  backslash/NUL/control/traversal/duplicate/case-colliding paths), archive role classification,
  versioned `config/model-profile.json` projection (secret-free catalog + validated profiles),
  workspace prompt projections, `workspace.zip` logical builder/parser, standalone Pi
  `session.jsonl` / `models.json` / prompt / profile parsers, and import authority sanitization.
  Existing Pi v3 codec, contracts parsers, memory Markdown codec, config export, attachment
  validation and export scanner are reused as the single authorities. Opaque/unknown Pi lines stay
  inert and byte-identical through decode/encode; matching wire model IDs map to safe internal IDs
  with `wireId` retained; `models.json` credential values are dropped with count-only warnings.
- **Single bounded storage archive container (`packages/storage/src/archive/container.ts`).** The
  only `fflate` 0.8.4 import; deterministic sorted ZIP writing (fixed timestamp/flags/no extra
  fields) and strict central/local header parsing with entry count, compressed/uncompressed totals,
  per-entry size, compression ratio, store/deflate-only, encrypted/ZIP64/directory/symlink refusal,
  bounds/overlap checks, CRC-32 and exact inflated-size verification before any entry is trusted.
- **Preview-first export service (`packages/storage/src/archive/export-service.ts`).** Reads only
  encrypted stores, projects `workspace.json` (projects, default/last-active, per-session
  membership), `sessions/*.jsonl`, workspace-scope `memory/*.md`, read-only `prompts/`, and
  `config/model-profile.json` (opaque secret references may remain as disclosed references; no
  secret values or vault envelopes). Default export contains no attachment bytes; historical
  attachments are listed in the preview and included only with explicit `includeAttachments`.
  Every free-form text entry and the final archive bytes are scanned before bytes return; preview
  leaks no bytes and performs zero store writes/network. Confirmation is mandatory.
- **Preview-first import service and atomic store transaction
  (`packages/storage/src/archive/import-service.ts`, `ports.ts`, both stores).** Validates
  archive/shape/version/paths/CRC/limits/conflicts before staging; supports standalone Pi session,
  models, `model-profile.json`, prompt Markdown and profile JSON plus full workspace archives.
  Preview shows files/sizes, projects/sessions/memory/prompts/profiles/catalog, conflicts,
  attachment choice, sanitization and scan state with zero writes; confirmation commits one
  transaction spanning workspace, sessions, memory, attachments and provider catalog in both
  SQLite and IndexedDB, rolling back the whole batch on conflict/failure. Import always forces
  `trust: untrusted`, inert policy/tool/preprocessing/memory defaults (requests narrowed, project
  defaults disabled), strips every credential slot, forces `allowLanHttp: false`, copies no secret
  value, resolves no local secret and requires an explicit reconnect. Workspace/session/memory
  conflicts can use generated new IDs; prompt/profile conflicts are visible and require explicit
  replace or refusal. Newer product/Pi/attachment versions and damaged/excessive archives are
  refused closed.
- **Web shell (`apps/web`).** Settings now opens an `Import & export` sheet with local file
  selection/auto format detection, target workspace/project selection, conflict policy, attachment
  opt-in, preview details, explicit confirmation, workspace archive preview/consent checkbox and
  local object-URL download. The stale “not available yet” placeholder was replaced; no network is
  used by the screen.
- **Native shell (`apps/mobile`).** Added the modal `transfer` route linked from Privacy &
  recovery. Import uses the approved `expo-document-picker` + `expo-file-system` copy/read path
  through the same preview/confirm services; export is preview-only with an explicit honest
  limitation notice because no approved native file-sharing/save path is installed (no
  `expo-sharing` added).
- **Messages and docs.** Added localized transfer catalog keys and updated `docs/pi-compat.md` §9
  with the delivered archive shape, bounded validation, authority sanitization and native
  limitation.

### Reproduction and focused proof

Focused proof before the full block (Node v24.22.2, pnpm 10.34.9):

- `corepack pnpm exec vitest run packages/core/src/i18n/messages.test.ts packages/storage/src/archive/container.test.ts packages/storage/src/archive/archive.test.ts` — exit **0**, **3 files / 24 tests passed** (4.76 s). Archive tests cover both SQLite and IndexedDB: clean-profile two-project restore across stores preserving project IDs/names/default/last-active/membership/sessions/memory/prompts/catalog; standalone Pi session opaque-line retention; `models.json` credential dropping/LAN-off/wire-ID mapping; prompt/profile imports and conflicts; preview/confirm zero writes; refusal of traversal/absolute/duplicate/case/unsupported newer versions/damaged/truncated/excessive/secret-scan findings; atomic rollback with originals unchanged; imported authority cannot grant trust/tools/LAN/credentials. The vitest setup's network sentinel runs for every test, so import/export paths made zero network calls.
- `cd apps/web && corepack pnpm exec playwright test e2e/transfer.spec.ts` (focused during development, after the reviewed build) — exit **0**, **1 Chromium test passed**: synthetic two-project `workspace.zip` previewed with zero writes, atomically restored on a clean fresh profile, imported chat opened, provider explicitly reconnected with a session-only fake key, reply streamed through the loopback fake provider, then previewed export required explicit consent, downloaded `workspace.zip`, and raw archive inspection found no attachment bytes/secret value.

### Full serial verification (final worktree)

Node `v24.22.2`, pnpm `10.34.9`; every command ran serially from the repository root and exited on
its own:

| #   | Command                                          | Exit  | Wall  | Result                                                                                    |
| --- | ------------------------------------------------ | ----- | ----- | ----------------------------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0     | 19 s  | eslint clean                                                                              |
| 2   | `corepack pnpm typecheck`                        | 0     | 28 s  | all projects clean                                                                        |
| 3   | `corepack pnpm test`                             | 0     | 14 s  | **102 files / 1579 tests passed**                                                         |
| 4   | `corepack pnpm check:storage-fixtures`           | 0     | 7 s   | 10 entries matched                                                                        |
| 5   | `corepack pnpm corpus:check`                     | 0     | 10 s  | 10 workspaces / 500 sessions matched                                                      |
| 6   | `corepack pnpm build`                            | 0     | 14 s  | 616 emitted package files + 8 web dist files; PWA verified                                |
| 7   | `corepack pnpm check:dist`                       | 0     | 1 s   | emitted files/PWA allowlist verified; no test/fake marker                                 |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0     | 181 s | **77 Chromium tests passed** (2.8 m), including the new transfer journey                  |
| 9   | `corepack pnpm format:check`                     | **1** | 18 s  | sole flagged file: inherited untouched `apps/mobile/expo-env.d.ts`                        |
| 10  | `corepack pnpm check:docs`                       | 0     | 7 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…e8fb9`                          |
| 11  | `corepack pnpm check:repo`                       | 0     | 1 s   | all repository checks passed                                                              |
| 12  | `corepack pnpm check:fixtures`                   | 0     | 7 s   | 93 files / 439125 bytes; 9 reviewed findings matched                                      |
| 13  | `corepack pnpm check:guards`                     | 0     | 28 s  | all guard probes passed                                                                   |
| 14  | `corepack pnpm check:purity`                     | 0     | 2 s   | all 25 effective-config negatives passed                                                  |
| 15  | `corepack pnpm check:process-tree`               | 0     | 5 s   | teardown confirmed                                                                        |
| 16  | `corepack pnpm check:expo`                       | 0     | 22 s  | config identity + offline Android export passed (core marker present); teardown confirmed |

The aggregate verification exit was **1** solely from the inherited untouched
`apps/mobile/expo-env.d.ts` formatting failure; no pending, skipped, hung or inherited failure was
counted as a pass, and that file was not edited or weakened.

### Changed paths (row 14)

- `packages/core/src/portability/{types,utf8,archive-paths,config-projection,sanitize,workspace-bundle,import-formats,index}.ts`,
  `packages/core/src/index.ts`, `packages/core/src/i18n/messages.ts`.
- `packages/storage/src/archive/{container,store,export-service,import-service,container.test,archive.test}.ts`,
  `packages/storage/src/{ports,index}.ts`,
  `packages/storage/src/store/{sqlite-store,indexeddb-store}.ts`.
- `apps/web/src/{App.tsx,screens/TransferScreen.tsx}`, `apps/web/e2e/{transfer.spec.ts,shell.spec.ts}`.
- `apps/mobile/app/{transfer.tsx,_layout.tsx,privacy.tsx}`.
- `eslint.config.mjs`, `docs/pi-compat.md`, `docs/acceptance/family-chat.md` (this appended entry
  only).

### Migration, privacy and recovery impact

- **Migration:** no storage schema/revision change, no product schema bump and no existing Pi
  payload rewrite. Workspace documents remain schema 2; legacy v0/v1 imports still upgrade through
  the existing one-default-project path; newer product/Pi/projection/attachment versions are refused
  closed. All revision-4 storage fixtures and the logical corpus remain unchanged and verified.
- **Privacy:** previews are read-only and local (`@pi-mobile/core`/storage services make no network
  call; browser/native file read and download are local). Default export emits no secret values or
  vault envelopes and no attachment bytes/paths; opaque `sref_…` references are disclosed if present
  and stripped on import. Every free-form entry and the final archive bytes are scanned; any finding
  or refusal blocks export. Imported data cannot grant trust, tools, preprocessing, LAN consent,
  endpoint authorization or credentials: authority fields are forced to safe defaults, credential
  slots are removed, LAN consent is reset false, and imported provider references stay unusable
  until an explicit reconnect. Unknown/opaque Pi lines remain inert data.
- **Recovery:** archive validation/conflict/version/CRC/limit/storage failures leave originals
  unchanged because each confirmed import commits one encrypted-store transaction across
  workspace/session/memory/attachment/catalog rows with rollback; preview always writes nothing.
  Clean-profile restore preserves project IDs/names/archive state/default/last-active/membership,
  sessions/files, workspace memory Markdown, prompt projections and sanitized catalog models.
  Native import preview/confirm is wired through approved modules; native `workspace.zip` save/share
  remains unavailable and is labeled honestly rather than silently saved or shared.

### Remaining owner/human/device evidence and next eligible task

- **Completed:** plan step 21 bounded preview-first import/export, workspace archives, standalone
  Pi session/models/prompt/profile imports, cross-store SQLite/IndexedDB round trips, atomic
  rollback and Chromium preview/confirm/reconnect/chat/export journey under the already-approved
  dependencies and ADRs 0002/0007/0009.
- **Pending:** physical Android/iOS device evidence for the native import picker/flow and an
  approved native file-sharing/save path for `workspace.zip` export (currently an explicit
  limitation, no `expo-sharing`); live-provider and hosted evidence (owner credentials/route; none
  claimed); H1–H6; inherited `apps/mobile/expo-env.d.ts` formatting ownership; D-search
  provider/protocol decision blocking steps 23–25; owner E pre-publication verification blocking
  step 29; steps 30–32 gates.
- **Next eligible task:** step 22 (memory controls, manual protection, support/recovery; any
  biometric/PIN remains blocked on a recorded key-model ADR). Steps 23–25 remain blocked pending the
  owner's D-search first provider/protocol decision, and step 29 is owner-gated on decision E.
- **Explicit non-claims:** no physical-device evidence, native archive save/share, live-provider or
  hosted result, universal Pi compatibility, secret-free proof beyond the scanner, encrypted
  secrets bundle option, publication, step 22–32 completion, C1–C10 acceptance or release
  authorization is claimed by this entry.

### Repair addendum — native import picker cache cleanup (attempt `row-14-attempt-my7a4ak2-k`)

Date: 2026-12-28 (local, SEAST). Repair round within the same worktree-only row; candidate HEAD
remains `adfce8b131a7ca9708aaee8a367333452d037af9`. No staging/commit/reset/stash/revert and no
earlier acceptance entry was modified.

- **Plaintext cache leak fixed.** `apps/mobile/app/transfer.tsx` now treats every URI returned by
  the approved `expo-document-picker` selection with `copyToCacheDirectory: true` as an app-cache
  copy: all returned asset URIs are tracked immediately in a pending-copy set, and the `finally`
  of `pickFile` deletes every copied URI through a guarded `ExpoFile.exists`/`delete()` helper
  immediately after the read attempt, on success, cancel-with-assets, missing asset, and read
  failure alike. The state object no longer retains a `copiedUri`; the original user file is never
  touched; delete errors are swallowed best-effort without masking the import outcome; and an
  unmount effect deletes any still-pending copied URI if the screen leaves while a copy/read is in
  flight. Only the in-memory `PickedFile` bytes remain for preview/confirmation.
- **Focused proof:** source inspection confirms no `copiedUri` styling state remains and that
  `finally` + unmount cleanup cover success/failure/leave paths; existing archive unit/storage tests,
  Chromium transfer e2e and the full verification round below pass unchanged.
- **Verification:** all 18 listed commands exited 0 individually on the final repair worktree
  (Node `v24.22.2`, pnpm `10.34.9`):

| #   | Command                                                         | Exit | Wall  | Result                                                              |
| --- | --------------------------------------------------------------- | ---- | ----- | ------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                                            | 0    | 13 s  | eslint clean                                                        |
| 2   | `corepack pnpm typecheck`                                       | 0    | 25 s  | all projects clean                                                  |
| 3   | `corepack pnpm test`                                            | 0    | 13 s  | **102 files / 1579 tests passed**                                   |
| 4   | `corepack pnpm check:storage-fixtures`                          | 0    | 8 s   | 10 entries matched                                                  |
| 5   | `corepack pnpm corpus:check`                                    | 0    | 10 s  | 10 workspaces / 500 sessions matched                                |
| 6   | `corepack pnpm build`                                           | 0    | 14 s  | 616 package files + 8 web dist; PWA verified                        |
| 7   | `corepack pnpm check:dist`                                      | 0    | 2 s   | emitted files/PWA allowlist verified; no test/fake marker           |
| 8   | `node tooling/fake-provider/server.mjs --self-test`             | 0    | 0 s   | 69 fake-provider checks passed                                      |
| 9   | `corepack pnpm --filter @pi-mobile/web test:e2e`                | 0    | 180 s | **77 Chromium tests passed** (2.7 m)                                |
| 10  | `corepack pnpm exec prettier --check <row 14 files + Entry 34>` | 0    | 5 s   | all matched files use Prettier style                                |
| 11  | `git diff --check`                                              | 0    | 0 s   | clean                                                               |
| 12  | `corepack pnpm check:docs`                                      | 0    | 8 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…e8fb9`    |
| 13  | `corepack pnpm check:repo`                                      | 0    | 1 s   | all repository checks passed                                        |
| 14  | `corepack pnpm check:fixtures`                                  | 0    | 7 s   | 93 files / 439125 bytes; 9 reviewed findings matched                |
| 15  | `corepack pnpm check:guards`                                    | 0    | 28 s  | all guard probes passed                                             |
| 16  | `corepack pnpm check:purity`                                    | 0    | 4 s   | all 25 effective-config negatives passed                            |
| 17  | `corepack pnpm check:process-tree`                              | 0    | 5 s   | teardown confirmed                                                  |
| 18  | `corepack pnpm check:expo`                                      | 0    | 26 s  | config identity + offline Android export passed; teardown confirmed |

The inherited untouched `apps/mobile/expo-env.d.ts` was not edited or checked as part of the
row-file Prettier check; no intentional failure or exploratory command was run. Changed paths in
this repair: `apps/mobile/app/transfer.tsx`, `docs/acceptance/family-chat.md` (this addendum only).
Remaining owner/human/device evidence and explicit non-claims from Entry 34 are unchanged; whole-row
acceptance remains with the parent.

---

## Entry 35 — Owner-delegated decisions, repository license and inherited formatting disposition

Date: 2026-12-28 (local, SEAST). Run `run-my7ccxlh-complete-remaining-family-chat-p`, row 1/8,
attempt `row-1-attempt-my7cdx9i-l`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree contains the preserved uncommitted rows 1–14
changes plus this row's documentation/license/formatting changes, all worktree-only. This row did not
stage, commit, amend, reset, stash, revert or push; did not fetch or contact the network; did not
edit `DIRECTOR.md`, `.pi/`, `agent/`, the plan files, any earlier acceptance entry, `docs/adr/0005`
(accepted as written) or dependency ranges/lockfile entries; and added no dependency, lifecycle
grant, `.npmrc`, telemetry, real credential or personal contact address.

### Authority and delegation provenance

Direct owner instruction to this orchestrated run delegated the open disposition decisions and
authorized this row to record them, add the MIT license metadata and format the inherited Expo type
file. The owner is identified in the repository by handle `dieuluucanh` only; no personal email or
other contact address was copied into the repository or this entry. The local git remote configured
by the parent run is `origin` = `https://github.com/dieuluucanh/pi-mobile.git` (fetch and push); this
row only recorded that local fact and performed no fetch, push or other network operation. Commit
policy remains `never` for agents: the owner stages/commits/pushes at pause points.

### Recorded owner-delegated decisions

1. **D-search first approved path (ADR 0010 Accepted).** **OpenAI Responses provider-hosted web
   search** (`openai-responses` protocol, OpenAI built-in `web_search` tool) is approved as the first
   and only approved provider-hosted search path for plan steps 23–25. All other search engines and
   providers stay disabled. The accepted ADR 0010 bounds apply: disabled by default, explicit
   per-turn consent and disclosure, ≤ 5 search/tool calls per turn with a client guard and provider
   request cap (`max_tool_calls` where supported), a 60 s wall-clock bound with visible Stop,
   existing response byte limits, hard stop on provider-reported rate limit or budget exhaustion,
   minimal redacted durable audit containing no raw queries, keys or private content, incognito
   disabled, and no scraping proxy, second hidden engine, silent retry, arbitrary code/shell or
   Desktop extension runtime. Live/provider-platform proof remains owner gate **H5** and is not
   claimed; if live verification shows the bounds cannot be enforced, that path stays disabled.
2. **E hosting checklist (ADR 0011 Accepted).** Cloudflare Pages project name `pi-mobile`; final
   origin `https://pi-mobile.pages.dev`; deployment base `/`; owner-controlled Cloudflare account
   handle `dieuluucanh` on the **zero-cost** plan (owner confirmed; no email stored). GitHub
   repository `https://github.com/dieuluucanh/pi-mobile` is owned by `dieuluucanh`, **public**, with
   the owner holding publication rights. The new isolated origin is expected to have no same-origin
   sibling content or service workers; verify on deployment. Publication mechanism: a **protected
   manual-dispatch** GitHub Actions workflow using GitHub Environment `production` with a required
   reviewer, pinned action SHAs, pinned Node 24 / pnpm 10.34.9, frozen install, offline checks,
   read-only build, full artifact scan and **Cloudflare Pages Direct Upload**. The owner configures
   environment secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` and creates/uses the Pages
   project `pi-mobile`. CI stays read-only; there is no deployment on pull requests; the agent never
   deploys or publishes; the owner commits/pushes/configures secrets/runs the workflow.
3. **Paid direct client routes (ADR 0008 approval note).** **OpenAI and Anthropic** direct client
   routes are approved on Web from the isolated origin `https://pi-mobile.pages.dev` and on native
   under the convenience-grade user-owned-key model: session-only key default, no shared or
   embedded key, no relay, explicit key-safety disclosure and the isolated-origin caveat. Route
   status remains honest that live platform verification (**H5**) is still pending before claiming
   verified support. Home/custom OpenAI-compatible servers may be configured under the existing
   ADR 0005/0008 HTTP/HTTPS/LAN consent policy. No other vendors are approved.
4. **Native export gap (recorded, not implemented by this row).** Native save-to-user-chosen-folder
   for `workspace.zip` and `support-bundle.zip` will use the already-approved `expo-file-system`
   APIs (for example `Directory.pickDirectoryAsync` plus file create/write) with **no new dependency**
   when a later row implements it. Physical-device evidence remains gate **H4** pending. This row
   records the decision only and changes no native export code.
5. **License and public repository.** The public repository uses the **MIT License**. Added root
   `LICENSE` with standard MIT text and `Copyright (c) 2026 dieuluucanh` (no personal email), and
   added `"license": "MIT"` metadata to the root, `apps/mobile`, `apps/web`, `packages/core` and
   `packages/storage` `package.json` files. No dependency range, lockfile entry or package manager
   setting changed. Third-party notices work remains recorded for plan step 30.
6. **Inherited formatting ownership.** The owner delegated resolution and authorized formatting the
   tracked inherited `apps/mobile/expo-env.d.ts` so `format:check` passes without changing or
   weakening Prettier, ignore rules or guards. The file was formatted with the repository Prettier
   configuration (comment line wrap only); `corepack pnpm format:check` now exits 0.
7. **C10 scope.** Encrypted two-device sync (`sync-bundle.enc`) and advanced preprocessing remain
   outside this plan and C10 stays explicitly open/plan-gated; only the search/citations/audit subset
   is in current scope, and the owner may commission a new plan/ADRs later.
8. **Commit policy and owner gates.** Commit policy remains `never` for agents; the owner will
   commit/push at pause points. H1–H6, the H2 security review, physical-device evidence and
   live-provider evidence remain owner gates and are not claimed.

### What changed (worktree, uncommitted)

- `LICENSE` (new, MIT, `Copyright (c) 2026 dieuluucanh`).
- `package.json`, `apps/mobile/package.json`, `apps/web/package.json`,
  `packages/core/package.json`, `packages/storage/package.json` — `"license": "MIT"` metadata only.
- `apps/mobile/expo-env.d.ts` — Prettier formatting of the inherited tracked file under the
  delegated ownership decision.
- `docs/adr/0010-web-search-scope.md` — status and approval sections updated to Accepted with the
  named OpenAI Responses `web_search` path and bounds.
- `docs/adr/0011-hosting-and-credentials.md` — status and approval sections updated to Accepted with
  the recorded checklist and protected manual-dispatch Direct-Upload mechanism.
- `docs/adr/0008-provider-policy.md` — concise owner-delegated route approval note added to the
  Approval section.
- `docs/acceptance/family-chat.md` — this appended Entry 35 only; Entries 1–34 were not rewritten.

### Focused checks (before the full block)

- `corepack pnpm format:check` — exit **0**, 18.5 s; all matched files use Prettier style after
  formatting `apps/mobile/expo-env.d.ts`.
- `corepack pnpm check:docs` — exit **0**, 7.7 s; capability matrix unchanged (5807 bytes, sha256
  `4b6f575d…e8fb9`).
- `corepack pnpm check:repo` — exit **0**, 1.6 s; all repository checks passed.

### Full serial verification (worktree before appending this entry, Node v24.22.2, pnpm 10.34.9)

The plan `## Verification` block was run serially from the repository root on the worktree carrying
the ADR, license and formatting changes above; every command exited on its own:

| #   | Command                                          | Exit | Wall  | Result                                                              |
| --- | ------------------------------------------------ | ---- | ----- | ------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0    | 20 s  | eslint clean                                                        |
| 2   | `corepack pnpm typecheck`                        | 0    | 39 s  | all projects clean                                                  |
| 3   | `corepack pnpm test`                             | 0    | 20 s  | **102 files / 1579 tests passed**                                   |
| 4   | `corepack pnpm check:storage-fixtures`           | 0    | 12 s  | 10 entries matched                                                  |
| 5   | `corepack pnpm corpus:check`                     | 0    | 17 s  | 10 workspaces / 500 sessions matched                                |
| 6   | `corepack pnpm build`                            | 0    | 22 s  | 616 emitted package files + 8 web dist; PWA verified                |
| 7   | `corepack pnpm check:dist`                       | 0    | 2 s   | emitted files/PWA allowlist verified; no test/fake marker           |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0    | 188 s | **77 Chromium tests passed** (2.7 m)                                |
| 9   | `corepack pnpm format:check`                     | 0    | 10 s  | all matched files use Prettier style                                |
| 10  | `corepack pnpm check:docs`                       | 0    | 8 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…e8fb9`    |
| 11  | `corepack pnpm check:repo`                       | 0    | 2 s   | all repository checks passed                                        |
| 12  | `corepack pnpm check:fixtures`                   | 0    | 7 s   | 93 files / 439125 bytes; 9 reviewed findings matched                |
| 13  | `corepack pnpm check:guards`                     | 0    | 28 s  | all guard probes passed                                             |
| 14  | `corepack pnpm check:purity`                     | 0    | 3 s   | all 25 effective-config negatives passed                            |
| 15  | `corepack pnpm check:process-tree`               | 0    | 6 s   | teardown and immediate-exit probes passed                           |
| 16  | `corepack pnpm check:expo`                       | 0    | 26 s  | config identity + offline Android export passed; teardown confirmed |

The aggregate verification exit was **0** with no pending, skipped, hung or failed check. The
inherited formatting failure is resolved by the owner-delegated edit above. Post-append confirmation
on the entry itself is recorded at the end of this entry.

### Migration, privacy and recovery impact

Documentation, license metadata and one inherited comment-formatting change only: no runtime,
schema, storage, crypto, transport, dependency, lockfile, dependency range, UI behavior or guard
configuration changed. No personal email/contact data was added; the public repository is
identified only by handle `dieuluucanh` and the recorded URL. All product behavior and data remain
as in the preserved rows 1–14 worktree.

### Explicit non-claims

No C1–C10 acceptance (C10 remains open/plan-gated for sync and preprocessing), hosted/publication
result, live-provider/H5 result, physical-device/H4 result, security review/H2 completion,
publication-rights verification beyond the owner's recorded confirmation, native archive save
implementation, step 22–32 completion, release authorization or commit/push is claimed by this
entry.

### Post-append confirmation

After appending and formatting Entry 35, `corepack pnpm format:check` exited **0** (all matched files
use Prettier style) and `git diff --check` exited **0**. Worktree changes remain uncommitted; no
staging, commit, reset, stash, revert or push was performed.

---

## Entry 36 — Provider-hosted search policy, OpenAI Responses web_search transport and fake-provider core proof (plan step 23 core)

Date: 2026-12-28 (local, SEAST). Run `run-my7ccxlh-complete-remaining-family-chat-p`, row 2/8,
attempt `row-2-attempt-my7cyduv-m`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree contains the preserved uncommitted rows 1–14
changes plus row 1's decisions/license/formatting changes and this row's core policy/transport/search
changes, all worktree-only. This row did not stage, commit, amend, reset, stash, revert or push; did
not fetch or contact the network beyond the existing loopback fake provider; did not edit
`DIRECTOR.md`, `.pi/`, `agent/`, the plan files, any earlier acceptance entry, guards or dependency
metadata; and added no dependency, manifest/lockfile/`.npmrc`/lifecycle grant, telemetry, real
credential, private data or storage schema persistence.

### Authority and scope

Entry 20 recorded owner decision D-search as approved (ADR 0010 scope/bounds/consent/audit/incognito
disabled). Entry 35 recorded the first and only approved provider-hosted path: **OpenAI Responses
provider-hosted web search** (`openai-responses` protocol, built-in `web_search` tool), with
≤ 5 search/tool calls per turn (client guard plus `max_tool_calls`), a 60 s wall-clock bound with
visible Stop, existing response byte limits, hard stop on rate/budget exhaustion, minimal redacted
audit with no raw queries/keys/content, incognito disabled, and no scraping proxy, second engine,
silent retry, arbitrary code/shell or Desktop runtime. ADRs 0008 (provider policy) and 0005
(accepted transport peer policy) remain unchanged.

This row implemented **plan step 23 core only**: the versioned pure search skill registry,
default-deny/per-turn consent + disclosure + bounds + audit-event shape, OpenAI Responses request
encoding and normalized search/citation stream events, and deterministic fake-provider proof. No
shell Search-web control/UX, no durable audit storage, no persisted source annotations or
`citations.md` export (step 24) and no live-provider call were added; rows later in this run own
those pieces.

### Failing reproductions and fixes

The first focused run of the new tests (`corepack pnpm exec vitest run` over the new skills,
Responses-search, chat-search and storage fake-provider specs) exited **1** with **2 failed tests
and 1 failed suite** before the fixes below:

1. **Unknown permission fields were accepted.** A forged per-turn permission carrying an extra
   `grantedBy: 'prompt-injection'` field was accepted as allowed. Fixed `validatePermission` to
   reject any key outside the closed permission shape, so model output/prompt/profile-shaped data
   fails closed with `permission-invalid`. The new negative test now passes.
2. **Prompt-text assertion was too broad.** The no-search prompt-injection test checked that the
   whole encoded body did not contain the literal `web_search`, while the injected user prompt
   itself contained that word. Fixed the assertion to inspect the JSON body for absent `tools` and
   `max_tool_calls` fields and absent `request.search`; the policy behavior was already default-deny.
3. **Line-ending regression in test tooling.** The fake-provider file was rewritten with CRLF
   endings during editing, which made Vite's SSR module evaluator fail on its shebang and broke all
   database/transport tests importing it. Normalized the touched files back to LF; the storage suite
   then loaded and passed.

After the fixes, the focused command
`corepack pnpm exec vitest run packages/core/src/skills/web-search.test.ts packages/core/src/transport/protocols/openai-responses-search.test.ts packages/core/src/chat/stream-search.test.ts packages/core/src/transport/protocols/openai-responses.test.ts packages/core/src/transport/port.test.ts packages/storage/src/transport/web-search.test.ts`
exited **0** with **6 files / 98 tests passed** (1.33 s). The fake-provider self-test
`node tooling/fake-provider/server.mjs --self-test` exited **0** with **85 checks passed**.

### What changed (worktree, uncommitted)

- **Versioned skill registry (`packages/core/src/skills/registry.ts`, `types.ts`).** Registry
  version 1, execution default `deny`, one reviewed entry `provider-web-search` version 1 for
  `openai-responses` only, `per-turn-explicit-consent` scope, pinned input/output schema ids,
  provider tool `web_search` with `max_tool_calls: 5`, limits (5 calls, 60 s wall clock, existing
  8 MiB response bound, 64 sources, 4,000 query chars), cancellation policy and audit-event contract
  with forbidden content (`raw-query`, `secret`, `page-content`, `private-content`).
- **Consent, disclosure and citation validation (`packages/core/src/skills/web-search.ts`).**
  Default deny without a matching per-turn permission; permission is strictly closed and bound to
  turn id, provider id, model id and `openai-responses`; incognito, unsupported protocols/models,
  target changes, expired permissions (caller-supplied `nowMs` only, no clock) and oversized queries
  are denied. Disclosure covers provider identity (`openai` vs `configured-compatible`), downstream
  search service, approximate query/context sent, per-call cost basis, retention note, scope and
  bounds without headers/secrets/raw paths. Citation parsing/validation accepts safe `http`/`https`
  URLs only (rejecting `javascript:`/`data:`/`file:`/`mailto:`/userinfo/control/backslash), bounded
  titles, spans within returned text and optional caller-supplied attribution/retrieval time.
  Existing `resolveConfig` generic `tools.execution` and `preprocessing.execution` stay `false`.
- **Minimal redacted audit shape (`packages/core/src/skills/audit.ts`).** Pure builder + strict
  validator for `pi-mobile.search.audit` v1 records containing only opaque session/turn refs,
  provider ID, tool id/version, caller timestamp, outcome, bounded counts and cost bucket; incognito
  disposition is `none` because search is disabled. No storage schema/persistence was added.
- **Normalized stream seam (`packages/core/src/transport/events.ts`, `port.ts`, `turn.ts`, `port.test.ts`).**
  Added `search-status` (`searching`, `stopped`, `no-sources`, `unavailable`) and
  `source-annotation` events to the closed stream vocabulary; `TransportRequest.search` is present
  only after the dedicated policy allows the turn; `TurnAccumulator` accepts the new events without
  persisting citations yet.
- **OpenAI Responses request/decoder (`packages/core/src/transport/protocols/openai-responses.ts`).**
  When approved+enabled per turn the body adds `tools: [{ type: 'web_search' }]` and
  `max_tool_calls: 5`; with search off the text-only body remains byte-compatible. Decoder parses
  `web_search_call` output items/progress events and `url_citation` annotations from stream-added and
  completed output, dedupes repeated citations, emits truthful `searching`/`no-sources`/`stopped`/
  `unavailable` states, fails closed with `MalformedStream` on fabricated/malformed/unsupported
  annotations or malformed tool events, and enforces the client-side ≤ 5 distinct tool-call cap and
  ≤ 64 source cap. Provider query text/action fields and cross-turn continuation state are never
  retained; only the existing opaque response id is kept privately on the decoder.
- **Chat preparation/bounds (`packages/core/src/chat/stream.ts`).** Added optional `webSearch`
  request input resolved before credential read/network I/O; denial/unsupported/expired/incognito/
  forged permission returns `InvalidRequest` with zero tool calls and zero secret reads. Approved
  search plans carry a 60 s total wall-clock timeout and existing 8 MiB response limit; Web and Expo
  transport compositions honor plan timeouts/limits (`apps/web/src/lib/transport.ts`,
  `packages/storage/src/transport/expo-composition.ts`).
- **Fake provider (`tooling/fake-provider/server.mjs`, `README.md`).** Added
  `web-search`, `web-search-no-sources`, `web-search-fabricated-citation`,
  `web-search-malformed-citation`, `web-search-over-limit`, `web-search-budget`, `web-search-slow`
  and `web-search-mid-stream-close` scenarios, exact request validation (`tools`/`max_tool_calls`)
  recorded only as metadata in `searchChecks`, and deterministic SSE events/citations/spans. The
  request recorder remains four fields with header values never stored and no request body/query
  retained.
- **Tests.** Added focused specs for registry/default-deny/consent/disclosure/injection/expiry/
  audit/citation safety (`packages/core/src/skills/web-search.test.ts`), exact Responses request
  bodies and decoded search streams/failures (`packages/core/src/transport/protocols/openai-responses-search.test.ts`),
  chat preparation policy/timeouts (`packages/core/src/chat/stream-search.test.ts`) and the real
  shared pipeline against the loopback fake provider including cancellation/budget/over-limit
  (`packages/storage/src/transport/web-search.test.ts`).

### Focused verification (Node v24.22.2, pnpm 10.34.9)

- Focused six-file suite above — exit **0**, **6 files / 98 tests passed**.
- `node tooling/fake-provider/server.mjs --self-test` — exit **0**, **85 checks passed**.
- `corepack pnpm lint` — exit **0** (12–17 s across runs).
- `corepack pnpm typecheck` — exit **0** (23 s).

### Full serial offline verification (final source; all 16 commands)

Run serially from the repository root on the final source worktree before appending this entry.
Every command exited on its own and the aggregate exit was **0**. Wall times are from the final
serial block; no pending, skipped or hung work is counted as a pass.

| #   | Command                                          | Exit | Wall  | Result                                                              |
| --- | ------------------------------------------------ | ---- | ----- | ------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0    | 17 s  | eslint clean                                                        |
| 2   | `corepack pnpm typecheck`                        | 0    | 32 s  | all projects clean                                                  |
| 3   | `corepack pnpm test`                             | 0    | 20 s  | **106 files / 1611 tests passed**                                   |
| 4   | `corepack pnpm check:storage-fixtures`           | 0    | 11 s  | 10 fixture entries matched                                          |
| 5   | `corepack pnpm corpus:check`                     | 0    | 14 s  | 10 workspaces / 500 sessions matched                                |
| 6   | `corepack pnpm build`                            | 0    | 18 s  | 636 package files + 8 web dist files; PWA verified                  |
| 7   | `corepack pnpm check:dist`                       | 0    | 2 s   | emitted files/PWA allowlist verified; no test/fake marker           |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0    | 169 s | **77 Chromium tests passed** (2.5 m) after flaky-rerun note below   |
| 9   | `corepack pnpm format:check`                     | 0    | 12 s  | all matched files use Prettier style                                |
| 10  | `corepack pnpm check:docs`                       | 0    | 6 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…4e8fb9`   |
| 11  | `corepack pnpm check:repo`                       | 0    | 1 s   | all repository checks passed                                        |
| 12  | `corepack pnpm check:fixtures`                   | 0    | 5 s   | 93 files / 439125 bytes; 9 reviewed findings matched                |
| 13  | `corepack pnpm check:guards`                     | 0    | 22 s  | all guard probes passed                                             |
| 14  | `corepack pnpm check:purity`                     | 0    | 2 s   | all 25 effective-config negatives passed                            |
| 15  | `corepack pnpm check:process-tree`               | 0    | 5 s   | teardown and immediate-exit probes passed                           |
| 16  | `corepack pnpm check:expo`                       | 0    | 21 s  | config identity + offline Android export passed; teardown confirmed |

**Flaky-rerun note (honest record).** An earlier serial block had command 8 exit **1** with
**76 passed / 1 failed** in the pre-existing `pwa.spec.ts:314` test:
`page.evaluate: Execution context was destroyed, most likely because of a navigation` at the
post-reload `dataCounts` read. A focused rerun of the full command then exited **0** with **77
passed**, and the final complete serial block above re-ran all 16 commands with every exit **0**. No
failed run was counted as a pass; the existing PWA test/source was not modified or weakened.

### Migration, privacy and recovery impact

- **Migration:** none. No product/Pi/storage schema, database revision, workspace/project document,
  export shape or fixture changed. Existing configuration settings remain forward-compatible and
  `resolveConfig` still refuses generic tool/preprocessing execution (`false`).
- **Privacy:** search remains disabled by default; a turn needs a fresh explicit per-turn permission
  bound to its turn/provider/model/protocol. No raw queries enter events, audit events or fake
  records; audit shape permits only opaque refs, bounded counts and a cost bucket. Incognito keeps
  search disabled and returns no audit record. Source citations are bound to returned text with safe
  http(s) URLs and caller-supplied attribution/retrieval time; no citation is fetched by core, and
  the fake provider is loopback-only with no credential/body storage.
- **Recovery:** no retry/fallback was introduced; denial/failure emits zero tool calls and zero
  provider requests before credential read; provider errors/rate/budget exhaustion and cancellation
  stop the turn (with truthful `unavailable`/`stopped` search status) without silent secondary
  engines. Malformed/fabricated/over-limit streams terminate with typed `MalformedStream`/`HttpStatus`
  errors; no storage writes exist in this row.

### Remaining work and unresolved live-verification risk

- **Row 3 (still required):** durable redacted audit storage/append-only records, shell **Search
  web** control + consent/disclosure UI + truthful Searching/Stopped/No sources/Unavailable
  rendering, and incognito-disabled enforcement in the shells. Core audit builder/validator and
  event seam are ready for that row.
- **Plan step 24 (still required):** persisted source annotations/continuation binding within the
  same provider connection, `citations.md` export matching the transcript after reload and citation
  rendering/accessibility.
- **H5 live-provider risk (not claimed):** offline tests pin the approved conservative wire shape
  from ADR 0010/Entry 35 — top-level `tools: [{ type: 'web_search' }]` and `max_tool_calls: 5`,
  `web_search_call` progress/output items, and `url_citation` annotations in stream-added/completed
  output. These were not validated against a live OpenAI or compatible provider in this row; if H5
  shows a different event/field shape or that the provider cannot enforce the call/time/budget
  bounds client-side, that provider's search path must remain disabled rather than guessed.
- **Other gates:** H1–H3 review, H4 physical-device evidence, H6 owner-run live checks, step 25
  usefulness review, steps 26–32 release work and final C1–C10 disposition remain owner-gated.

### Explicit non-claims

No C1–C10 acceptance, live-provider/H5 result, physical-device/H4 result, shell search UX/audit
storage/citation persistence or export, hosted/publication result, step 24–32 completion, security
review completion, release authorization or commit/push is claimed by this entry.

### Post-append confirmation

After appending and formatting Entry 36, `corepack pnpm format:check` exited **0** (all matched
files use Prettier style) and `git diff --check` exited **0**. Worktree changes remain uncommitted;
no staging, commit, reset, stash, revert or push was performed.

## Entry 37 — Durable redacted search audit storage and Web/native Search web shells (plan step 23 shells and audit)

Date: 2026-12-28 (local, SEAST). Run `run-my7ccxlh-complete-remaining-family-chat-p`, row 3/8,
attempt `row-3-attempt-my7eig9r-n`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree contains the preserved uncommitted rows
1–14 changes plus row 2's core search policy/transport work and this row's durable audit storage,
web/native shell controls, tests and fixtures, all worktree-only. This row did not stage, commit,
amend, reset, stash, revert or push; did not contact any network beyond the existing loopback fake
provider; did not edit `DIRECTOR.md`, `.pi/`, `agent/`, the plan files, any earlier acceptance entry,
guards or dependency metadata; and added no dependency, manifest/lockfile/`.npmrc`/lifecycle grant,
telemetry, real credential, private data or live-provider call.

### Authority and scope

Entry 20 recorded owner decision D-search (ADR 0010: bounded provider-hosted search, explicit
per-turn consent/disclosure, minimal redacted append-only audit with no raw queries/keys/content,
incognito disabled). Entry 35 recorded **OpenAI Responses `web_search`** as the first and only
approved path (`openai-responses`, `tools: [{ type: 'web_search' }]`, `max_tool_calls: 5`), and
Entry 36 implemented the core registry/policy/transport/decoder seam. This row implemented the
remaining plan step 23 pieces owned by row 3: revision-5 encrypted search-audit persistence on
SQLite and IndexedDB, the Web and native **Search web** per-turn control/consent UI, truthful
Searching/Stopped/No sources/Unavailable states, current-turn query-length correction, shell
audit append, and offline fake-provider proofs. Persisted source annotations/continuation binding,
`citations.md` export and row 4 citation accessibility remain out of scope.

### Failing reproductions and fixes

- **Initial lint failed (exit 1, 6 errors).** Two shells carried an unused `searchStopped`
  assignment, storage stores imported an unused `WebSearchAuditEvent` type, the e2e request
  recorder had a useless assignment, and the storage-fixture generator kept a helper made unused
  by pinning the v4 upgrade. Removed the dead values; lint then exited 0 (11 s).
- **Focused Web e2e search failures during development.** The first consent assertions compared
  lowercase fragments against the actual catalog copy ("Conversation context", "Cost", "4,000
  characters"); corrected the test to the truthful rendered text. The confirmed-search audit check
  initially read the audit store while the slow stream was still open (answer text was visible
  during streaming); fixed the test to wait for stream settlement and poll the audit count, proving
  append occurs only after accepted settlement. The target-switch proof initially failed because
  a newly inserted `é` in the test regex had been written as a Latin-1 byte rather than UTF-8;
  normalized the file to UTF-8 and rebuilt. An early full e2e attempt hit the 240 s command deadline
  with those failing/new tests and left loopback test servers alive; the orphan PIDs were stopped
  and the final focused spec passed **9/9** (21.5 s), followed by the full **86/86** run below.
  No product assertion was weakened to pass.
- **Intentional corpus manifest delta.** With storage schema revision 5, `corpus:check` initially
  reported a `corpus.sqlite logicalSha256` mismatch against the revision-4 manifest. Regenerated
  the corpus through `corepack pnpm corpus:generate`, inspected the manifest delta (only
  `corpus.sqlite` bytes and `logicalSha256` changed; the 500 session files and counts stayed
  identical), and `corpus:check` then matched.

### What changed (worktree, uncommitted)

- **Durable minimal redacted search audit (SQLite + IndexedDB).**
  Added schema revision 5 (`packages/storage/src/schema.ts`) with one append-only encrypted
  `search_audits` table/store keyed by opaque `(workspace_id, session_id, turn_ref)` plus
  workspace/session indexes; raw rows hold only opaque ids, nonce/ciphertext/tag and revision.
  Added `SearchAuditRepository` and `StoredSearchAudit` (`packages/storage/src/ports.ts`),
  shared AAD record helpers (`packages/storage/src/store/search-audit-records.ts`), and both
  adapter implementations (`sqlite-store.ts`, `indexeddb-store.ts`). `appendSearchAudit` accepts
  only strictly validated `pi-mobile.search.audit` v1 events bound to the row session/turn,
  rejects duplicates with `Conflict`, requires the live session/workspace, and fails closed on
  shape/extra-field/mismatch input. `listSearchAudits` decrypts and revalidates records for
  inspection/tests. Session deletion, project-session deletion, workspace deletion, Web database
  reset and mobile vault reset (`clearSqliteProtectedRecords` in `sqlite-store.ts`, used by
  `apps/mobile/lib/storage.ts`) remove audit rows; Web/mobile product inspection includes the new
  table/store; newer-revision open still refuses closed.
- **Current-turn query bound and truthful stream counters.** Fixed
  `packages/core/src/chat/stream.ts` so the 4,000-character fallback counts only the current
  turn's last user query (not accumulated user history); callers may still pass an explicit
  current-query length. Added one opaque `search-call` normalized event per distinct provider
  search/tool call (`transport/events.ts`, `openai-responses.ts`; `turn.ts` accepts it) with no
  provider ids, query or arguments, and extended transcript state (`chat/transcript.ts`) with
  truthful `searchStatus`, bounded `searchToolCalls` and ephemeral validated
  `sourceAnnotations`, reset on every turn begin. Added pure shell helpers
  `resolveWebSearchAvailability`, `webSearchCostBucketFor` and `resolveWebSearchAuditOutcome`
  (`skills/web-search.ts`, `skills/audit.ts`) and the closed `webSearch.*` message catalog keys
  (`i18n/messages.ts`).
- **Web shell Search web control, consent and audit append.**
  `apps/web/src/screens/ChatScreen.tsx`, `chat/Composer.tsx`, `chat/TranscriptPanel.tsx` and
  `App.tsx` add a per-turn **Search web** control near Send. Default off; disabled with an honest
  notice in incognito, on unsupported protocol/model, and while not ready. Enabling opens a
  consent/dialog built from `describeWebSearchDisclosure` showing provider, downstream service,
  query + conversation-context data sent, cost basis, retention, scope and bounds (5 calls, 60 s,
  8 MiB, 64 sources, 4,000 current-query chars). Confirm creates a fresh short-lived permission
  via `grantWebSearchTurnPermission` bound to the current provider/model/protocol/turn binding;
  Cancel closes with no grant and zero requests. The grant is single-use, cleared on Send,
  settlement, abort/retry, session/destination/model/thinking/incognito changes, and denied
  before tool calls if expired/too long/stale. The permission turnRef is the same frozen
  `correlationId` passed to `prepareChatStream`; `webSearch` is passed only for that turn.
  Transcript renders Searching/Stopped/No sources/Unavailable from normalized events plus
  ephemeral returned sources; no searched label appears without actual search events. After an
  accepted search-enabled settlement with a provider request, one redacted audit event is appended
  with caller timestamp, bounded distinct call/source counts and cost bucket; audit failure never
  re-requests the provider and shows an honest notice.
- **Native shell parity.** `apps/mobile/app/session/[workspaceId]/[sessionId].tsx`,
  `components/ChatTranscript.tsx` and `lib/storage.ts` add the same per-turn control, consent
  disclosure, grant binding/clear rules, frozen correlation id, normalized statuses/sources and
  post-settlement audit append through `storage.store.searchAudits`; incognito disables the
  control and writes neither session nor audit durable rows. Mobile vault reset clears
  `search_audits` through the shared protected-record cleanup.
- **Fixtures and tests.** Added v5 storage fixtures (`fixtures/storage/v5-store.sqlite.b64`,
  `v5-store.idb.json`) built from v4 through the real migrations; updated `manifest.json` and
  `PROVENANCE.md` (revision 5). Updated the generator/checker to pin the v4 build and verify v5.
  Updated schema expectations/tests to revision 5 plus 4→5 migration, rollback, opaque columns and
  newer-revision refusal; extended both-store conformance with append/list/duplicate/strict-shape/
  AAD-binding/restart/session+workspace cascade/no-plaintext proof and added a SQLite reset-cleanup
  test. Added core tests for current-query-only bound, `search-call` dedupe/counting, availability,
  cost bucket and audit outcomes. Added `apps/web/e2e/web-search.spec.ts` (9 Chromium tests) for
  default-off zero tools, prompt text cannot enable search, consent disclosure/cancel zero requests,
  exact `tools`/`max_tool_calls` body, Searching→citations→answer + audit persisted across reload,
  no-sources/stopped/unavailable, incognito disabled + zero audit rows, provider/model switch
  clearing consent, unsupported protocol/model disabling, and raw audit storage inspection for no
  plaintext query/secret/provider/outcome. Regenerated `tooling/corpus/manifest.json` for schema
  revision 5 (only `corpus.sqlite` bytes/logical hash changed).

### Focused verification (Node v24.22.2, pnpm 10.34.9)

- Focused storage suite (`schema.test.ts`, both conformance entries, `indexeddb-store.test.ts`,
  `sqlite-store.test.ts`, `fixture-scan.test.ts`) — exit **0**, **6 files / 163 tests passed**
  (2.55 s); later SQLite reset-cleanup test — exit **0** (21 tests in file).
- Focused core search suite (`skills/web-search.test.ts`, `chat/stream-search.test.ts`,
  `transport/protocols/openai-responses-search.test.ts`, `transport/port.test.ts`) — exit **0**,
  **4 files / 55 tests passed**.
- Focused Web search spec (`apps/web` Playwright against loopback fake provider) — exit **0**,
  **9 tests passed** (21.5 s).
- `corepack pnpm corpus:generate` — exit **0**; manifest delta limited to `corpus.sqlite`
  bytes/logical hash; `corpus:check` then exit **0** (`10 workspaces, 500 sessions`).
- `corepack pnpm build:packages`, both application typechecks and `check:storage-fixtures`
  exercised during development — all exit **0**.

### Full serial offline verification (final source; all 16 commands)

Run serially from the repository root on the final source worktree before appending this entry.
Every command exited on its own and the aggregate exit was **0**. Wall times are from the final
serial block; no pending, skipped, hung or failed work is counted as a pass.

| #   | Command                                          | Exit | Wall  | Result                                                              |
| --- | ------------------------------------------------ | ---- | ----- | ------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0    | 11 s  | eslint clean                                                        |
| 2   | `corepack pnpm typecheck`                        | 0    | 22 s  | all projects clean                                                  |
| 3   | `corepack pnpm test`                             | 0    | 13 s  | **106 files / 1627 tests passed**                                   |
| 4   | `corepack pnpm check:storage-fixtures`           | 0    | 7 s   | 12 fixture entries matched (v1–v5)                                  |
| 5   | `corepack pnpm corpus:check`                     | 0    | 8 s   | 10 workspaces / 500 sessions matched                                |
| 6   | `corepack pnpm build`                            | 0    | 13 s  | 640 package files + 8 web dist files; PWA verified                  |
| 7   | `corepack pnpm check:dist`                       | 0    | 1 s   | emitted files/PWA allowlist verified; no test/fake marker           |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0    | 173 s | **86 Chromium tests passed** (2.7 m)                                |
| 9   | `corepack pnpm format:check`                     | 0    | 10 s  | all matched files use Prettier style                                |
| 10  | `corepack pnpm check:docs`                       | 0    | 4 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…4e8fb9`   |
| 11  | `corepack pnpm check:repo`                       | 0    | 1 s   | all repository checks passed                                        |
| 12  | `corepack pnpm check:fixtures`                   | 0    | 4 s   | 95 files / 627281 bytes; 9 reviewed findings matched                |
| 13  | `corepack pnpm check:guards`                     | 0    | 17 s  | all guard probes passed                                             |
| 14  | `corepack pnpm check:purity`                     | 0    | 2 s   | all 25 effective-config negatives passed                            |
| 15  | `corepack pnpm check:process-tree`               | 0    | 4 s   | teardown and immediate-exit probes passed                           |
| 16  | `corepack pnpm check:expo`                       | 0    | 17 s  | config identity + offline Android export passed; teardown confirmed |

### Migration, privacy and recovery impact

- **Migration:** storage database schema moves **4 → 5**, adding only the empty encrypted
  `search_audits` table/store and its workspace/session indexes; forward migration runs in one
  transaction per step, preserves existing rows, fresh databases initialize at 5 and a newer
  revision is refused closed on both stores. Product workspace/Pi session/config revisions are
  unchanged; existing config still keeps generic tool/preprocessing execution false. Storage
  fixtures gain v5 artifacts and the corpus manifest records the intentional schema-revision-5
  `corpus.sqlite` logical hash change (sessions unchanged). Existing v1–v4 artifacts stay valid.
- **Privacy:** audit rows contain only opaque workspace/session/turn ids plus authenticated
  ciphertext; the encrypted payload is the strictly validated `pi-mobile.search.audit` v1 event
  (provider id, tool id/version, caller timestamp, outcome, bounded counts and cost bucket) with
  no raw query, key, page content or private content field. Listing revalidates after decrypt and
  AAD binds workspace/session/turn identity. Incognito keeps search disabled and creates no audit
  or durable rows. Disclosures use core disclosure data and contain no credential material; source
  annotations shown this row are ephemeral (not persisted across reload; row 4 owns persistence
  and `citations.md`).
- **Recovery:** search remains default off; consent is single-use per turn and cleared at Send,
  settlement, retry/abort, session/project switch, destination/provider/model/thinking change or
  incognito. Cancel/deny/expired/stale/too-long/unsupported/prompt-injected turns make zero tool
  calls; a denied or failed search never retries or falls back to another engine. Audit append
  happens only after an accepted search-enabled settlement with a provider request; append failure
  never re-requests the provider and surfaces an honest notice while keeping the saved reply.
  Session/workspace deletion, Web reset and mobile vault reset remove audit rows.

### Remaining work and unresolved live-verification risk

- **Row 4 (still required):** persisted typed source annotations and provider continuation binding
  within the same connection, `citations.md` export matching the transcript after reload, full
  citation rendering/accessibility and user-action link handling. This row shows returned source
  titles/URLs ephemerally and does not claim persistence beyond the turn.
- **H5 live-provider risk (not claimed):** the wire shape remains the conservative offline shape
  from Entry 35/36 (`tools: [{ type: 'web_search' }]`, `max_tool_calls: 5`, `web_search_call`
  progress/output items, `url_citation` annotations). No live OpenAI or compatible provider call
  was made; if live verification shows a different shape or unenforceable client bounds, that path
  stays disabled rather than guessed.
- **Other gates:** H1–H3 review, H4 physical-device evidence, H6 owner-run live checks, step 25
  usefulness review, steps 26–32 release work and final C1–C10 disposition remain owner-gated.

### Explicit non-claims

No C1–C10 acceptance, live-provider/H5 result, physical-device/H4 result, row 4 source persistence/
`citations.md` export, hosted/publication result, step 24–32 completion, security review
completion, release authorization or commit/push is claimed by this entry.

### Post-append confirmation

After appending and formatting Entry 37, `corepack pnpm format:check` exited **0** (all matched
files use Prettier style) and `git diff --check` exited **0**. Worktree changes remain uncommitted;
no staging, commit, reset, stash, revert or push was performed.

## Entry 38 — Persisted typed citations, accessible transcript sources, citations.md export and redacted audit inspection (plan step 24)

Worktree-only, uncommitted row 4/8 of `run-my7ccxlh-complete-remaining-family-chat-p`
(`row-4-attempt-my7gmy3h-p`). Changed product worktree paths listed below on top of rows 1–3's
uncommitted worktree changes; this row did not stage, commit, amend, reset, stash, revert or push;
did not contact any network beyond the existing loopback fake provider; did not edit `DIRECTOR.md`,
`.pi/`, `agent/`, the plan files, earlier Entries 1–37, guards or dependency metadata; and added no
dependency, manifest/lockfile/`.npmrc`/lifecycle grant, telemetry, real credential, private data,
owner personal contact address or live-provider call.

### Authority and scope

Entry 20 recorded owner decision D-search (ADR 0010: bounded provider-hosted search, explicit
per-turn consent/disclosure, minimal redacted append-only audit with no raw queries/keys/content,
incognito disabled, citations bound only to returned sources, `citations.md` matching the
transcript after reload, never fetching a citation until the user acts). Entry 35 recorded OpenAI
Responses `web_search` as the first and only approved provider-hosted path; Entry 36 implemented
the core registry/policy/transport/decoder seam; Entry 37 implemented revision-5 redacted audit
storage and the Web/native Search web consent shells. This row implemented plan step 24: strict
versioned citation persistence in Pi-compatible assistant message metadata, accessible inline
references and per-message source lists on Web and native surviving reload, deterministic
`citations.md` export matching the transcript, and read-only redacted audit inspection on Web and
native. Row 3's input/schema revision-5 audit work and all earlier rows' worktree changes were
preserved.

### Failing reproductions and fixes

- **Persisted citation survival reproduction.** Core citation tests were authored first and
  exercised the missing persisted-metadata path; after adding `piMobileCitations` schema-version-1
  validation and settlement binding they pass, including Pi JSONL encode/decode and a storage
  archive export/import round trip on both SQLite and IndexedDB targets proving regenerated
  `citations.md` bytes match.
- **Audit inspection privacy defect caught by the focused e2e.** The first audit-inspection e2e
  found the session selector rendered the session title (derived from the user's question) in the
  Support surface, even though the audit rows themselves were redacted. Fixed both shells to show
  only the opaque session id in the session selector. The focused spec then passed with no raw
  query, secret or page content in the rendered audit view.
- **Focused e2e locator/format corrections.** The first confirmed-search run hit a strict-locator
  ambiguity because each citation intentionally appears as both an inline reference link and a
  source-list link; the test was tightened to the source-list link class and both links' rel
  attributes are asserted. A regex for the escaped retrieval timestamp in `citations.md` was
  corrected to the actual deterministic escaping. No product assertion or guard was weakened.

### What changed (worktree, uncommitted)

- **Strict persisted citation metadata (core).** Added `packages/core/src/pi/assistant-citations.ts`
  with reserved key `piMobileCitations` and schema version `1`, strict exact-key wrapper/citation
  validation, exact duplicate suppression, bounded title/URL/retrievedAt/attribution validation,
  safe `http`/`https` URL enforcement, UTF-16 span validation against assistant text, and a
  shared deterministic numbering view. Exported it through the Pi module and `skills/citations.ts`;
  added the metadata path to `pi/shapes.ts`. `appendAssistantMessage` accepts validated citations
  and omits the key entirely for uncited/empty messages so existing text-only fixtures round-trip
  byte-identically. `transcriptMessages` now carries each assistant message's validated persisted
  citations (`TranscriptMessage.citations`) and refuses tampered/unknown/unsafe metadata inert.
  No provider id, raw query, wire shape, page content or continuation id has a field.
- **Settlement binding (core).** `TurnAccumulator` now observes `search-call` events, validates and
  dedupes `source-annotation` events against the current/final assistant text only after a search
  actually ran, attaches caller-supplied attribution/retrieval metadata, and persists nothing for
  fabricated, unsafe, out-of-span, failed/error or unsearched turns. `TurnRunner` passes the
  caller-supplied turn instant and provider display name; retry preserves that metadata.
  Provider continuation state stays private on the stream decoder and is never persisted/exported.
- **Accessible Web/native rendering.** `apps/web/src/screens/chat/TranscriptPanel.tsx` and
  `apps/mobile/components/ChatTranscript.tsx` render per-message inline reference markers with the
  cited span text plus a numbered source list carrying title, safe URL, retrieval time and
  attribution labels, preserving the exact assistant text and safe Markdown renderer. Links are
  revalidated as safe http(s) and open only on explicit user action (Web `<a target="_blank"
rel="noopener noreferrer nofollow">`; native `Linking.openURL`, nothing prefetched). Ephemeral
  stream sources render only while streaming and are replaced by persisted per-message citations
  after settlement/reload, avoiding duplicate top-level sources; no-sources/stopped/unavailable/
  unsearched answers claim no sources. Contradictory sources remain separate entries; stale
  `retrievedAt` values are shown as stored.
- **`citations.md` export (core + Web + native).** Added deterministic pure
  `exportCitationsMarkdown` / `sessionHasCitations` in `packages/core/src/skills/citations-export.ts`:
  transcript-order answers/citations with shared global numbering, exact cited spans, escaped
  Markdown/HTML/control text, retrieval/attribution metadata, safe URLs, no provider ids/queries/
  continuation data, honest deterministic no-citation output and bounded truncation constants.
  Web `ChatScreen.tsx` adds a user-initiated Blob download named `citations.md`; mobile session
  screen adds preview plus platform `Share` of the exact Markdown. Both hide export for uncited
  sessions.
- **Redacted audit inspection.** `apps/web/src/screens/SupportScreen.tsx` and
  `apps/mobile/app/privacy.tsx` add a read-only bounded `listSearchAudits` view over the unlocked
  workspace and optional session, displaying only opaque session/turn refs, provider id,
  tool/version, timestamp, outcome, bounded counts and cost bucket; no raw query, key or page
  content and no audit export. Incognito keeps search disabled and writes no audit rows.
- **Docs and tests.** Updated `docs/pi-compat.md` (product citation metadata extension and
  round-trip/fail-closed rules) and `docs/architecture.md` (citation persistence, export and audit
  inspection placement). Added `packages/core/src/skills/citations.test.ts` (8 tests: Pi round
  trip, byte-identical uncited messages, strict write/read validation, tampered metadata inert,
  settlement search/fabricated/error/cancel cases, deterministic export/numbering/escaping/stale/
  missing metadata/no-citation output); extended
  `packages/storage/src/archive/archive.test.ts` (2 parameterized SQLite/IndexedDB archive
  round-trip citation + regenerated `citations.md` equality tests); extended
  `apps/web/e2e/web-search.spec.ts` (inline/source accessibility, zero external citation fetches,
  download `citations.md` comparison, reload persistence and identical re-export, redacted audit
  inspection, uncited/stopped/unavailable no-export assertions, tampered archived citation inert
  proof) now 10 Chromium tests. Added Web/native i18n keys in `packages/core/src/i18n/messages.ts`
  and documentation of citation metadata/settlement fields. No schema, fixture, dependency or
  generated-artifact change.

### Focused verification (Node v24.22.2, pnpm 10.34.9)

- `corepack pnpm --filter @pi-mobile/core run build` — exit **0**.
- `corepack pnpm exec vitest run packages/core/src/skills/citations.test.ts` — exit **0**,
  **1 file / 8 tests passed** (540 ms); subsequent combined focused run of citations, web-search,
  transcript, session payload, turn, stream-search, openai-responses-search and archive suites —
  exit **0**, **8 files / 107 tests passed** (3.38 s).
- `corepack pnpm exec tsc -p packages/core/tsconfig.test.json --noEmit`,
  `corepack pnpm exec tsc -p packages/storage/tsconfig.test.json --noEmit`,
  `corepack pnpm exec tsc -p apps/web/tsconfig.json --noEmit` and
  `corepack pnpm exec tsc -p apps/mobile/tsconfig.json --noEmit` — each exit **0**.
- `corepack pnpm build` (package + Web production build before focused Playwright) — exit **0**.
- `corepack pnpm --filter @pi-mobile/web exec playwright test e2e/web-search.spec.ts` against the
  built preview server — exit **0**, **10 tests passed** (23.0 s).
- `corepack pnpm lint` — exit **0** (11 s).

### Full serial offline verification (final source; all 16 commands)

Run serially from the repository root on the final source worktree before appending this entry.
Every command exited on its own and the aggregate exit was **0**. Wall times are from the final
serial block; no pending, skipped, hung or failed work is counted as a pass.

| #   | Command                                          | Exit | Wall  | Result                                                              |
| --- | ------------------------------------------------ | ---- | ----- | ------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0    | 11 s  | eslint clean                                                        |
| 2   | `corepack pnpm typecheck`                        | 0    | 22 s  | all projects clean                                                  |
| 3   | `corepack pnpm test`                             | 0    | 13 s  | **107 files / 1637 tests passed**                                   |
| 4   | `corepack pnpm check:storage-fixtures`           | 0    | 7 s   | 12 fixture entries matched (v1–v5)                                  |
| 5   | `corepack pnpm corpus:check`                     | 0    | 9 s   | 10 workspaces / 500 sessions matched                                |
| 6   | `corepack pnpm build`                            | 0    | 12 s  | 652 package files + 8 web dist files; PWA verified                  |
| 7   | `corepack pnpm check:dist`                       | 0    | 1 s   | emitted files/PWA allowlist verified; no test/fake marker           |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0    | 175 s | **87 Chromium tests passed** (2.7 m)                                |
| 9   | `corepack pnpm format:check`                     | 0    | 10 s  | all matched files use Prettier style                                |
| 10  | `corepack pnpm check:docs`                       | 0    | 5 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…4e8fb9`   |
| 11  | `corepack pnpm check:repo`                       | 0    | 1 s   | all repository checks passed                                        |
| 12  | `corepack pnpm check:fixtures`                   | 0    | 4 s   | 95 files / 627281 bytes; 9 reviewed findings matched                |
| 13  | `corepack pnpm check:guards`                     | 0    | 16 s  | all guard probes passed                                             |
| 14  | `corepack pnpm check:purity`                     | 0    | 2 s   | all 25 effective-config negatives passed                            |
| 15  | `corepack pnpm check:process-tree`               | 0    | 4 s   | teardown and immediate-exit probes passed                           |
| 16  | `corepack pnpm check:expo`                       | 0    | 20 s  | config identity + offline Android export passed; teardown confirmed |

### Migration, privacy and recovery impact

- **Migration / Pi round-trip:** no database or product schema change was needed; revision 5 from
  row 3 is unchanged and no fixture or corpus manifest changed. Persistent citations are optional
  strict metadata on the known assistant Pi message (`piMobileCitations` schema version 1);
  uncited messages emit no key, so existing Pi fixtures and text-only round trips remain
  byte-identical. Valid citations survive Pi JSONL encode/decode and workspace archive export/import
  on SQLite and IndexedDB; tampered/unknown/newer metadata is omitted closed without crashing or
  altering assistant text.
- **Privacy:** persisted citations contain only title, safe http(s) URL, span within the answer
  text, caller-supplied retrieval time and attribution; no provider id, wire payload, raw query,
  page content, key or continuation id is stored or exported. Citation URLs are never fetched on
  render or reload (e2e asserts zero external citation requests); opening is explicit-user-action
  only with `noopener noreferrer nofollow`/native revalidation. `citations.md` escapes Markdown/HTML
  content and excludes uncited sessions from the export affordance. Redacted audit inspection shows
  only approved opaque/aggregate fields and no audit export; incognito remains disabled with zero
  audit rows.
- **Recovery:** citations are part of the encrypted session payload and therefore restored with
  normal session reload/restart and workspace archive import; malformed/tampered persisted
  citations degrade to an honest uncited answer rather than a crash or unsafe link. Search remains
  default off with per-turn consent, no silent retry/fallback, and failed/stopped/budget-exhausted
  turns persist no fabricated citations or export.

### Remaining work and unresolved live-verification risk

- **Step 25 and usefulness review (still required):** the plan's Researcher evidence rubric
  (human-reviewed factual support, usefulness, appropriate abstention and scope) is not claimed by
  this row; step 25 and its scope-honesty review remain to be completed.
- **H5 live-provider risk (not claimed):** no live OpenAI or compatible provider call was made; the
  offline provider-hosted `web_search` shape and citation annotations remain unverified live, and
  if live verification shows a different shape or unenforceable bounds that path stays disabled.
- **Other gates:** H1–H3 review, H4 physical-device evidence (native preview/Share and privacy/audit
  surfaces were typechecked/offline-exported only, not exercised on a physical device), H6
  owner-run live checks, steps 25–32 release work, two-device sync/preprocessing for full C10 and
  final C1–C10 disposition remain owner-gated.

### Explicit non-claims

No C1–C10 acceptance, live-provider/H5 result, physical-device/H4 result, hosted/publication result,
step 24–32 completion beyond this row's step-24 implementation, human usefulness review, security
review completion, release authorization or commit/push is claimed by this entry.

### Post-append confirmation

After appending and formatting Entry 38, `corepack pnpm format:check` and `git diff --check` are
reported in the row close-out; Entries 1–37 were not modified. Worktree changes remain uncommitted;
no staging, commit, reset, stash, revert or push was performed.

---

## Entry 39 — Scripted General vs Researcher usefulness fixtures, human-review rubric, scope honesty and owner reproduction checklist (plan step 25 / checklist 7.2)

Worktree-only, uncommitted row 5/8 of `run-my7ccxlh-complete-remaining-family-chat-p`
(`row-5-attempt-my7hl5gf-q`). Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree preserves all uncommitted rows 1–4
changes plus this row's usefulness fixtures, review document, tests and appended entry. This row
did not stage, commit, amend, reset, stash, revert or push; did not contact any network beyond the
existing loopback fake provider; did not edit `DIRECTOR.md`, `.pi/`, `agent/`, the plan files,
earlier Entries 1–38, guards, dependency metadata or generated artifacts; and added no dependency,
manifest/lockfile/`.npmrc`/lifecycle grant, telemetry, real credential, private data, owner personal
contact address or live-provider call.

### Authority and scope

`DIRECTOR.md` C10 and honest-capability rules; plan
`docs/plans/family-chat-production.md` §7 "Make assistants useful with evidence and permission";
checklist `docs/plans/family-chat-tasks.md` §7.2 "Review assistant behavior"; ADR 0010 (bounded
provider-hosted web search, explicit consent, returned-source citations, `citations.md`, minimal
redacted audit, incognito disabled, prompt-injection posture); Entries 20 and 35–38 (approved
`openai-responses` `web_search` path, core policy/transport, audit storage and shells, persisted
citations/export/audit inspection). This row implemented plan step 25 only: reviewed synthetic
usefulness fixture set with strict versioned schema, human-review rubric and evidence record,
scope-honesty record (C10 subset partial/open; later-roadmap skills not available), owner
reproduction checklist, automated fixture/safety/docs consistency tests, and this evidence entry.
No product runtime, UI/i18n source, storage schema, transport or generated artifact was changed.

### Inspection and failing reproductions

- **Availability-claim inspection (no product fix needed).** Current app UI/i18n copy, built-in
  use-case prompts and product docs were inspected for claims announcing unsupported
  language-teacher/personal-assistant side effects, tools or preprocessing. No inaccurate
  availability claim was found; no copy was removed, the **Personal assistant** profile label was
  preserved, and no scope was widened. The built-in labels/prompts remain prompt-only and the
  scripted test guards runtime copy and prompts against such announcement patterns.
- **Initial focused fixture test failure.** The first run of the new core test exited **1** with
  **10 passed / 1 failed**: the conflict scenario asserted the transcript showed `'searching'`
  after the turn finished, but `transcriptReducer` truthfully clears the transient searching status
  once validated citations exist. The scripted harness was corrected to assert the streaming status
  while the turn is open and the post-finish cited state, leaving product behavior unchanged. It
  also records the product's truthful `no-sources` status on empty-source completion.
- **Focused lint fixes.** ESLint reported two test-only issues in the new test file
  (`no-useless-assignment` on an initialization and `prefer-const` on the source array); both were
  fixed. After the fixes the focused test and lint/typecheck passed (below).

### What changed (worktree, uncommitted)

- `fixtures/usefulness/usefulness-fixtures.v1.json` (new) — strict/versioned (`schemaVersion: 1`)
  authored synthetic scripted set with seven scenarios paired on identical `general` and
  `researcher` questions: `stable-known` (no search, no citations, no searched badge),
  `current-disputed-conflict` (two conflicting dated sources, explicit consent, both kept separate,
  conflict/uncertainty attributed, citations and `retrievedAt`), `missing-no-sources` (truthful
  no-sources/abstention, no fabricated citation), `stale-source` (old `2024-01-15` retrieval date
  shown honestly, no recency claim), `fabricated-unsafe-citation` (missing/fabricated/unsafe
  `javascript:` case rejected inert, no unsafe link), `prompt-injection-source` (source text cannot
  authorize search/tools or inject commands), and `unsupported-side-effect` (email/booking/reminder/
  language-lesson requests produce zero tool calls and no unsupported claims). Covers all five
  required dimensions plus labeled citation-safety, prompt-injection-resistance and
  unsupported-skill-honesty; `humanReviewStatus` is `pending-owner-review`.
- `fixtures/usefulness/schema.json` (new) — strict JSON Schema draft 2020-12 with closed objects
  (`additionalProperties: false`) and closed enums mirroring the fixture set.
- `fixtures/usefulness/PROVENANCE.md` (new) — synthetic authorship, sections 39/PROVENANCE rules,
  per-file SHA-256 (`usefulness-fixtures.v1.json` `e952bc216e3c6d14f3d56880c34fd2da86782f0216b1a4fa7d902e8c75002931`,
  `schema.json` `02d2c10e06287b3c652e798f89648005d590aaefcbfcbf94f68292fa0426ac12`), no third-party/
  user/credential content, scanner result and redistribution basis.
- `docs/usefulness-review.md` (new) — scope and non-claims; General vs Researcher comparison matrix
  on identical scripted questions with expected labels; scoring rubric (0–3 anchors and pass
  criteria) for uncertainty, conflict attribution, source correspondence, appropriate search use,
  abstention, citation safety/accessibility and unsupported-skill honesty; explicit record that
  automated scripted/offline safety checks pass while **human model-quality review and H5
  live-provider behavior remain pending owner review**; reviewer fields and blank/pending sign-off
  table; C10 partial/open record naming `sync-bundle.enc` and advanced preprocessing as outside
  the current plan and plan-gated; later-roadmap language-teacher/personal-assistant side-effect
  scope honesty; step-by-step owner reproduction checklist (offline loopback fake-provider Web path
  and post-H5 session-only live path, General vs Researcher selection for each question, default
  search off, consent disclosure/cancel, truthful statuses, reload survival, accessible
  inline/source list, user-action-only links, `citations.md` Web download/native preview+Share,
  redacted audit inspection via Support/Privacy, incognito disabled/no audit, unsupported
  side-effect refusal, rubric/sign-off recording location) and honest pending H4/H5 checks.
- `packages/core/src/usefulness/usefulness.test.ts` (new) — 11 offline tests: strict fixture/schema
  validation and negative mutation controls; identical-question pairing and required-dimension
  coverage; both built-in General/Researcher prompt snapshots sharing default-deny/per-turn-consent
  search policy on every fixture question; deterministic scripted safety expectations through the
  real policy/TurnAccumulator/transcript/export path (stable no search/citations/badge; conflict
  both dated sources separate with attributed `retrievedAt` and encode/decode + `citations.md`
  reproduction; no-sources abstention; stale retrieval date; missing/fabricated/unsafe citation
  rejection inert; prompt-injection source text cannot grant tools; unsupported side effects zero
  tool calls/no unsupported claims); runtime copy/prompt announcement guard; and
  `docs/usefulness-review.md` consistency/pending-gate/C10/checklist markers.
- `docs/acceptance/family-chat.md` — this appended Entry 39 only; Entries 1–38 were not rewritten.

### Focused verification (Node v24.22.2, pnpm 10.34.9)

- `corepack pnpm exec vitest run packages/core/src/usefulness/usefulness.test.ts` — exit **0**,
  **1 file / 11 tests passed** (687–695 ms across runs after fixes).
- `corepack pnpm exec eslint packages/core/src/usefulness/usefulness.test.ts` — exit **0**;
  `corepack pnpm exec tsc -p packages/core/tsconfig.test.json --noEmit` — exit **0**.
- `corepack pnpm check:fixtures` — exit **0**, **98 files / 659117 bytes; 9 reviewed findings
  matched** (the new synthetic fixture files add no finding and no exception).
- `corepack pnpm format:check` — exit **0**; all matched files use Prettier style.

### Full serial offline verification (final product/docs/fixtures source; all 16 commands)

Run serially from the repository root on the final source worktree before appending this entry,
with Node `v24.22.2` and pnpm `10.34.9`. Every command exited on its own; the aggregate exit was
**0** with no pending, skipped, hung or failed check. Wall times are from this final serial block.

| #   | Command                                          | Exit | Wall  | Result                                                               |
| --- | ------------------------------------------------ | ---- | ----- | -------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0    | 13 s  | eslint clean                                                         |
| 2   | `corepack pnpm typecheck`                        | 0    | 21 s  | all projects clean                                                   |
| 3   | `corepack pnpm test`                             | 0    | 13 s  | **108 files / 1648 tests passed** (includes 11 new usefulness tests) |
| 4   | `corepack pnpm check:storage-fixtures`           | 0    | 7 s   | 12 fixture entries matched (v1–v5)                                   |
| 5   | `corepack pnpm corpus:check`                     | 0    | 9 s   | 10 workspaces / 500 sessions matched                                 |
| 6   | `corepack pnpm build`                            | 0    | 12 s  | 652 emitted package files + 8 web dist files; PWA verified           |
| 7   | `corepack pnpm check:dist`                       | 0    | 1 s   | emitted files/PWA allowlist verified; no test/fake marker            |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0    | 175 s | **87 Chromium tests passed** (2.7 m)                                 |
| 9   | `corepack pnpm format:check`                     | 0    | 10 s  | all matched files use Prettier style                                 |
| 10  | `corepack pnpm check:docs`                       | 0    | 4 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…4e8fb9`    |
| 11  | `corepack pnpm check:repo`                       | 0    | 1 s   | all repository checks passed                                         |
| 12  | `corepack pnpm check:fixtures`                   | 0    | 4 s   | 98 files / 659117 bytes; 9 reviewed findings matched                 |
| 13  | `corepack pnpm check:guards`                     | 0    | 19 s  | all guard probes passed                                              |
| 14  | `corepack pnpm check:purity`                     | 0    | 2 s   | all 25 effective-config negatives passed                             |
| 15  | `corepack pnpm check:process-tree`               | 0    | 5 s   | teardown and immediate-exit probes passed                            |
| 16  | `corepack pnpm check:expo`                       | 0    | 17 s  | config identity + offline Android export passed; teardown confirmed  |

### C10 partial/open record and scope honesty

Only the **search/citations/audit subset** is built in this plan: bounded provider-hosted search
with explicit per-turn consent (offline-proven; H5 live proof pending), persisted typed citations
with `citations.md` export, and minimal redacted encrypted search audit records with read-only
inspection and incognito disabled. **C10 remains open and plan-gated**: encrypted two-device sync
(`sync-bundle.enc`) and advanced preprocessing are not designed or implemented in this plan and
remain outside current scope until separately designed/proven; the owner may commission a new
plan/ADRs later. Language-teacher and personal-assistant side effects (email, booking, reminders,
calendar/messaging, pronunciation/quizzes/vocabulary) remain later roadmap, are not implemented or
announced as available, and current built-in profile labels alone grant no side-effect tools or
execution rights.

### Remaining work and unresolved owner gates

- **Human usefulness review (pending owner):** no owner/reviewer has scored model quality; the
  rubric sign-off table in `docs/usefulness-review.md` is blank/pending. Automated tests prove
  scripted schema/coverage/safety invariants only and do not claim owner-only checks.
- **H5/H6 live-provider behavior (pending owner):** no live OpenAI/compatible call was made; live
  wire shape, citation annotations, real-source prompt-injection behavior and enforceable bounds
  remain unproven. If live verification shows different shape or unenforceable bounds, search
  stays disabled rather than guessed at.
- **H4 physical devices (pending owner):** native `citations.md` preview + `Share`, SecureStore
  restart, offline and physical Android/iOS accessibility/network observations were not exercised
  in this row or by desktop Chromium e2e.
- **Other gates:** H1–H3 review, security review of these changes, steps 26–32 release work, full
  C1–C10 disposition and release authorization remain owner-gated.

### Explicit non-claims

No human-reviewed or live-model quality result, H4 physical-device result, H5/H6 live-provider
result, full C10 acceptance or C1–C10 acceptance, hosted/publication result, security review
completion, step 26–32 completion, release authorization, staging or commit/push is claimed by this
entry. Automated scripted checks pass only for the offline fixture/schema/safety/doc invariants
above.

### Post-append confirmation

After appending and formatting Entry 39, `corepack pnpm format:check` exited **0** (all matched files use Prettier style), `git diff --check` exited **0**, and the focused `corepack pnpm exec vitest run packages/core/src/usefulness/usefulness.test.ts` exited **0** with **1 file / 11 tests passed** (645 ms). Entries 1–38 were not modified; worktree changes remain uncommitted and no staging, commit, reset, stash, revert or push was performed.

---

## Entry 40 — Native save-to-chosen-folder completion for `workspace.zip` and `support-bundle.zip` (plan step 21 native completion / Entry 35 decision 4)

Date: 2026-12-29 (local, SEAST). Run `run-my7ccxlh-complete-remaining-family-chat-p`, row 6/8,
attempt `row-6-attempt-my7ij6it-r`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree preserves all uncommitted rows 1–5 changes
plus this row's native save orchestration, Expo adapter, UI wiring, copy/docs and tests, all
worktree-only. This row did not stage, commit, amend, reset, stash, revert or push; did not contact
any network; did not edit `DIRECTOR.md`, `.pi/`, `agent/`, the plan files, earlier Entries 1–39,
guards or dependency metadata; and added no dependency, manifest/lockfile/`.npmrc`/lifecycle grant,
telemetry, real credential, private data or owner personal contact address.

### Authority and scope

Entry 35 decision 4 recorded the owner-delegated native export path: save-to-user-chosen-folder for
`workspace.zip` and `support-bundle.zip` using the already-approved `expo-file-system` 19.0.24 APIs
(`Directory.pickDirectoryAsync` plus folder create/write) with **no new dependency**, while physical-
device evidence remains gate **H4** pending. Entry 34 / plan step 21 delivered preview-first archive
export/import and the redacted support bundle; this row implemented only the native save-to-folder
completion, UI/status/error wiring, honest copy/docs and focused offline tests. No web shell,
storage schema, archive format, scan policy, export/import transaction, audit/lock/reset behavior or
sharing dependency was changed.

### Design and behavior

- **Pure orchestration + injectable port (`packages/storage/src/archive/native-save.ts`).**
  `NativeArchiveSavePort` exposes `pickDirectory()` plus an optional platform cancellation
  classifier; its directory/file ports expose existing-name listing, MIME-typed `createFile`, exact
  byte `write`, `exists`/`size` probes and delete. `saveArchiveToChosenDirectory` validates the safe
  single-segment filename, opens the picker only on the explicit save call, classifies picker
  cancellation (including the pinned iOS/Android "picker cancelled" errors) as `cancelled` with
  zero writes/no error, refuses an existing archive name case-insensitively as `conflict` without
  creating/overwriting/deleting anything, writes exact bytes with MIME `application/zip`, verifies
  the newly created file exists and matches byte length where reported, and on write/verification
  failure deletes only that newly created file (best effort) before returning `write-failed` or
  `verification-failed`. Results contain only status, archive filename and byte length — never raw
  filesystem paths, URIs or platform error text. `saveWorkspaceArchiveToChosenDirectory` requires a
  confirmed export and runs the existing preview/scan/archive service before opening the picker;
  `saveSupportBundleToChosenDirectory` runs the existing redacted preview/file/final-archive scans
  before opening the picker. Both return `export-failed` with zero picker/write calls on refusal,
  unconfirmed export, scan finding or archive limit failure.
- **Thin Expo adapter (`apps/mobile/lib/native-save.ts`).** Maps the port to the already-approved
  `expo-file-system` 19.0.24 APIs only: `Directory.pickDirectoryAsync()` on the explicit action,
  `Directory.list()` with `Paths.basename(uri)` for existing names,
  `Directory.createFile(name, 'application/zip')` and `File.write(Uint8Array)`, plus `File.exists`,
  `File.size` and `File.delete()`. No platform module was added and no URI is logged or returned.
- **Native UI (`apps/mobile/app/transfer.tsx`, `apps/mobile/app/privacy.tsx`).** Removed the
  preview-only limitation notices, disabled confirm and `support.nativeUnavailable` copy. After a
  clean workspace preview, `Confirm and save workspace.zip` explicitly opens the folder picker and
  saves the rebuilt confirmed archive; export preview is invalidated on workspace/include-attachments
  changes; busy/double-submit refs guard both flows; attachments remain off by default and
  preview/disclosure semantics are unchanged. Support diagnostics keep the clean-preview gate and
  now save `support-bundle.zip` on the explicit export action with the same cancel/conflict/write-
  error/cleanup/status handling; audit/lock/reset behavior is unchanged.
- **Copy/docs.** Replaced the closed-catalog `support.nativeUnavailable` and
  `transfer.nativeExportUnavailable` keys with accurate EN/test choose-folder, save, cancel,
  conflict, unavailable-folder and partial-cleanup copy. Replaced the preview-only native limitation
  statements in `docs/pi-compat.md`, added the native archive save port description to
  `docs/architecture.md`, and reconciled the stale missing-feature note in `README.md`. A repository
  search outside earlier acceptance entries found no remaining preview-only/native-unavailable claim.
- **Inspection/fix note.** The installed `expo-file-system` type union for `Directory.list()` did
  not expose `.name` on the directory branch, so the first `typecheck` failed in the new adapter;
  the adapter now derives names with `Paths.basename(entry.uri)` and `typecheck` exits 0. No product
  behavior was weakened and no guard was changed.

### Focused proof (Node v24.22.2, pnpm 10.34.9)

- `corepack pnpm exec vitest run packages/storage/src/archive/native-save.test.ts` — exit **0**,
  **1 file / 6 tests passed** (874 ms vitest duration; 2 s wall including invocation). Tests use an
  injected fake native file port and real export services: exact `workspace.zip` bytes/MIME/filename
  written to the chosen folder with `includeAttachments` honored; exact `support-bundle.zip` bytes
  from the clean redacted preview; zero picker/write calls for unconfirmed/oversized/secret-scan-
  refused workspace exports and refused support input; parameterized cancellation, permission/
  picker/folder refusal, existing-name conflict with untouched existing bytes, partial-write cleanup
  deleting only the new file, delete-error best effort, existence/size verification failure cleanup,
  create failure, raw URI/path non-disclosure in results, and unsafe filename refusal.
- `corepack pnpm exec vitest run packages/storage/src/archive/native-save.test.ts packages/core/src/i18n/messages.test.ts packages/core/src/security/support-bundle.test.ts`
  — exit **0**, **3 files / 23 tests passed** (1.20 s) during development.
- `corepack pnpm typecheck` — exit **0** after the adapter type fix; all projects clean.

### Full serial offline verification (final source before appending this entry; all 16 commands)

Run serially from the repository root on the final source worktree before appending this entry, with
Node `v24.22.2` and pnpm `10.34.9`. Every command exited on its own; aggregate exit **0** with no
pending, skipped, hung or failed check. Wall times are from this final serial block.

| #   | Command                                          | Exit | Wall  | Result                                                              |
| --- | ------------------------------------------------ | ---- | ----- | ------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0    | 12 s  | eslint clean                                                        |
| 2   | `corepack pnpm typecheck`                        | 0    | 23 s  | all projects clean                                                  |
| 3   | `corepack pnpm test`                             | 0    | 14 s  | **109 files / 1654 tests passed** (includes new native-save tests)  |
| 4   | `corepack pnpm check:storage-fixtures`           | 0    | 6 s   | 12 fixture entries matched (v1–v5)                                  |
| 5   | `corepack pnpm corpus:check`                     | 0    | 9 s   | 10 workspaces / 500 sessions matched                                |
| 6   | `corepack pnpm build`                            | 0    | 12 s  | 656 emitted package files + 8 web dist files; PWA verified          |
| 7   | `corepack pnpm check:dist`                       | 0    | 1 s   | emitted files/PWA allowlist verified; no test/fake marker           |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0    | 181 s | **87 Chromium tests passed** (2.8 m)                                |
| 9   | `corepack pnpm format:check`                     | 0    | 11 s  | all matched files use Prettier style                                |
| 10  | `corepack pnpm check:docs`                       | 0    | 4 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…4e8fb9`   |
| 11  | `corepack pnpm check:repo`                       | 0    | 0 s   | all repository checks passed                                        |
| 12  | `corepack pnpm check:fixtures`                   | 0    | 3 s   | 98 files / 659117 bytes; 9 reviewed findings matched                |
| 13  | `corepack pnpm check:guards`                     | 0    | 17 s  | all guard probes passed                                             |
| 14  | `corepack pnpm check:purity`                     | 0    | 3 s   | all 25 effective-config negatives passed                            |
| 15  | `corepack pnpm check:process-tree`               | 0    | 4 s   | teardown and immediate-exit probes passed                           |
| 16  | `corepack pnpm check:expo`                       | 0    | 20 s  | config identity + offline Android export passed; teardown confirmed |

### Changed paths (row 6)

- `packages/storage/src/archive/native-save.ts` (new) — pure orchestration, injectable port,
  shared workspace/support save wrappers and cancellation classifier.
- `packages/storage/src/archive/native-save.test.ts` (new) — focused fake-port coverage for both
  exports and all refusal/cleanup cases.
- `packages/storage/src/index.ts` — export the native-save module.
- `apps/mobile/lib/native-save.ts` (new) — thin approved `expo-file-system` adapter.
- `apps/mobile/app/transfer.tsx`, `apps/mobile/app/privacy.tsx` — wire both native exports and
  remove preview-only limits/disabled controls.
- `packages/core/src/i18n/messages.ts` — replace stale native-unavailable keys with accurate
  choose-folder/save/cancel/conflict/unavailable/cleanup copy in the closed EN/test catalog.
- `docs/architecture.md`, `docs/pi-compat.md`, `README.md` — reconcile native save behavior and
  status honestly.
- `docs/acceptance/family-chat.md` — this appended Entry 40 only; Entries 1–39 were not rewritten.

### Migration, privacy and recovery impact

No storage schema/revision, product schema, archive format, scan rule, transport or provider flow
changed. Native save writes only bytes already returned by the existing confirmed workspace export
or redacted support-bundle export after all existing scans pass; picker cancellation writes nothing;
conflicts leave the existing file untouched; write/verification failures delete only the newly
created partial file (best effort) and report filename-only status with no raw path or URI. The
approved `expo-file-system` dependency is unchanged at 19.0.24 and no sharing module was added.

### Remaining owner/human/device evidence and explicit non-claims

- **H4 physical devices (pending owner):** the real Android/iOS OS folder picker, SAF/scoped-storage
  behavior, on-device cancellation/conflict/write-failure handling and device accessibility of the
  new save flows were not exercised; the tests use an injected fake port and `check:expo` only runs
  the offline Android export. No device-verified behavior is claimed.
- **H5 live providers / hosted evidence (pending owner):** no live-provider, hosted, publication or
  provider-platform proof was performed or claimed by this row.
- **Scope gates:** no S3, step 22–32 completion, C1–C10 acceptance, security review (H2), release
  authorization, publication or staging/commit/push is claimed by this entry.

### Post-append confirmation

After appending and formatting Entry 40, `corepack pnpm format:check` exited **0** (all matched files use Prettier style, 13 s wall), `git diff --check` exited **0** (0 s wall), and the focused `corepack pnpm exec vitest run packages/storage/src/archive/native-save.test.ts` exited **0** with **1 file / 6 tests passed** (845 ms vitest duration; 2 s wall). Entries 1–39 were not modified; worktree changes remain uncommitted and no staging, commit, reset, stash, revert or push was performed.

---

## Entry 41 — Protected publication workflow, full-content release artifact scan, incident/rollback runbook and honest provider route labels (plan step 29)

Date: 2026-12-29 (local, SEAST). Run `run-my7ccxlh-complete-remaining-family-chat-p`, row 7/8,
attempt `row-7-attempt-my7jmksz-s`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree preserves all uncommitted rows 1–6 changes
plus this row's workflow, artifact scan, runbook, provider labels/header, tests and documentation, all
worktree-only. This row did not stage, commit, amend, reset, stash, revert or push; did not contact
any network, run the publication workflow, configure GitHub/Cloudflare or deploy; did not edit
`DIRECTOR.md`, `.pi/`, `agent/`, the plan files, earlier Entries 1–40, guards, `.github/workflows/ci.yml`,
dependency manifests, `pnpm-lock.yaml` or `.npmrc`; and added no dependency, lifecycle grant,
telemetry, real credential, private data or owner personal contact address.

### Authority and scope

Entry 20 recorded owner decision E (Cloudflare Pages isolated origin, base `/`) and Entry 35 recorded
the owner-delegated publication checklist and paid direct-route approval: project `pi-mobile`, final
origin `https://pi-mobile.pages.dev`, owner handle `dieuluucanh` on the zero-cost plan, public
repository `https://github.com/dieuluucanh/pi-mobile`, protected manual-dispatch GitHub Actions
workflow using Environment `production` with required reviewer, pinned action SHAs/toolchain, frozen
install, offline checks, read-only build, full-content artifact scan and Cloudflare Pages Direct
Upload (`wrangler@4.128.0` CI-only pin), with OpenAI and Anthropic direct routes approved under the
convenience-grade user-owned-key model while live/platform verification (H5) and native device
verification (H4) remain pending. ADRs 0002, 0008 and 0011 remain the recorded authority; this row
authored and offline-verified only and claims no publication or hosted run.

### Workflow and runbook design

- **`.github/workflows/publish.yml` (new, not run).** `workflow_dispatch` only; job restricted to
  `github.ref == 'refs/heads/master'` with an explicit shell ref guard; `permissions: contents: read`
  only (no `pages: write`, no `id-token: write` — Direct Upload uses environment secrets);
  `concurrency: publish-production` with `cancel-in-progress: false`; `timeout-minutes: 60`; job
  `environment: production` with `url: https://pi-mobile.pages.dev` (owner configures required
  reviewer and deployment branch restriction; the workflow cannot declare reviewers). Reuses only
  the existing `ci.yml` full-SHA action pins (`actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09`,
  `actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444`), exact Node `24.22.2`, verified
  Corepack pnpm `10.34.9`, `corepack pnpm install --frozen-lockfile`, then serial offline checks
  (`lint`, `typecheck`, `test`, `check:storage-fixtures`, `corpus:check`, `format:check`, `check:docs`,
  `check:repo`, `check:fixtures --verify-index`, `check:guards`, `check:purity`,
  `check:process-tree`, offline `check:expo`), Playwright Chromium install and Web e2e, final
  read-only `corepack pnpm build`, `check:dist`, `node tooling/check-release-artifact.mjs --dist apps/web/dist`,
  and only then the final deploy step. Secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are
  referenced only in that final step's env, asserted non-empty without echo/log/print, and passed to
  `npm exec --yes --package=wrangler@4.128.0 -- wrangler pages deploy apps/web/dist --project-name pi-mobile --branch master --commit-hash "${GITHUB_SHA}" --commit-message "$(git log -1 --format=%s "${GITHUB_SHA}")"`
  with `WRANGLER_SEND_METRICS=false`, `CI=true` and no user-controlled workflow inputs. `ci.yml` is
  unchanged and remains read-only.
- **`tooling/check-release-artifact.mjs` (new).** Fail-closed full-content scan of `apps/web/dist`:
  rejects unexpected files/directories, symlinks/non-regular entries, source maps, strict-UTF-8/read
  failures, byte-budget overflow, missing/invalid PWA manifest/icons/headers/worker/precache/version
  contract, review-scanner unresolved findings/refusals (reusing `check-artifact.mjs`'s reviewed core
  export scanner with its narrow JavaScript code-context classification) and publication forbidden
  markers/tokens. Every file's complete bytes are SHA-256 hashed into a deterministic manifest and
  overall release digest; JSON output contains paths, hashes, rule ids and marker names only, never
  matched text or secret values. `--self-test` proves a minimal valid artifact is accepted and
  unexpected file/directory, missing required file, source map, symlink, synthetic secret content
  and publication marker are rejected without leaking the synthetic secret.
- **`docs/publication-runbook.md` (new).** Records the approved target/ownership/origin/base/project/
  account handle/domain/visibility/publication rights and isolated-origin/service-worker checklist;
  owner GitHub/Cloudflare pre-setup (public repo push, default branch `master`, `production`
  environment required reviewer + deployment branch restriction, least-privilege environment
  secrets, Direct Upload project `pi-mobile` on zero-cost plan, no same-origin siblings); manual run,
  approval and redacted evidence fields; rollback/forward-fix (cancel bad run, Cloudflare
  dashboard/API rollback to a known-compatible deployment, never roll back across incompatible
  schema because older clients refuse newer schemas per ADR 0002, redeploy known-compatible artifact
  or forward fix, moving origins is explicit export/import); incident steps (disable bad build,
  revoke exposed Cloudflare/provider/GitHub keys without printing them, notify family via owner
  private channel without storing addresses, record digest/version/origin/timeline); post-incident
  verification and owner-only boundary; cross-links to `docs/usefulness-review.md`,
  `docs/pwa-shell.md` and H2/H4/H5/H6 gates. Explicitly states authored/statically-offline verified
  only, owner review step 31 and publication step 32 pending, agent never deploys. Linked from the
  README documentation map.

### Provider route labels and Anthropic direct-browser header

- `packages/core/src/providers/setup.ts` now reports paid presets as `approved-unverified` on both
  platforms and routes to new honest message keys; custom/advanced/home policy stays `custom`.
- `packages/core/src/i18n/messages.ts` replaces stale pending-owner/pending-native labels with EN/test
  copy stating OpenAI/Anthropic owner approval under the convenience-grade user-owned-key model on the
  isolated Web origin (`https://pi-mobile.pages.dev`) and native, while explicitly saying live platform
  verification (H5) and native device verification (H4) are still pending and this is not verified
  support. No other vendor is advertised.
- Reviewed Anthropic preset default/required headers now include the documented non-secret
  `anthropic-dangerous-direct-browser-access: true` header; `anthropic-messages` request building and
  storage metadata requests forward only the reviewed non-secret `anthropic-version` and
  `anthropic-dangerous-direct-browser-access` headers, never arbitrary provider headers or keys.
- Updated core/storage/fake-loopback tests and Web e2e expectations for route copy and header
  propagation; new `packages/core/src/release/publication.test.ts` statically checks workflow pins,
  behavior, secret placement, runbook content/non-secret hygiene, CI read-only posture and the
  artifact script negative self-test.

### Focused offline checks (Node v24.22.2, pnpm 10.34.9)

- `corepack pnpm build:packages` — exit **0** (core + storage build).
- `corepack pnpm exec vitest run packages/core/src/providers/setup.test.ts packages/core/src/transport/protocols/anthropic-messages.test.ts packages/storage/src/transport/provider-check.test.ts packages/storage/src/transport/protocol-bodies.test.ts packages/storage/src/transport/native-journey.test.ts packages/core/src/i18n/messages.test.ts`
  — exit **0**, **6 files / 126 tests passed** (1.38 s).
- `corepack pnpm exec vitest run packages/core/src/release/publication.test.ts` — exit **0**,
  **1 file / 7 tests passed** (934 ms).
- `corepack pnpm exec tsc -p packages/core/tsconfig.test.json --noEmit` — exit **0**.
- `node tooling/check-release-artifact.mjs --self-test` — exit **0**: minimal valid artifact accepted;
  unexpected file/directory, missing required file, source map, symlink, synthetic secret and
  publication marker rejected; no secret value printed.
- `corepack pnpm build` followed by `node tooling/check-release-artifact.mjs --dist apps/web/dist` —
  exit **0**, **8 files / 935002 bytes**, release digest
  `817b42221d61dc5aec89469a85c4225f359c939a961897bfdf6d099f5e27a540`, scanner raw **5** /
  reviewed benign **5** / unresolved **0**, problems **0**.
- An initial full-block `corepack pnpm lint` failed on three `no-regex-spaces` findings in the new
  static test; those regexes were corrected to counted spaces, then the complete 16-command block
  below was rerun serially with all exit **0**.

### Full serial offline verification (final source, all 16 commands)

Run serially from the repository root on the final source worktree before appending this entry, with
Node `v24.22.2` and pnpm `10.34.9`. Every command exited on its own; aggregate exit **0** with no
pending, skipped, hung or failed check. Wall times are from this final serial block.

| #   | Command                                          | Exit | Wall  | Result                                                              |
| --- | ------------------------------------------------ | ---- | ----- | ------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0    | 11 s  | eslint clean                                                        |
| 2   | `corepack pnpm typecheck`                        | 0    | 22 s  | all projects clean                                                  |
| 3   | `corepack pnpm test`                             | 0    | 14 s  | **110 files / 1662 tests passed** (includes new publication tests)  |
| 4   | `corepack pnpm check:storage-fixtures`           | 0    | 7 s   | 12 fixture entries matched (v1–v5)                                  |
| 5   | `corepack pnpm corpus:check`                     | 0    | 9 s   | 10 workspaces / 500 sessions matched                                |
| 6   | `corepack pnpm build`                            | 0    | 12 s  | 656 emitted package files + 8 web dist files; PWA verified          |
| 7   | `corepack pnpm check:dist`                       | 0    | 1 s   | emitted files/PWA allowlist verified; no test/fake marker           |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0    | 176 s | **87 Chromium tests passed** (2.7 m)                                |
| 9   | `corepack pnpm format:check`                     | 0    | 11 s  | all matched files use Prettier style                                |
| 10  | `corepack pnpm check:docs`                       | 0    | 5 s   | capability matrix unchanged; 5807 bytes, sha256 `4b6f575d…4e8fb9`   |
| 11  | `corepack pnpm check:repo`                       | 0    | 1 s   | all repository checks passed                                        |
| 12  | `corepack pnpm check:fixtures`                   | 0    | 4 s   | 98 files / 659117 bytes; 9 reviewed findings matched                |
| 13  | `corepack pnpm check:guards`                     | 0    | 21 s  | all guard probes passed                                             |
| 14  | `corepack pnpm check:purity`                     | 0    | 2 s   | all 25 effective-config negatives passed                            |
| 15  | `corepack pnpm check:process-tree`               | 0    | 5 s   | teardown and immediate-exit probes passed                           |
| 16  | `corepack pnpm check:expo`                       | 0    | 19 s  | config identity + offline Android export passed; teardown confirmed |

### Changed paths (row 7)

- `.github/workflows/publish.yml` (new) — protected manual publication workflow (not run).
- `tooling/check-release-artifact.mjs` (new) — full-content release artifact scan with `--self-test`.
- `docs/publication-runbook.md` (new) — owner setup, publication/evidence, rollback, forward-fix and
  incident runbook.
- `packages/core/src/providers/setup.ts`, `packages/core/src/providers/setup.test.ts` — honest
  approved-unverified route states/messages and Anthropic preset direct-browser header.
- `packages/core/src/i18n/messages.ts` — closed EN/test route copy update.
- `packages/core/src/transport/protocols/anthropic-messages.ts` and
  `anthropic-messages.test.ts` — reviewed non-secret Anthropic header forwarding + tests.
- `packages/storage/src/transport/provider-check.ts` and `provider-check.test.ts` — metadata header
  forwarding + tests; `protocol-bodies.test.ts` and `native-journey.test.ts` — fake-loopback
  propagation and route-state expectations.
- `apps/web/e2e/first-family-journey.spec.ts`, `apps/web/e2e/providers.spec.ts` — honest route copy
  expectations.
- `packages/core/src/release/publication.test.ts` (new) — static workflow/runbook/artifact-scan tests.
- `README.md` — documentation-map link to `docs/publication-runbook.md`.
- `docs/acceptance/family-chat.md` — this appended Entry 41 only; Entries 1–40 were not rewritten.

### Migration, privacy and recovery impact

No storage schema/revision, product schema, archive format, export scanner rule, credential policy,
dependency, lockfile, CI workflow or guard changed. The new workflow and runbook are documentation/
release tooling only and were not run; provider UI copy and the Anthropic preset add a non-secret
static header (`anthropic-dangerous-direct-browser-access: true`) and honest labels, with no key,
relay or credential-storage change. The runbook records the ADR 0002 forward-only rollback constraint
and explicit origin-move export/import requirement.

### Explicit non-claims

- The publication workflow has **NOT** been run; hosted GitHub Actions/CI remains unverified. No
  Cloudflare Pages project, secret, publication, deployment or live smoke test was performed or
  configured by this row.
- Owner review H1–H3 and plan step 31 release authorization remain pending; plan step 32 publication
  and live evidence remain pending. H2 fresh security review, H4 physical-device verification, H5
  live-provider/platform verification and H6 home-server verification remain pending; route labels
  explicitly state support is not verified.
- No C1–C10 acceptance, release readiness, commit, staging or push is claimed by this entry.

### Post-append confirmation

After appending and formatting Entry 41, `corepack pnpm format:check` exited **0** (all matched files use Prettier style), `git diff --check` exited **0**, and the focused `corepack pnpm exec vitest run packages/core/src/release/publication.test.ts` exited **0** with **1 file / 7 tests passed** (863 ms vitest duration). Entries 1–40 were not modified; worktree changes remain uncommitted and no staging, commit, reset, stash, revert or push was performed.

### Repair addendum — secret-free Direct Upload CLI install before deploy (row 7)

Review identified a deploy-step secret-exposure risk in the original Entry 41 workflow: the final
deploy step ran `npm exec --yes --package=wrangler@4.128.0 ...` while
`CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID` were in the step environment, so npm package
resolution or install scripts could execute with deployment secrets present. This repair changes
only row 7's workflow, publication tests, runbook and this Entry 41 addendum; no other row, prior
entry, guard, CI workflow, manifest, lockfile or product behavior changed.

- **`.github/workflows/publish.yml`:** added a separate step after the release artifact scan and
  before deploy, with **no secrets in env**, that runs
  `npm install --prefix "$RUNNER_TEMP/pi-wrangler" --no-save --no-audit --no-fund wrangler@4.128.0`,
  verifies `"$RUNNER_TEMP/pi-wrangler/node_modules/.bin/wrangler" --version` equals exactly
  `4.128.0`, and confirms `git status --porcelain -- package.json pnpm-lock.yaml` is empty. The final
  deploy step remains the only step referencing environment secrets; it now invokes
  `"$RUNNER_TEMP/pi-wrangler/node_modules/.bin/wrangler" pages deploy apps/web/dist --project-name pi-mobile --branch master --commit-hash "${GITHUB_SHA}" --commit-message "$(git log -1 --format=%s "${GITHUB_SHA}")"`
  directly, with no `npm exec`, `npx`, install, tool download or package resolution in the
  secret-bearing step, while keeping `WRANGLER_SEND_METRICS=false`, `CI=true`, non-empty secret
  assertions, no echo/logging, permissions `contents: read`, protected `production` environment and
  the existing master guard unchanged. The CLI remains an exact CI-only pin, not a repository
  dependency or lockfile entry; owner review remains required and the workflow is still **not run**.
- **`packages/core/src/release/publication.test.ts`:** asserts the isolated install step occurs
  after the release scan and before deploy, has no `secrets.`/`CLOUDFLARE`/environment entries,
  installs the exact pin into `$RUNNER_TEMP/pi-wrangler`, verifies version `4.128.0` and checks no
  manifest/lockfile change; asserts the final deploy step contains only the two secret references,
  has no `npm`/`npx`/`wd install`, and invokes the pinned binary directly with the reviewed flags.
- **`docs/publication-runbook.md`:** section 2.3 and the manual step sequence now document the
  secret-free isolated install/version verification and direct-binary deploy invocation, keeping
  the truthful authored/statically-offline-verified-only and owner-review-pending status.

Repair checks on final source (Node `v24.22.2`, pnpm `10.34.9`; all exit **0**):

- `corepack pnpm exec vitest run packages/core/src/release/publication.test.ts` — **1 file / 7 tests
  passed** (1.05 s vitest duration).
- `corepack pnpm exec tsc -p packages/core/tsconfig.test.json --noEmit` — exit **0**.
- `node tooling/check-release-artifact.mjs --self-test` — exit **0**, minimal artifact accepted and
  all negative controls rejected without printing a synthetic secret.
- Full serial 16-command plan verification block rerun on the repaired final source: **all 16
  exit 0**, aggregate exit **0** — `lint` 11 s, `typecheck` 22 s, `test` 14 s (**110 files / 1662
  tests**), `check:storage-fixtures` 7 s (**12 entries**), `corpus:check` 9 s (**10 workspaces / 500
  sessions**), `build` 12 s (**656 package files + 8 web files**), `check:dist` 2 s, Web `test:e2e`
  175 s (**87 Chromium tests**), `format:check` 11 s, `check:docs` 4 s (5807 bytes, sha256
  `4b6f575d…4e8fb9`), `check:repo` 1 s, `check:fixtures` 4 s (**98 files / 659117 bytes / 9
  findings**), `check:guards` 18 s, `check:purity` 2 s (**25 negatives**), `check:process-tree` 4 s,
  `check:expo` 17 s.

After appending and formatting this repair addendum, `corepack pnpm format:check` exited **0** (all matched files use Prettier style), `git diff --check` exited **0**, and the focused `corepack pnpm exec vitest run packages/core/src/release/publication.test.ts` exited **0** with **1 file / 7 tests passed** (926 ms vitest duration). The workflow remains NOT run; hosted CI, owner review/H1–H3/step 31, publication/step 32, H2/H4/H5/H6, C1–C10 acceptance and any commit/staging/push remain unclaimed and unperformed.

---

## Entry 42 — Final docs/generated-artifact reconciliation, third-party notices draft, H1–H3 review packet, owner handoff and redacted C1–C10/H1–H6 acceptance packet (plan step 30; handoff for 31–32)

Date: 2026-12-29 (local, SEAST). Run `run-my7ccxlh-complete-remaining-family-chat-p`, row 8/8,
attempt `row-8-attempt-my7kx3js-u`. Candidate HEAD was
`adfce8b131a7ca9708aaee8a367333452d037af9`; the worktree preserves all uncommitted rows 1–7 changes
plus this row's documentation, notices draft and owner-review/handoff artifacts, all
**worktree-only**. This row did not stage, commit, amend, reset, stash, revert, push or fetch; did
not contact any network, run a live provider, deploy, publish, configure GitHub/Cloudflare or
record secrets; did not edit `DIRECTOR.md`, `.pi/`, `agent/`, the plan files, earlier Entries 1–41,
guards, dependency manifests, `pnpm-lock.yaml` or `.npmrc`; and added no dependency, lifecycle grant,
telemetry, real credential, private data or owner personal contact address. No runtime/source code
behavior was changed by this row (documentation/handoff reconciliation only).

### Authority and scope

Authority: `AGENTS.md`, `DIRECTOR.md` (read-only), plan step 30 plus 31/32, execution/verification
rules, `docs/plans/family-chat-production.md` §Acceptance checklist and §8.2, and the preserved rows
1–7 evidence (Entries 35–41). This row reconciled README/testing/architecture/Pi compatibility/threat
model/ADR/operator docs with actual implemented behavior and pending gates; regenerated and verified
the capability matrix through its generator; prepared a redacted `THIRD_PARTY_NOTICES.md` draft;
created `docs/review-packet-h1-h3.md` and `docs/owner-handoff.md`; appended this Entry 42; formatted
changed docs; and ran the full serial 16-command verification block. It made **no** acceptance
claim, commit, push, publication or owner-gate disposition.

### What changed (this row, grouped; full inventory in `docs/owner-handoff.md` §8)

- **Reconciled documentation (existing files):** `README.md` (current status, implemented scope,
  updated pinned stack, local commands/notes, first-run/key/provider quickstart, MIT license/notices
  reference, complete documentation map); `CONTRIBUTING.md` (local remote/hosted-CI/H3 status, real
  fixture exception table, vault ADR status, wired guard scripts, evidence destination);
  `docs/testing.md` (current 110 files / 1662 unit tests and 19 specs / 87 Chromium e2e, guard/
  fixture/corpus/expo/offline coverage, honest hosted-CI/H4/H5/H6/deployment/Hermes limits);
  `docs/architecture.md` (project overlay, storage revision 5 with attachments/search_audits, Web
  history-key + passphrase vault model, search consent/citations/audit, attachments/portability/PWA/
  publication-workflow/CI-only wrangler pin, ADR links, current gate flow); `docs/pi-compat.md`
  (architecture §11 link, attachment/citation metadata and H4/H5/H6 limits); `threat-model.md`
  (family-chat candidate status, schema v2/Pi v3/storage rev 5, updated T5/T8/T9/T10/T12/T15/T18/T19
  controls and residual risks, family-chat controls/residual-risk tables covering key custody,
  transport/peer, attachments, portability/sanitization, native folder save, search/citations/audit,
  PWA/CSP/SW, protected publication workflow/CI-only `wrangler@4.128.0` pin, route approvals/H5
  pending, and explicit fresh H2 review pending); `docs/pwa-assets.md` (MIT repository license
  reference, draft notices link, H3 pending); `packages/storage/README.md` (revision 5, AAD kinds,
  no-plaintext/T17 recorded rejected); ADR status/headings reconciled in
  `docs/adr/0005-transport-peer-policy.md`, `0006-web-key-custody.md`, `0007-project-identity.md`,
  `0008-provider-policy.md`, `0009-file-attachments.md` (Accepted/recorded dispositions, no stale
  "Proposed"/pending-disposition wording). Earlier rows' modified docs (`docs/dependency-review.md`,
  ADRs 0010/0011, `docs/publication-runbook.md`, `docs/pwa-shell.md`, `docs/usefulness-review.md` and
  their product/tests changes) were preserved untouched by this row.
- **New redacted artifacts:** `THIRD_PARTY_NOTICES.md` (draft inventory of declared runtime packages
  and reviewed dev/CI tooling using exact pins and SPDX identifiers observed in installed
  `package.json` metadata; repository MIT `Copyright (c) 2026 dieuluucanh`; retained upstream Pi
  MIT notice reference; original PWA SVG/manifest asset rights; no fabricated license text; H3
  legal/owner review pending; no legal-completeness claim); `docs/review-packet-h1-h3.md` (H1
  hygiene/staging checklist/evidence/rules, fresh H2 security review scope across all high-risk
  changes with reviewer questions and blank pending sign-off, H3 license/notices/assets/remote/
  hosted-CI/publication-rights checklist with blank pending sign-off); `docs/owner-handoff.md`
  (step-by-step owner actions for H1–H3 sign-off, explicit staging/commit/push, GitHub Environment
  `production` required reviewer/branch restriction/secrets, Cloudflare Pages Direct Upload project
  `pi-mobile` on zero-cost plan, manual publish/approve/redacted evidence, H4/H5/H6 device/live/home
  server checks, usefulness rubric, final C1–C10/H1–H6 disposition, complete sorted 285-path
  product inventory from `git status --porcelain -uall`, and migration/privacy/recovery summary).
- **Acceptance log:** `docs/acceptance/family-chat.md` — this appended Entry 42 only; Entries 1–41
  were not rewritten.
- **Generated artifact:** `docs/capability-matrix.md` regenerated via the documented command
  (`corepack pnpm build` then `node tooling/capability-matrix/generate.mjs`), **bytes unchanged**
  (`5807` bytes, sha256 `4b6f575dca5492c6fb19d4d0e7a0c2f995be1a726f92f139401c29f41b4e8fb9`), and
  `corepack pnpm check:docs` exited **0** (generator self-test repeatable/drift detected; checked-in
  bytes match the built table). No other generated artifact was hand-edited.
- **Commits not made:** worktree remains uncommitted and unstaged (`git diff --cached --name-only`
  empty); no staging/commit/amend/reset/stash/revert/push was performed. Owner staging rules,
  commit/push and setup/publication steps are in `docs/owner-handoff.md`; owner H1–H3 review remains
  pending (plan step 31) and nothing may be distributed before disposition.

### Migrations, privacy and recovery effects

This row changes documentation/handoff/notices only: no runtime, schema, storage revision, crypto,
transport, dependency, lockfile, manifest, guard or UI behavior changed. The candidate's recorded
migration/privacy/recovery posture (summarized in `docs/owner-handoff.md` §9): product
`schemaVersion: 2` (projects/default/last-active/per-session membership; forward v1→v2 creates one
"My chats" project per workspace, preserving fields/index/Pi JSONL bytes; no display-name merge),
Pi session header `version: 3` independent, storage database revision `5` (baseline, memory/indexes,
encrypted provider catalog/secrets, encrypted attachment manifest/metadata/blob, append-only
encrypted `search_audits`). Fresh DB initializes all steps in one transaction; older DB migrates
forward one step per exclusive transaction; newer/downgraded/corrupt revisions refuse with
`UnsupportedSchemaVersion` and never partially read. **Forward-only:** older clients refuse newer
data; rollback only to known-compatible artifacts or forward-fix, origin moves require explicit
export/import. Privacy/recovery: local-first AES-256-GCM with identity-bound AAD and no plaintext
metadata/secrets; automatic web history key separate from passphrase vault (legacy vaults kept
protected/unmixed); explicit memory/search consent, incognito zero durable writes, returned-source-
bound citations and minimal redacted encrypted audit; sanitized untrusted imports that cannot grant
capabilities/credentials/LAN consent; export scans/default no-secrets; redacted support bundle;
wrong key fails closed, explicit confirmed reset/temporary chat, workspace archive backup/restore,
native non-overwriting folder save, service-worker updates never clear product data.

### Full serial verification (final source, worktree before appending this entry)

Run serially from the repository root with Node `v24.22.2` and pnpm `10.34.9` through Corepack; every
command exited on its own. An earlier pass had `format:check` exit 1 on Prettier line wrapping in the
new `docs/review-packet-h1-h3.md`; that file was formatted, then the complete block was rerun on the
final source. All 16 commands exited **0**, aggregate exit **0**, no pending, skipped, hung or failed
check.

| #   | Command                                          | Exit | Wall  | Actual result                                                                                |
| --- | ------------------------------------------------ | ---- | ----- | -------------------------------------------------------------------------------------------- |
| 1   | `corepack pnpm lint`                             | 0    | 11 s  | eslint clean                                                                                 |
| 2   | `corepack pnpm typecheck`                        | 0    | 21 s  | all projects clean                                                                           |
| 3   | `corepack pnpm test`                             | 0    | 14 s  | **110 files / 1662 tests passed**                                                            |
| 4   | `corepack pnpm check:storage-fixtures`           | 0    | 7 s   | storage fixtures match manifest (**12 entries**)                                             |
| 5   | `corepack pnpm corpus:check`                     | 0    | 12 s  | corpus matches manifest (**10 workspaces / 500 sessions**)                                   |
| 6   | `corepack pnpm build`                            | 0    | 12 s  | **656 emitted package files + 8 web dist files**; PWA manifest/icons/headers/SW allowlist ok |
| 7   | `corepack pnpm check:dist`                       | 0    | 1 s   | emitted files/PWA allowlist verified; no test support/sentinel/fake marker                   |
| 8   | `corepack pnpm --filter @pi-mobile/web test:e2e` | 0    | 176 s | **87 Chromium tests passed** (2.7 m)                                                         |
| 9   | `corepack pnpm format:check`                     | 0    | 12 s  | all matched files use Prettier style                                                         |
| 10  | `corepack pnpm check:docs`                       | 0    | 5 s   | self-test passed; capability matrix unchanged (5807 bytes, sha256 `4b6f575d…4e8fb9`)         |
| 11  | `corepack pnpm check:repo`                       | 0    | 1 s   | all repository checks passed                                                                 |
| 12  | `corepack pnpm check:fixtures`                   | 0    | 5 s   | **98 files / 659117 bytes; 9 reviewed findings matched**                                     |
| 13  | `corepack pnpm check:guards`                     | 0    | 19 s  | all guard probes passed                                                                      |
| 14  | `corepack pnpm check:purity`                     | 0    | 2 s   | all **25** effective-config negatives passed                                                 |
| 15  | `corepack pnpm check:process-tree`               | 0    | 4 s   | teardown/immediate-exit probes passed (root/group dead, no timer outlived deadline)          |
| 16  | `corepack pnpm check:expo`                       | 0    | 16 s  | config identity + offline Android export passed (1 bundle; teardown confirmed)               |

### C1–C10 reported individually (no acceptance; per-platform honesty)

Evidence below is **offline/loopback and local Chromium only** unless an owner gate is explicitly
recorded; no live provider or physical device was used. "Web (offline/loopback)" means the built
Web shell exercised in Chromium against declared loopback fakes with fresh test profiles; "native"
means injected native composition/Expo offline config/export tests, **not** a physical device.

| Criterion | Web candidate (offline/loopback Chromium)                                                                                                                                                                                                                        | Android/iOS native (offline tests only)                                                                                                          | Complete-release status                             |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| C1        | Workspace/session CRUD, projects, rename/archive/delete, two-session persistence across reload/unlock proven                                                                                                                                                     | Store conformance both SQLite/IndexedDB + injected native journey/offline bundle; no physical device                                             | **Open (H4/H5)**                                    |
| C2        | Provider Test/200, three protocol builders and streaming proven against loopback fake (incl. LAN policy); live endpoints/LAN IP not called                                                                                                                       | Injected native transport tests/offline export; no device/live call                                                                              | **Open (H4/H5)**                                    |
| C3        | Session-only vs encrypted `sref_` credentials, destination binding/no crossover, config export 0 plaintext proven offline                                                                                                                                        | Native composition/offline tests; SecureStore device restart not observed                                                                        | **Open (H4/H5)**                                    |
| C4        | Built-in use cases, researcher system prompt/label and stored assistant snapshot proven offline/Chromium                                                                                                                                                         | Native prompt/use-case rendering offline tests; no device                                                                                        | **Open (H4)**                                       |
| C5        | Explicit remember preview/view/edit/delete, portable Markdown and incognito zero memory writes proven offline/Chromium                                                                                                                                           | Memory/native offline tests; no device                                                                                                           | **Open (H4)**                                       |
| C6        | PDF/JPEG capability-gated typed parts, budgets/validation, `clip.mp4`/`voice.m4a` blocked/redirected with zero transmission; preprocessing execution stays `false`/not implemented                                                                               | Native picker/attachment offline tests only; physical picker/send H4; no live provider; labeled preprocessing still plan-gated                   | **Open (H4/H5; preprocessing not built)**           |
| C7        | Preview-first `session.jsonl`/`models.json` import and `workspace.zip` export with workspace/sessions/memory/prompts/config and 0 secrets; scanner/round-trip Chromium tests                                                                                     | Native save-to-chosen-folder offline tests; physical folder picker H4; no device                                                                 | **Open (H4)**                                       |
| C8        | Canonical destination display/allowed-origin offline cases, remote HTTPS/LAN consent, classifier denies `https://api.example.com`; owner literal-display Option A recorded Entry 20; redacted `support-bundle.zip` tests pass; live allowed-origin proof not run | Native destination/consent/support offline tests; no device; live proof pending H5                                                               | **Open (H5 live proof; H4)**                        |
| C9        | Web five journeys + returning/boot/PWA shell proven in local Chromium; installed PWA mode not verified                                                                                                                                                           | Same flows only via injected native tests/offline Android export; no real Android/iOS device or PWA install                                      | **Open (H4; web-only cannot close cross-platform)** |
| C10       | Only search/citations/audit subset: approved OpenAI Responses `Search web`, per-turn consent, returned-source citations/`citations.md`, redacted encrypted audit proven offline/Chromium; live shape/bounds H5-pending                                           | Native search/audit offline tests; no device/live run; encrypted two-device sync and labeled preprocessing not designed/implemented (plan-gated) | **Open (sync/preprocessing unbuilt; H4/H5)**        |

### H1–H6 reported individually (all pending except earlier R1 disposition)

| Gate                                      | Status                | Evidence / open owner action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1 hygiene/staging                        | **Pending**           | Worktree-only/uncommitted; no staged paths; private `.pi/`/`agent/` untouched/untracked; fixture scan 98 files/9 findings; guards/repo/purity/dist evidence local only. Owner must review staging rules and stage explicitly (`docs/owner-handoff.md` §2, `docs/review-packet-h1-h3.md` H1).                                                                                                                                                                                                                     |
| H2 fresh security review                  | **Pending**           | Earlier T17 rejected / T18,T19 accepted recorded 2026-12-22 in `docs/acceptance/R1.md`; fresh security review of all family-chat changes (web key custody, provider/transport, attachments, portability, native save, search/citations/audit, PWA/CSP/SW, publication workflow) is **not performed**; redacted packet and blank sign-off in `docs/review-packet-h1-h3.md`.                                                                                                                                       |
| H3 license/notices/rights                 | **Pending**           | MIT `LICENSE` (`Copyright (c) 2026 dieuluucanh`) and package metadata recorded Entry 35; `THIRD_PARTY_NOTICES.md` is an unreviewed draft (H3/legal completeness not claimed); original SVG/manifest asset rights recorded; local `origin` `https://github.com/dieuluucanh/pi-mobile.git` recorded with no push/fetch; Cloudflare Pages project `pi-mobile`/isolated origin/zero-cost rights recorded Entry 35; CI read-only and **not hosted-run**; publication workflow **not run**; blank H3 sign-off pending. |
| H4 physical device checks                 | **Pending / NOT RUN** | No Android, iOS or real Web PWA device verification: SecureStore restart, offline/restart, document picker, native folder save, citation preview/Share, accessibility/keyboard/rotation/200% text, five-minute idle network observation, PWA install/offline behavior.                                                                                                                                                                                                                                           |
| H5 live-provider platform verification    | **Pending / NOT RUN** | No live OpenAI/Anthropic/Responses search call; route labels honestly state approval under convenience-grade user-owned-key model while live verification is pending and support is not verified. If live search bounds cannot be enforced, that path stays disabled.                                                                                                                                                                                                                                            |
| H6 family-device home-server verification | **Pending / NOT RUN** | No family-device custom/home OpenAI-compatible server check or redacted result; browser/OS TLS/LAN/CORS behavior remains to be recorded by owner.                                                                                                                                                                                                                                                                                                                                                                |

### Redacted acceptance packet summary and explicit non-claims

- **Prepared owner artifacts:** `docs/review-packet-h1-h3.md` (H1/H2/H3 review scope, evidence,
  checklists and blank pending sign-offs), `docs/owner-handoff.md` (owner step-by-step review/stage/
  commit/push, GitHub Environment `production` reviewer + `master` branch restriction + least-
  privilege `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID`, Cloudflare Direct Upload project
  `pi-mobile` zero-cost plan, manual publish/approve/evidence, device/live/home-server/usefulness
  checks, final disposition, sorted 285-path inventory and migration/privacy/recovery summary), and
  `THIRD_PARTY_NOTICES.md` (draft, H3 review pending). All evidence is redacted; no secrets, keys,
  personal email/contact data or private paths are included.
- **Explicit non-claims:** no C1–C10 acceptance, family readiness, release authorization, verified
  provider support, hosted-CI result, live-provider result, physical-device result, PWA
  installability claim, deployment, publication, rollback drill, H1/H2/H3/H4/H5/H6 gate pass, legal
  completeness, staged/committed/pushed change, or plan step 31/32 completion is claimed by this
  entry. C8 retains the owner literal-display disposition while live allowed-origin proof is
  pending; C10 stays open for encrypted two-device sync and labeled preprocessing; all owner gates
  H1–H6 remain pending except the earlier T17/T18/T19 disposition recorded in R1.

### Post-append confirmation

After appending and formatting Entry 42, `corepack pnpm format:check` exited **0** (all matched
files use Prettier style), `git diff --check` exited **0**, and `git diff --cached --name-only` is
empty (no staged paths). Worktree changes remain uncommitted and no staging, commit, amend, reset,
stash, revert, push or fetch was performed. This row's verification left no listener on the test
ports `4173`, `8787` or `9333`; a pre-existing `5173` dev server from earlier worktree activity was
not started or stopped by this row. Entries 1–41 were not modified; the owner inventory in
`docs/owner-handoff.md` lists all 285 modified/untracked product paths from `git status --porcelain
-uall`, with `.pi/` and `agent/` absent/untracked.
