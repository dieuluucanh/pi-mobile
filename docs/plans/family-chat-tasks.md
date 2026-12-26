# Pi-Mobile implementation checklist

Use this file with the [product plan](family-chat-production.md). Task numbers match its work
packages. This is a queue for future implementation. All tasks start unverified. The repository
[working rules](../../AGENTS.md) and [product authority](../../DIRECTOR.md) take precedence.

## How to run this queue

1. Read the matching package and its exit criteria. Verify the current files before editing.
   Names below refer to the reviewed worktree. New files and helper names are suggestions.
2. Start at **0.1 → 1.1 → 1.2 → 1.3**. These tasks use existing contracts. The first deliverable
   is a working second chat after a saved model choice, including incognito. Keep each change small
   enough to review independently. Continue with the next eligible task.
3. For each defect, capture a failing test, fix the cause, run the focused tests again and add a
   regression across the affected boundary. If the defect is already fixed, prove that first.
   Run the [full offline checks](family-chat-production.md#offline-checks-for-the-implementation-agent)
   at baseline, package completion and final handoff. Keep prior failures visible. An inherited
   formatting issue cannot count as a pass or justify editing another person's generated file.
4. During implementation, create or append to `docs/acceptance/family-chat.md` after each task.
   Never rewrite earlier evidence. On resume, read the latest entry, verify its paths and rerun the
   relevant tests before skipping a task. Do not mark dependent work complete on partial evidence.
5. When an owner decision is missing, stop the affected change. Record the decision, recommendation,
   impact and independent work still available. Continue that independent work. If nothing is eligible,
   return one consolidated question with the affected task IDs. Leave human gates to the owner.

**Progress record for each task**

```text
Task ID and status (verified locally / partial / blocked / not run)
Worktree revision and affected paths
Applicable ADR or explicit owner decision
Reproduction and expected result
Commands, exit codes, time and observed result
Data migration, privacy impact and recovery behavior
Outstanding human evidence and next eligible task ID
```

### Decision checkpoints

Individual ownership of endpoints and keys is confirmed. The following choices are proposals until
recorded under [the plan's decision table](family-chat-production.md#decisions-the-owner-needs-to-record).
Use a proposed ADR in `docs/adr/` for a new product decision. Check for existing decisions first.
Never mark a proposal accepted based on this checklist or an automated test.

| Decision | Question for the owner before the dependent change                                                                                                                                                                   | Work that can proceed meanwhile                                                                       |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| A        | Approve automatic encrypted browser history, separate from passphrase-protected credentials, and transparent native setup? Review the change to ADR 0004 and threat model.                                           | 1.1–1.3, 3.1 and the existing protected launch flow                                                   |
| B        | Approve projects inside workspaces, one default project per legacy workspace, per-chat selection and the versioned membership and context metadata?                                                                  | Keep current workspace identity and selection semantics while fixing stale writes.                    |
| C        | Approve destination binding, supported client routes, versioned provider capabilities and an explicit metadata-only model list before Test? Decide each item independently.                                          | Keep the current Test → Probe rule. Cover the existing manual provider form and transport with fakes. |
| D-files  | Approve file formats, size and storage budgets, retention and resend behavior? Proposed starting limits are 5 files, 10 MiB each and 25 MiB total per message, subject to stricter model, request and device limits. | Exercise text turns, capability denials and picker layout.                                            |
| D-search | Approve a separate M4 search scope, provider, enforceable limits and audit retention?                                                                                                                                | Preserve execution-disabled config and test unsupported states.                                       |
| E        | Approve the zero-cost hosting target, origin isolation, credentials policy and publication rights?                                                                                                                   | Rehearse a built app locally. Deployment and live-provider smoke tests remain owner actions.          |

If implementing a task would require a new dependency, present its purpose, exact version, license,
alternatives, native or browser impact and lifecycle behavior for review first. Keep the existing
frozen install, network boundaries and negative controls.

## 0. Baseline

### 0.1 · Capture a clean comparison

- Read `git status --short --untracked-files=all`, `git rev-parse HEAD`, `git diff --name-only` and
  `git diff --cached --name-only`. Compare the authority bytes to the F0 pin. Capture the existing
  staged path list and content hashes without copying diffs into evidence. Repeat at handoff.
- Confirm Node 24.22.2 and pnpm 10.34.9 with the preprovisioned offline toolchain. Check the
  [testing guide](../testing.md) for browser prerequisites. Run the plan's baseline serially.
  Baseline scripts clean generated output. Do not run against a live dev process using that output.
- Confirm the observed launch and current local failures against this checkout. Record changes from
  the plan's older snapshot. Use the current staged F4 theme as the starting point.
- **Done when** the record identifies a reproducible candidate, existing failures and pending gates.
  Start 1.1 in the same run when its prerequisites are available.

### Focused commands

Run at repository root. Rebuild the shared packages after relevant edits before invoking Vitest
directly. The web script performs its own build. The package Vitest pattern excludes app folders.

```sh
corepack pnpm build:packages
corepack pnpm exec vitest run packages/core/src/use-cases/session.test.ts packages/core/src/chat/transcript.test.ts packages/core/src/contracts/config.test.ts
corepack pnpm exec vitest run packages/core/src/session/payload.test.ts packages/core/src/transport/turn.test.ts packages/core/src/providers/picker.test.ts
corepack pnpm exec vitest run packages/storage/src/store/indexeddb.conformance.test.ts packages/storage/src/store/node-sqlite.conformance.test.ts
corepack pnpm exec vitest run packages/core/src/providers packages/storage/src/transport
corepack pnpm --filter @pi-mobile/web test:e2e
```

Use the relevant command for each iteration. Add new test paths as needed. Do not run Playwright
against stale output. Use the existing strict loopback preview and fake provider. Keep credential
values, request bodies and user content out of reports, traces and screenshots.

## 1. Reliable existing chat

### 1.1 · Create a chat after choosing a model

**First failing test.** In `packages/core/src/use-cases/session.test.ts`, reuse `makeWorkspace`
and follow the valid synthetic catalog shape in `chat/transcript.test.ts`. Create one provider
with two different models. Use `workspaceWithModelChoice` to select the second. Assert that
`resolveChatTarget` returns that pair. Call `createChatSession` on that workspace with and without
incognito. Today creation fails during configuration resolution. Preserve that reproduction before
changing the input contract.

- In `packages/core/src/use-cases/session.ts`, pass the current validated `ConfigCatalog` through
  `CreateChatSessionInput` to `resolveConfig`. Retain the empty-catalog case for genuinely unconfigured
  sessions. Do not erase workspace references, skip validation or serialize catalog/credentials into
  Pi JSONL. Preserve prompt precedence and the incognito memory exclusion. Use the public core exports.
- In `apps/web/src/screens/ChatScreen.tsx`, update both `handleCreate` and `handleStartIncognito`.
  Distinguish pending, failed and successfully empty catalog reads. Obtain fresh data after settings
  changes. In `apps/mobile/app/workspace/[workspaceId].tsx`, load the current workspace and
  `storage.store.providerCatalog.get()` in both creation paths. Prevent double taps during the read.
  A failed read must leave the current draft intact.
- **Prove** the selected pair survives, both creation paths succeed, an unknown provider/model
  still refuses before any request, and no memory enters incognito. Cover empty catalog with no
  selection, an existing researcher snapshot and a deleted model. Preserve the first-pair resolver
  test. Add the full browser sequence in 1.2 so the separate revision defect remains observable.

### 1.2 · Prevent stale workspace writes and dropped settings

- Add a shared scenario in `packages/storage/src/test-support/store-conformance.ts`. Create a
  workspace, capture revision R, create a session, verify the new revision and prove that updating
  with R still returns `Conflict`. Repeat after append, rename, archive and delete. Test both stores.
- In `apps/web/src/App.tsx`, `ChatScreen.tsx` and
  `apps/mobile/app/session/[workspaceId]/[sessionId].tsx`, pass the intended change and base
  revision to the write path. Refresh workspace state after each session mutation. Read the current
  document, apply the narrow patch and validate it before an optimistic update. If the edited fields
  changed concurrently, show a conflict and offer reload. A deleted record stays deleted.
- Consolidate `buildWorkspaceDocument` and `buildMobileWorkspaceDocument` from the web workspace
  helper and native `WorkspaceForm.tsx` into a pure core operation. Test that renaming preserves the
  provider, model, profile, fallback list, trust, instructions, policy and complete session index.
  The incognito picker must not write defaults or durable session state.
- **Prove in Chromium** using `apps/web/e2e/fixtures.ts` and a new `model-selection.spec.ts`.
  Create a protected vault, a fake provider with models A and B, and a workspace. Create chat 1,
  select B, send, wait for persistence, create chat 2, rename it, reload and unlock. Verify both
  chats and the saved selection. Start and discard an incognito chat and verify only two remain.
  Repeat after a conflicting edit from a second page in the same browser context.

### 1.3 · Protect draft and turn state

- Keep a single active turn identity per session across the web and native chat routes. Use
  `packages/core/src/chat/transcript.ts` and `transport/turn.ts` for state and retry rules. Capture
  the target at Send, guard double submission synchronously and isolate late results by session
  and turn identity. Keep the draft until the user message is durably appended or accepted in memory
  for incognito. On failed persistence, restore it and make zero provider calls.
- Replace fire-and-forget terminal persistence with one awaited finalization shared by stream events,
  return, abort and failure. Keep Stop usable. Prevent the next write until finalization settles.
  Retry only when the accumulator permits it. On failed final save, preserve the unsaved response
  with a local recovery action. Never send a second request just to save a reply.
- **Prove** with delayed writes and a scripted transport. Double Send yields one user entry and one
  request. Stop racing completion yields at most one partial or completed assistant entry. Late
  events cannot update a second chat. Settings preserves the unsent draft. Lock and confirmed
  incognito discard clear it. Extend `chat-stream.spec.ts` and `incognito.spec.ts`.

### 1.4 · Keep context out of titles

- Reproduce in `session/payload.test.ts` using a real `createChatSession` payload with notes and
  memory. Confirm the first user-role entry can currently become the title before the user types.
- **B for persisted provenance.** Record trusted local context-entry IDs separately from user-authored
  entries under the approved version. Use them in title and preview derivation during create and
  append in both stores. Keep the framed data in the authorized transport snapshot. Never classify
  arbitrary imported text by delimiter alone. Preserve existing titles and manual renames.
- **Prove** a new context-only chat shows the fallback, the first typed message supplies its bounded
  title, a rename survives append, and a person typing the same delimiter still has an ordinary turn.

### 1.5 · Prevent credential transfer

- Start with injected transport and secret-source tests for two synthetic origins. Check Test, Probe,
  chat and retry. Verify no read of the old ref and no request to a new destination on an invalid
  edit. Keep both origins in memory. The web test harness permits one designated fake origin.
- **C for changes to binding policy.** In core `providers/rules.ts`, both `lib/providers.ts` helpers,
  web `ProvidersScreen.tsx` and native `components/ProviderForm.tsx`, compare canonical endpoint
  including base path, protocol, provider ID and credential generation. Reset consent and check
  state on changes, abort old checks and detach every declared credential slot before saving an
  edited destination. A blank key cannot reuse credentials across destinations.
- Issue the replacement, save with the expected catalog revision, then revoke unreferenced old slots.
  If save fails, revoke only the new slot. If cleanup fails, report a redacted recovery state.
  **Prove** equivalent spelling, changed path, changed host, rotated key, expired session, concurrent
  edits and failed cleanup. A late Test result cannot enable Probe for another configuration.

## 2. Default workspace, projects and protection

### 2.1 · Define and migrate project membership (B)

- Start in `packages/core/src/contracts/{schema,parse,workspace-upgrade,config}.ts`. Under the
  approved design, add validated project IDs, name, archive state, default project ID and one
  membership per indexed session. Enforce unique IDs, valid references and workspace ownership.
  Keep the Pi session header version separate. Update known paths, public types, resolver projections,
  fixtures and forward upgrades for every affected document. Never grant new capabilities on import.
- In `packages/storage/src/{ports,schema}.ts` and both stores, prepare encrypted replacements using
  injected IDs, validate first, then atomically persist against the expected revision. Keep database
  structure upgrades separate from transformations needing an unlocked vault. Do not await unrelated
  crypto work inside an IndexedDB transaction. Verify record-kind and identity bindings for new data.
- **Prove** each existing workspace gets one default project and all original sessions exactly once.
  Cover empty, archived, duplicate-name and multi-workspace data. Verify byte-identical untouched Pi
  payloads, no plaintext metadata, idempotent restart, failed upgrade recovery and newer-version refusal.

### 2.2 · Boot to a blank draft (A, B and 2.1)

- Define a pure decision function for fresh, returning, protected, explicitly locked, unavailable and
  recovery states. Keep storage and random generation in adapters. Use the platform compositions in
  `apps/web/src/lib/storage.ts` and `apps/mobile/lib/storage.ts`. Never infer a fresh install from
  a failed read. Coordinate competing tabs and interrupted provisioning before creating keys.
- On a genuinely new profile, provision once, create Personal and My chats with the plan's safe
  defaults and open the composer. Store no empty session. On first eligible Send, validate target,
  consent, limits and credential availability, then create the snapshot and first authored turn in
  one session creation. Continue via the existing stream pipeline. Preserve draft on failure.
- For returning users, restore a valid active project. Preserve protected vault unlock and recovery.
  Keep automatic history keys separate from passphrase-protected web secrets. Retain native
  SecureStore. Never auto-unlock an explicit lock. Review blocked reset across both web databases.
- **Prove** with `vault/restart.test.ts`, `vault/raw-records.test.ts`, storage conformance and a new
  `apps/web/e2e/first-run.spec.ts`. Race two tabs and Strict Mode mounting. Assert one default pair,
  zero empty chats, zero network calls to providers and no setup submission. Interrupt every
  provisioning step. Verify missing keys, refused upgrades, quota failures and cancelled resets
  cannot silently replace data.

### 2.3 · Manage projects (B and 2.1)

- Implement create with name only, rename, select, move within the workspace, archive, restore
  and confirmed deletion. Validate the destination and active project in the same update. Preserve
  the session ID, attachments and existing prompt snapshot on a move. Show the scope of deletion.
- **Prove** project A and B can have identical titles without mixing history. Switching drops
  outstanding list results, restores the correct draft and never injects another project's context.
  Archived history remains discoverable. Reopen after deleting the current project.

## 3. Chat interface

### 3.1 · Implement the visual foundation independently

- Apply the [Desktop component map](family-chat-production.md#desktop-references-and-adaptation) to
  web `tokens.ts`, `theme.ts`, `styles.css` and mobile `tokens.ts`, `components/Ui.tsx`. Start with
  buttons, form fields, message surfaces, menu rows and focus states on the existing screens. Use
  the supplied token values and contrast corrections. Keep system theme changes live. Avoid a new
  UI dependency. Preserve the web pre-paint initialization and native accessibility semantics.
- **Prove** existing `appearance.spec.ts` still detects missing root variables, then expand it
  across the composer, menus and connection sheet. Check light and dark, keyboard focus, readable
  disabled states and font scaling. No new private source access is needed.

### 3.2 · Build navigation and the composer (1.3, 2.2, 2.3 and 3.1)

- Replace page toggles in `App.tsx` with a chat shell and dismissible settings, memory and picker
  surfaces. Keep session identity and draft state above them. Adapt Expo Router's `app/_layout.tsx`,
  `app/index.tsx`, workspace and session routes to the same navigation semantics. Reuse paged
  `SessionList` and selectors. Keep advanced workspace controls reachable.
- Follow the [layout sketch](family-chat-production.md#screen-layout-and-behavior-to-review).
  Keep the transcript scrollable and the composer visible. Preserve selection during streaming,
  avoid forced scrolling and return focus after dismissing a sheet. Make role, stop status, model,
  assistant and destination visible. Add safe Markdown only through a reviewed rendering approach.
- **Prove** New chat → draft → Settings → Back preserves input and selection. Refresh the
  protected-vault navigation helpers in `apps/web/e2e/fixtures.ts` and add separate fresh-launch
  helpers. Preserve all protected flow assertions. At 320, 390, 768 and 1440 px verify no page
  overflow, single-pane navigation when narrow, keyboard usability and a reachable Stop button.

### 3.3 · Search saved chats (2.3 and 3.2)

- Filter authorized project and session metadata first. Scan content through cancellable bounded
  reads with a visible partial-results state. Invalidate work on scope switch, lock or newer query.
  Keep decryption in memory. Distinguish this action from provider web search.
- **Prove** title, body, archive, deletion, bounded results, no incognito entries and zero requests.
  Preserve paged ordering and exercise the existing large-corpus measurement.

## 4. Provider connection and model controls

### 4.1 · Provider sheet and manual setup (1.5 and C)

- Share validation between web `ProvidersScreen.tsx` and native `ProviderForm.tsx`. Display paid
  presets and Custom OpenAI-compatible at the same level. Keep an advanced Anthropic-compatible
  option. Present base URL, masked key, destination, key lifetime and a clear next action. Generate
  internal IDs locally. A home server configuration is user input and never a bundled address.
- Keep an explicit disconnected state for an expired session ref. A reconnect must preserve the
  selected project and draft. Prevent pending or failed credentials from enabling Send. Require
  renewed confirmation before transmitting a prior conversation to a changed destination.
- **Prove** with `providers.spec.ts` and the native checklist. Configure, replace, forget and
  reconnect each type. Turn off the fake home service and verify no paid fallback. Test a server
  under a custom path prefix and equal model names across different providers.

### 4.2 · Discovery and capabilities (4.1, C and B for stored choices)

- Keep Test as an explicit potentially billable request and Probe gated on the matching successful
  Test. If approved, implement List models as a separate metadata-only action before model choice.
  Extend `packages/storage/src/transport/provider-check.ts` and core `providers/{test,probe,picker}.ts`.
  Support unavailable listings with manual model ID entry. Show incomplete results and preserve user
  overrides. Test stale responses after endpoint edits.
- Validate wire IDs and retain their exact spelling separately from internal identifiers. Map
  provider metadata, reviewed declarations and user overrides into a single capability result used
  by both pickers and request builders. Persist session choice separately from workspace defaults.
  Reopen and restore Pi model and thinking changes. Require a supported explicit target before Send.
- **Prove** the selected model and thinking option arrive in the matching Completions, Responses
  or Messages request and never in an unsupported request. Cover provider default, unsupported
  switches, slash IDs, incomplete metadata, cancellation, authorization and rate-limit failures.
  Confirm one request per explicit action. No background listing on launch or return.

### 4.3 · Verify the first family journey (2–4 integrated)

1. Start a fresh browser context. Before opening Providers, type a draft. Assert zero provider calls.
2. Choose a simulated paid preset. Confirm its endpoint, enter the approved fake credential, select
   a model and return. Assert the draft is unchanged and no prompt was sent by setup.
3. Send once. Receive streamed text, complete the turn, reopen the app and verify one chat.
4. Create a named second project. Configure a custom server with model listing unavailable. Enter
   its model ID manually, send a second chat and return to the first. Check project and model isolation.
5. Attempt a destination change in an existing conversation. Cancel and assert zero requests. Repeat
   with a simulated unavailable home server. No request may reach a different provider.
6. Repeat the essential steps on native builds with an explicitly approved test endpoint. Record
   device evidence separately. Do not treat mocked transports as live provider proof.

Use injected transports for multi-origin and raw request assertions. Keep Playwright within its
current app and fake-provider origin boundary. Use separate synthetic runs for preset and custom
journeys if needed. `tooling/fake-provider/server.mjs` currently has three streaming paths and
scripted errors. Extend it for missing metadata, listing and rate-limit cases without expanding its
request recorder. Keep real preset hosts out of tests. Never enable a fake endpoint in a release.

## 5. Files and multimodal input (2–4, D-files)

### 5.1 · Local attachment lifecycle

- Start with PDF and JPEG. Define validated descriptors in core and storage operations in
  `packages/storage/src/ports.ts`. Bind encrypted bytes, thumbnails and metadata to their owner.
  Work through selected → validating → ready or rejected → explicitly sent → retained or removed.
  Distinguish pending draft files from historical files. Never store raw filesystem paths in JSONL.
- Wire the web file chooser, paste and drop plus a reviewed native picker. Add a preview tray with
  type, size, capability reason and Remove. Revalidate against model, total encoded size and consent
  at Send. Clean up cancellation, failed writes, orphan records and deleted sessions.
- **Prove** selection alone sends nothing. Reject misleading file types, oversized data, unsupported
  formats and stale permissions. Inspect raw storage after restart, deletion and incognito discard.

### 5.2 · Send typed parts (5.1)

- Extend the core payload, `chat/transcript.ts`, `transport/port.ts` and protocol builders. Preserve
  order and text-only round trips. Resolve allowed encrypted bytes at send time. Implement each
  provider-native part separately with positive and negative tests against the capability matrix.
  Label any approved transformation before send. Refuse unapproved upload or historical resend.
- **Prove** a supported file and image arrive intact at the scripted adapter. Exercise C6 cases in
  the plan, missing attachment references, model changes, cancellation and retry. Confirm no bytes
  are transmitted on refusal and no attachment silently crosses a provider boundary.

## 6. Portability and privacy (2–5)

### 6.1 · Import and export

- Compose the existing `pi`, `contracts`, `memory`, `config` and `security` modules with storage's
  export service. Review any archive library before use. Build and validate the plan's manifest,
  project membership, relative file references and bounded archive. Scan final contents for secrets.
  Show a disclosure preview. Stage imported records in isolation and commit only after validation
  and confirmation. Strip imported authority and require local credential binding.
- **Prove** standalone Pi session and model imports, unknown-line retention, clean-profile restore
  and cross-store round trips. Refuse traversal, duplicate paths, unsupported versions, damaged or
  excessive archives and partial writes. Compare original records after each failure.

### 6.2 · Memory, lock and support

- Expose the F3 memory controls and snapshot explanation on both shells. Verify opt-in, scope,
  retention, deletion and portable Markdown. Implement the approved optional lock lifecycle and
  manual reset. Build a redacted support archive with preview and explicit export.
- **Prove** lock clears decrypted views, pending work and session secrets. Verify raw records,
  exported configuration and diagnostics with approved fake data. Cover backgrounding, interrupted
  reset and zero incognito writes. Keep physical-device lock and recovery evidence separate.

## 7. Audited search (4–6, D-search)

### 7.1 · Enable one reviewed search adapter

- Define distinct permission, capability, budget and audit state. Keep the current resolver denial
  as the default. Resolve every tool request through the approved policy. A prompt, import or file
  cannot authorize a tool. Start with a single provider-hosted search path. Do not add a hidden
  second provider. Present scope, data destination and potential cost before consent.
- Extend the normalized stream and session codec for actual source annotations. Validate safe links
  and source spans. Render accessible inline references, a sources list and `citations.md`. Preserve
  required continuation metadata within the same connection only.
- **Prove** stable questions trigger no search. An approved current question returns cited evidence.
  Denial, unsupported capability and expired permission make zero tool calls. Test contradictions,
  missing sources, cancellation and exhausted limits. Validate redacted audit evidence after restart.

### 7.2 · Review assistant behavior

- Compare General and Researcher using identical scripted questions and labeled evidence. Check
  uncertainty, conflicts, source correspondence and whether search was appropriate. Keep language
  teaching and assistant side effects in the later roadmap. Do not announce unsupported skills.
- **Done when** the owner can reproduce a sourced answer, inspect the action and export citations.
  Full C10 retains its separate sync and preprocessing requirements.

## 8. Hosting and release

### 8.1 · Local rehearsal (0.1, repeat after 3–7)

- Serve the built artifact in a disposable local harness under both the proposed project prefix and
  a root path. Keep the existing strict-port baseline intact. Test entry, reload, assets, offline
  history and safe updates. Verify scope of the manifest and worker. Only versioned static assets
  may enter caches. Keep all provider operations under the reviewed transport boundary.
- **Prove** no fixture credentials, deployment secrets, private files, data exports or unintended
  outbound calls appear in the artifact or caches. A stale tab cannot silently overwrite newer data.
  A pre-feature rehearsal records missing functionality as pending.

### 8.2 · Prepare release evidence (1–7, 8.1 and E)

- Follow the [hosting section](family-chat-production.md#8-deliver-one-family-link-without-a-paid-domain).
  Keep the app on a reviewed isolated origin with zero hosting cost. A credential-free demo cannot
  close the production gate. Document release packaging and a tested rollback or forward-fix path.
  The owner handles external setup, publication, device checks and live-service verification.
- Report C1–C10 and H1–H6 individually using the [acceptance checklist](family-chat-production.md#acceptance-checklist).
  Separate web pilot, native evidence and complete release. Include platform, provider route,
  tested features, failure behavior, outstanding risks and the next owner action. Never include a
  private endpoint or key. Do not claim family readiness until the required gates are evidenced.
