# Pi-Mobile family chat delivery plan

Planning handoff for the Pi coding agent · 26 December 2026 · proposed, pending owner decisions

**Start with the [implementation checklist](family-chat-tasks.md).** Run task 0.1 and then 1.1.
The checklist identifies the files, test cases, dependencies and stopping points for each package
below. The [prompt at the end](#suggested-first-instruction-to-pi) starts implementation. This plan
grants no permission to publish, access private data, buy a domain, introduce a service or change
the product authority.

**Confirmed by the owner — provider setup.** Each family member configures their own provider
endpoint and API key in Settings. Support paid services such as OpenAI and Anthropic and custom
OpenAI-compatible endpoints such as the family's home AI server. Give both paths equal visibility.
No shared app key, central billing, mandatory intermediary or hard-coded home server. No provider
is preselected. This decision resolves credential ownership. The storage, hosting and other policy
recommendations below still await review.

| Review point     | Work to read                                                                                                                 | Deliverable                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Before coding    | [Findings](#evidence-and-gaps) · [Decisions](#decisions-the-owner-needs-to-record) · [Design](#design-brief-for-both-shells) | Baseline, owner choices and screen contract                                                 |
| First change     | [0–1](#ordered-work-packages)                                                                                                | Create a second chat after selecting a model, with normal and incognito regression coverage |
| Text pilot       | [2–4](#2-bootstrap-encrypted-local-data-and-projects)                                                                        | Link to composer, provider setup, first reply and restart                                   |
| Family candidate | [5–7](#5-attach-files-to-a-chat)                                                                                             | Attachments, recovery, privacy and cited web answers                                        |
| Distribution     | [8](#8-deliver-one-family-link-without-a-paid-domain) · [Checks](#verification-and-release-decisions)                        | Rehearse early, publish only after the release review                                       |

## What the family should experience

A family member opens one HTTPS link on a phone, sees **New chat** and can start typing. Pi creates
a local **Personal** workspace and **My chats** project with safe defaults. No account, vault wizard,
project form or tutorial stands between the link and that draft. The only required setup for a first
remote reply is connecting their own provider in **Settings → Providers** and choosing an available
model. Returning from Settings preserves the draft. No draft, file or credential leaves the device
until an explicit provider action or Send.

1. With no connection, show “Connect a provider to send messages” and one **Set up provider** action
   beside the composer. Keep typing available. Never queue a message for automatic transmission.
2. Choose a paid provider and confirm its suggested endpoint, or select **Custom OpenAI-compatible**
   and enter the server's API base URL. Show the destination, key lifetime and any test cost. Accept
   the user's own key in a masked field. Show available models or allow manual entry. Return to the
   draft with the model, supported thinking choices, active assistant and actual destination visible.
3. Send creates the first saved session and streams a reply. The draft becomes a conversation in the
   sidebar. **New chat** starts a blank draft in the current project. **Projects +** asks for a name
   only. Every project can hold multiple sessions. Visiting a blank draft creates no history clutter.
4. Attach a document or image, review the preview and destination, then send. Ask a current question
   with **Search web** enabled and inspect the cited sources. Switch between projects without carrying
   over messages, files, drafts, tool permissions or memory.
5. Reopen on the same browser profile or device and find the history. A session-only key must be
   re-entered. Explain this at setup. Advanced users can protect saved data, manage workspaces, adjust
   project defaults, control memory and import or export their data.

**Recommended delivery order.** Fix chat correctness and credential binding first. Deliver the complete
link-to-reply flow on web, Android and iOS next. Add files, portability and an installable web app, then
enable audited search on a verified provider. Treat search as part of the requested family release.
A text-only pilot is an intermediate checkpoint. Keep teacher and personal-assistant skills on a
separate, permissioned roadmap.

## Evidence and gaps

Reviewed Pi-Mobile worktree on `master` at `3d09e42e14c9bee44de016279febf0de9e081c54` including
13 already-staged paths. The staged web theme is part of this baseline. No remote was configured.
[DIRECTOR.md](../../DIRECTOR.md) matched the [F0 pin](../acceptance/F0.md). The [README](../../README.md)
understates current functionality. Use source and the dated [R1](../acceptance/R1.md),
[F2](../acceptance/F2.md), [F3](../acceptance/F3.md) and [F4](../acceptance/F4.md) evidence together.
No acceptance, device run, hosted run or live-provider result follows from this review.

| Area                 | What exists in the worktree                                                                                                                                                                      | What blocks the requested flow                                                                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch               | `apps/web/src/App.tsx` routes through `VaultScreen` and then `WorkspaceScreen`. WebCrypto, a separate vault database and encrypted IndexedDB records are real. Expo uses SecureStore and SQLite. | Web requires a confirmed 12-code-point minimum passphrase. Native requires a vault action and redirects to `/workspace`. Both make people do setup before chat.                                                                                          |
| Projects and history | `packages/core/src/contracts/schema.ts` defines a portable workspace with a session index. Both stores support paged sessions and revisions. Rename, archive and delete exist.                   | No distinct project grouping, first-run defaults, unified recents or chat search. Both workspace builders reconstruct a subset of the document and can drop provider, model, profile and fallback choices on edit.                                       |
| Interface            | Web has live light/dark root tokens, contrast checks, a two-column layout that stacks below 820 px, and text messages. Native has reusable controls and dark tokens.                             | The workspace manager dominates navigation. Forms and session controls compete with the transcript. Web Settings toggles unmount chat and its local state. No persistent chat shell, rich reading surface or shared visual contract.                     |
| Connection           | Both shells have provider forms, Test, Probe, manual models and session-only or encrypted secret sources. Three protocol builders and bounded streaming exist.                                   | Users supply internal IDs, endpoints and token limits. Test needs a chosen model. Probe requires Test and only updates existing matching models. It cannot populate an empty catalog. A saved reference can outlive its session key.                     |
| Model and thinking   | `providers/picker.ts` groups models and gates four levels on a map. Adapters emit Completions effort, Responses reasoning or a Messages token budget.                                            | Manual models lack that map. Metadata currently extracts IDs and token counts. The picker writes the whole workspace. Native wire IDs containing a slash fail the current ID schema. No reliable end-to-end path from provider capabilities to controls. |
| Chat and privacy     | Core supports prompt snapshots, SSE, stop, partial results, retry, explicit memory, incognito and Pi JSONL.                                                                                      | Creation, selection and send use different configuration paths. Session mutations can make cached workspace revisions stale. Injected context is encoded as user messages and can become the conversation title.                                         |
| Attachments          | The [capability matrix](../capability-matrix.md) and Pi content blocks exist.                                                                                                                    | `inputModeGate` defaults to text, `transportMessages` flattens text and `TransportMessage.content` is a string. No picker, encrypted blob lifecycle, consent flow or native multipart content encoding.                                                  |
| Intelligence         | `use-cases/catalog.ts` defines General, Researcher and Personal assistant prompts. Memory is inspectable.                                                                                        | `contracts/config.ts` fixes tool and preprocessing execution to false. No search requests, source events, citation UI, audit trail or skill runtime. A researcher prompt alone cannot verify a current fact.                                             |
| Production           | Config export, redaction primitives, Pi codec, storage migrations, guards and a CI workflow exist. `apps/web/vite.config.ts` uses relative assets.                                               | No complete workspace transfer UI, reviewed support bundle, app lock flow, PWA manifest, service worker or Pages deployment job. Chromium tests use a loopback fake. License, hosted CI, live provider and device evidence remain open.                  |

### Reproduce these defects before redesigning the screens

In this review, small offline calls used the existing compiled packages, synthetic inputs, WebCrypto
and a new in-memory `fake-indexeddb` factory. No app account, network request or user's database was
involved. Repeat from a fresh build and turn the following into regression tests.

- **Saved model blocks another chat.** Start with an empty workspace and a valid synthetic loopback
  catalog pair. Apply `workspaceWithModelChoice`. Both `resolveConfig` with that catalog and
  `resolveChatTarget` succeed. `createChatSession` then throws for both regular and incognito sessions.
  [Session creation](../../packages/core/src/use-cases/session.ts) passes `EMPTY_CATALOG` while
  [config resolution](../../packages/core/src/contracts/config.ts) validates all layer references.
- **A model change can conflict immediately.** Create an IndexedDB workspace at revision 1 and one
  session. Re-read the workspace at revision 2. Applying a picker change with revision 1 returns
  `Conflict`. This is correct store behavior. The web chat reloads its session list while
  [App](../../apps/web/src/App.tsx) retains an older workspace. Check the equivalent native path.
- **A title can describe internal context.** Create a session with synthetic notes before any typed
  message. `sessionTitle` returns the workspace framing text. Derive titles and snippets only from
  user-authored turns. Keep provenance for context blocks. Do not infer authorship from matching
  delimiters in arbitrary imported text.
- **Provider identity needs a safety test.** Source review found that `updateProvider` carries
  existing credential fields across an endpoint edit while resetting LAN consent. The web save flow
  preserves them if the key box is blank. Prove with two fake origins that an old key cannot follow
  an edit, import, redirect or fallback. No actual disclosure was tested or observed.

## Decisions the owner needs to record

The following recommendations are proposals for ADRs under [docs/adr](../adr/). Resolve them before
implementing the dependent behavior. Continue independent work while a decision is pending.
[AGENTS.md](../../AGENTS.md) and the Director govern every step. An ADR cannot override the Director.

| Decision                   | Recommended disposition                                                                                                                                                                                                                                                                                   | Scope held until recorded                                                                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A · Web key custody        | Approve encrypted, automatic local history for a new browser profile, with session-only provider keys. Keep passphrase protection for durable web secrets and optional protected history. Amend or supersede accepted [ADR 0004](../adr/0004-vault.md) through human review and revisit the threat model. | Automatic durable web launch. If the Director interprets the existing passphrase requirement as covering all web records, only the human owner can amend the authority. |
| B · Project identity       | Keep Workspace as the portable security and export boundary. Add lightweight projects inside it. Map a Pi session to one chat. Decide the migration, memory rules and export shape below.                                                                                                                 | Persistent grouping and schema changes.                                                                                                                                 |
| C · Provider policy        | Individual endpoint and key ownership is confirmed. Record allowed client credential types, origin binding, presets, discovery sequence, capabilities, model identifier mapping and the [proposed peer policy](../adr/0005-transport-peer-policy.md).                                                     | Provider-specific defaults, new network operations and credential lifetimes.                                                                                            |
| D · Attachments and agents | Approve file budgets, retention, re-send policy and protocol versions. Separately approve a bounded M4 search and citations plan with explicit consent, cost and audit rules.                                                                                                                             | Native file encoding and any real tool execution. Existing policy denies execution.                                                                                     |
| E · Hosting                | Verify the owner, project repository, visibility, publication rights, hosting terms, trusted origins and provider support. Prefer an isolated free origin for real credentials.                                                                                                                           | Any release or external configuration. A family audience does not make a public link private.                                                                           |

### A. Get to chat without abandoning encryption

| State                                        | Intended behavior                                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh web profile after approval             | Provision encrypted local history automatically. Evaluate an origin-scoped, non-extractable WebCrypto key held through IndexedDB for **history only**. Use a versioned adapter and handle-based operations, with the existing authenticated record bindings. Keep provider secrets in memory by default. |
| Save a web key or enable advanced protection | Only offer persistent credentials for providers that permit them. Require explicit passphrase setup and confirmation using the approved web vault. Ensure an auto-open history key can never decrypt a persistent credential. Show recovery limits before enrollment.                                    |
| Existing passphrase vault                    | Identify it before creating anything. Keep it protected and ask to unlock when accessing those records. Offer a separate temporary chat from the landing surface. Never auto-convert, create replacement keys, auto-reset or mix the two histories.                                                      |
| New native install                           | Initialize the existing SecureStore vault transparently, then bootstrap local data. Reopen through the existing OS protections unless an explicit lock applies. Respect device-locked, missing-key and restored-database states.                                                                         |
| Unavailable storage or unresolved web policy | Offer clearly labeled, explicitly temporary in-memory chat where allowed. Warn before entry that reload loses it. Keep legacy recovery accessible. A temporary path cannot satisfy durable restart or the full family release.                                                                           |

A browser-managed key trades protection against others using the same browser profile for convenience.
Non-extractable restricts key export. Scripts running in the origin can still request decryption.
Document this in Settings and recommend separate browser or OS profiles on shared devices. Show “Saved
in this browser” or “Temporary” with an explanation of clearing site data. No fixed passphrase,
plaintext fallback, raw key next to ciphertext or session-only secret saved to browser storage.
[Web Crypto key storage](https://www.w3.org/TR/webcrypto/) and
[CryptoKey extractability](https://developer.mozilla.org/en-US/docs/Web/API/CryptoKey/extractable).

### B. Organize without introducing another setup form

- Define a stable local default workspace pointer, project IDs, membership and the last active project.
  Store sensitive metadata inside encrypted records. A proposed forward workspace revision adds a
  project list, default project ID and project membership on session index entries. Keep the Pi JSONL
  format and database migration version independent. Review changes to the shared product version,
  parsers, known paths, exports and previously shipped catalog and config documents together.
- For every existing workspace, generate one default project once and assign its existing index entries.
  Preserve workspace and session IDs, ordering, titles, archives, source links, prompts, trust, choices,
  memory and unknown Pi lines. Existing workspaces remain separate. Never merge by display name.
- Use the existing config precedence of global → workspace → use case → session. Resolve any project
  defaults as a documented overlay inside the workspace layer. The workspace remains the permission
  ceiling. Use **General**, memory off, global access off, untrusted, empty instructions, provider
  default reasoning, no tools, no preprocessing, no LAN consent and no selected endpoint until setup.
- Credentials stay local to the user's installation. A newly created project can inherit the workspace's
  chosen model with its destination visible. Keep chat switches scoped to that session, with an explicit
  “Use for new chats” action. Never change an old chat's destination because another chat switched.
- Default project context stays separate. Adding a file to one chat does not attach it to the project.
  Require an explicit choice for wider workspace memory. Preserve previous snapshot semantics, show
  the scope and warn that deleting a source memory does not erase earlier chat snapshots. Keep
  incognito free of memory injection, durable chat records, search indexes, remembered choices and files.

## Design brief for both shells

Use the interaction hierarchy from ChatGPT and the components and visual language of Pi Desktop.
ChatGPT puts workspace switching in a menu and lets people create a project from the sidebar, then
open its chats. Adapt those patterns to local workspaces and omit account, sharing and cloud assumptions.
[Workspace switcher](https://help.openai.com/en/articles/8265430-what-is-a-chatgpt-enterprise-workspace-how-can-i-switch-workspaces)
and [Projects](https://help.openai.com/en/articles/10169521-projects-in-chatgpt).

Keep **Search chats** in navigation for local content. Put **Search web** and **Attach** in the
composer. Use inline citations with a source list, and show file availability for the chosen model.
[Chat history](https://help.openai.com/en/articles/10056348-finding-your-chats-projects-and-files-in-chatgpt),
[web search](https://help.openai.com/en/articles/9237897-searching-the-web-with-chatgpt) and
[file UX](https://help.openai.com/en/articles/8555545-uploading-files-audio-and-videos-to-chatgpt).

### Desktop references and adaptation

Inspected tracked UI source and design guides from the owner's local Pi Desktop checkout at
`7f6756448f8893490a74d2b9100c47e913db36ce` with a read-only exception for this review. A separate
[public renderer reference](https://github.com/dieuluucanh/pi-desktop/tree/0570689d0b7213204d668d1be0c4488c706ad50f/src/renderer/src)
is pinned at `0570689d0b7213204d668d1be0c4488c706ad50f`. The revisions differ. Paths below are
relative to `src/renderer/src/` unless otherwise stated. Future agents should use the public pin or an
owner-reviewed reference supplied inside this repo. This plan does not extend the local exception.

| Desktop source                                                                                | Carry over                                                                                                                            | Adapt for Pi-Mobile                                                                                                                            |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `styles/tokens.css`, `ui/button.tsx`, `ui/badge.tsx`, `ui/dialog.tsx`, `ui/inline-rename.tsx` | Canvas, surface, raised and sunken layers, restrained blue accent, simple stroke icons, primary, secondary, ghost and danger controls | One semantic token table with web CSS and native style mappings. Keep each platform's accessible controls and focus management.                |
| `layout/Sidebar.tsx`, `projects/ProjectsHeader.tsx`, `projects/ProjectsSection.tsx`           | Pinned Projects header with +, disclosure rows, nested sessions, selected state and inline rename                                     | Put New chat and Search chats above projects, Settings below. Mobile opens a drawer. Drop folder, Git, terminal and extension actions.         |
| `views/WelcomeView.tsx`, `views/ConnectionsView.tsx`                                          | Small Pi mark, clear next action, searchable connection list, status badge and write-only provider sheet                              | Show paid and custom providers in the main setup sheet. Keep the custom base URL visible. Place protocol overrides and limits under Advanced.  |
| `views/SessionView.tsx`, `session/Composer.tsx`, `attachments/AttachmentTray.tsx`             | Growing editor, attachment preview and removal, adjacent selectors, Send becoming Stop                                                | Dock above the keyboard with safe-area padding. Provide file selection on tap and paste or drop on web. Keep the current destination readable. |
| `session/ModelPicker.tsx`, `session/ThinkingPicker.tsx`                                       | Search, provider groups, connection badges, selected check, descriptions and model-dependent choices                                  | Use dialogs on wide screens and searchable sheets on phones. Disconnected rows take the user to that provider's settings and back.             |
| `session/Transcript.tsx`, `session/Markdown.tsx`                                              | Right-aligned user surface up to 85% width, assistant prose up to 95%, code treatment, pinned scrolling and Jump to latest            | Restrict Markdown to safe content. Add citations, live status and partial-reply recovery. Skip Electron-only renderers.                        |

Use the actual Desktop palette as the starting point. In light/dark order, canvas is
`#f6f7f9` / `#0b0d12`, surface `#ffffff` / `#141922`, ink `#1c2128` / `#eef2f8`, muted ink
`#5b6472` / `#aab4c6` and accent `#3b6fd4` / `#7aa2f7`. Use the 6/8/10/14 radius scale, system UI
type, platform monospace and a 4-unit spacing grid. Desktop's branding guide uses a parchment Pi
squircle with blue and gold details. Review mark rights and use a Pi-Mobile accessible name before
shipping assets. Record source, license and notices for any reused assets or code. Keep Electron IPC,
Tailwind dependencies, filesystem access and Desktop profile state out of the shells.

**Preserve F4 contrast.** Measured from token values, Desktop faint ink on white is about 3.06 to 1,
and its light accent on light canvas is 4.44 to 1. Use stronger text and focus variants when required.
Verify rendered normal text at 4.5 to 1 or higher and meaningful controls and focus at 3 to 1 or higher.
[W3C text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) and
[non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html).

### Screen layout and behavior to review

```text
Wide web or tablet                         Phone
┌─────────────────┬─────────────────────┐  ┌──────────────────────────┐
│ Pi   New chat   │ My chats  General ⋯ │  │ ☰   My chats   New chat  │
│ Search chats    │                     │  │ General                ⋯ │
│ Projects      + │     User message    │  │          User message    │
│ ▾ My chats      │ Assistant answer    │  │ Assistant answer         │
│   Current chat  │ with sources        │  │ with sources             │
│   Earlier chat  │                     │  │                          │
│ ▸ School        │   Jump to latest    │  │    Jump to latest        │
│                 │ [file preview]      │  │ [file preview]           │
│                 │ Write a message…    │  │ Write a message…         │
│                 │ +  Model  Effort  ↑ │  │ +  Model    Effort    ↑  │
│ Settings        │ Sending to <origin> │  │ Sending to <origin>      │
└─────────────────┴─────────────────────┘  └──────────────────────────┘
```

- Start with a 280 px collapsible rail and a centered reading column around 720 px. Collapse to one
  pane when both no longer fit. Avoid stacking the session list above chat. On empty chat, use a
  small mark and “What can I help with?” with the composer reachable above the keyboard. Offer one
  action for missing configuration. Hide unsupported effort controls.
- Make **Settings** contain Providers, Appearance, Memory, Privacy and data, and Advanced. Put
  Workspaces, imports, exports and advanced model configuration one level down. Keep active workspace
  identity visible when there are multiple workspaces. Keep current project and assistant identifiable
  at all times. Make incognito unmistakable and confirm before discarding it.
- Preserve drafts, files and reading position by workspace, project and chat when opening menus or
  Settings. Route Back and Escape through the top sheet, drawer and screen in order. Return focus to
  the triggering control. Keep a single primary Send or Stop action. Support Enter, Shift+Enter,
  composition input, multiline paste and keyboard navigation. Announce state changes once.
- Render headings, lists, tables, quotes, code and copy controls safely. No raw HTML, active uploads,
  external embeds, remote images, link previews or automatic URL fetches. Long code scrolls inside
  its block. Follow streaming only while pinned. Show pending, interrupted, cancelled, offline,
  missing-key and quota states with a specific next action and the draft intact.

## Ordered work packages

### 0. Establish a reproducible baseline

**Depends on** current worktree only. **Owner** Pi coding agent, with owner decisions A–E tracked separately.

- Read the authority, rules, [architecture](../architecture.md), [threat model](../../threat-model.md),
  [testing guide](../testing.md), [Pi mapping](../pi-compat.md), ADRs and latest acceptance deltas.
  Capture branch, revision, staged and unstaged file names, authority hash, pins and pending gates.
  Preserve owner edits and regenerate only the outputs that a later approved change requires.
- Run the offline baseline below. F4 recorded 1,177 passing unit tests and 12 passing Chromium tests,
  plus a format failure in `apps/mobile/expo-env.d.ts`. Confirm it against the actual candidate.
  Resolve generated-file ownership and the cause with the owner. Keep format enforcement intact.
- Record current first launch, provider setup and send steps with fake data. Capture the three
  reproductions and the two-origin safety case as each package 1 task starts. Record decision
  proposals with alternatives, migration behavior and security impact before dependent work.
  An open decision on a later task does not prevent the first catalog fix.

**Exit** — A reproducible baseline separates inherited failures from new changes. Every open decision
has an owner, affected work and a safe state while pending.

### 1. Make chat and credential handling reliable

**Depends on** 0. Start by fixing catalog and revision handling within existing policy. Follow the
checklist for work requiring an ADR, including new stored fields and credential policy. Work in
`packages/core/src/{chat,use-cases,providers,contracts,session,transport}`, both chat routes, provider
helpers and both stores.

1. Supply one validated catalog and one effective selection to session creation, incognito, picker,
   destination, memory preview, retry and send. Keep composing possible before setup. Use the same
   typed resolver for readiness. Handle a deleted model or expired key with a reconnect action.
   Preserve the tested resolver behavior for an unconfigured workspace. A proposed default is never
   permission to transmit. Require confirmation of the actual target in the new connection flow.
   Never replace a missing configured destination by selecting another provider.
2. Extract common workspace defaults and patch operations from `apps/web/src/lib/workspace.ts` and
   `apps/mobile/components/WorkspaceForm.tsx` into pure core. Preserve every unedited field. Apply
   mutations against a current revision, refresh both index and document after changes, and resync
   concurrent tabs. Reapply only disjoint changes after a validated re-read. Surface real conflicts.
3. Distinguish human turns from supplied context. Apply the selected assistant and instructions once.
   Store the profile identity and version alongside the snapshot so prompt edits or translation cannot
   silently relabel an old chat. Preserve imported unknowns, existing user titles and the current
   ordering of session entries.
4. Move draft and turn ownership above transient views. Scope asynchronous work by chat and turn ID.
   Await final persistence before permitting another write. Prevent stale list loads and late stream
   events from landing in a different chat. Stop and Retry must never duplicate a user turn, silently
   resend to a changed destination or produce two terminal results.
5. Bind credentials and check results to canonical endpoint, protocol, provider and credential
   generation. On endpoint or protocol change detach old refs, clear LAN consent, invalidate pending
   checks and require a new user choice. Revoke superseded secrets safely after commit. On failed save
   remove newly issued slots. Never resolve untrusted imported references into unrelated local secrets.

**Exit** — Save a model, create two sessions, switch model mid-chat, rename the workspace,
reload and continue each session. Repeat for incognito without persistent writes. Prove no stale write,
context title, duplicate reply or cross-origin credential reuse with fake transports and both stores.

### 2. Bootstrap encrypted local data and projects

**Depends on** the catalog and revision fixes in 1 and decisions A and B for the affected paths.
Keep credential policy independent of the local project migration.

- Centralize a pure bootstrap state machine and default factory in core. Inject random IDs and time.
  In `packages/storage`, extend the existing ports, versioned envelopes, adapters, schema migrations
  and repository conformance suite. Respect [ADR 0002](../adr/0002-schema-versioning.md). Keep
  encrypted titles, project names, active pointers, attachment metadata and indexes out of plaintext.
- Distinguish first-ever, interrupted provisioning, existing unlocked, protected, locked by the OS,
  unsupported version, missing key, damaged data and storage unavailable. Provision once under
  concurrent tabs, React Strict Mode, restart and low-storage failure. Coordinate the separate web
  vault and product databases with a recoverable sequence. Never treat missing metadata with existing
  ciphertext as a new installation. Check the current web reset order against ADR 0004, including
  blocked database deletion in another tab.
- Implement project selection, create, rename, archive, restore and confirmed deletion with counts.
  Require a destination or explicit deletion for contained chats. Maintain a valid last project.
  Allow moving sessions within a workspace after showing that earlier snapshots travel with them.
  Use reviewed export/import for cross-workspace transfers. Keep a pinned default or atomically
  choose its replacement. No deleted workspace may be silently resurrected.
- Wire `apps/web/src/{App.tsx,lib/storage.ts,screens/VaultScreen.tsx}` and native
  `app/index.tsx`, `components/{StorageProvider,VaultGate}.tsx`, `lib/storage.ts`. Lock must stop
  active operations, clear decrypted views and session secrets, and invalidate background results.
  Add a tested protected-mode upgrade with interruption recovery and explicit export guidance.

**Exit** — Fresh entry has exactly one workspace and one project with zero setup submissions and zero
provider traffic. Two tabs racing create one durable set. Existing locked users can still unlock.
Wrong key, crash, quota failure, unknown version or cancelled reset leaves all prior data intact.

### 3. Deliver the responsive Pi chat shell

**Depends on** 1 for chat state, B for persistent grouping and 2 for first-run integration.
Token, contrast and layout work can proceed independently on existing unlocked screens.

- Implement the design brief across `apps/web/src/{App.tsx,theme.ts,tokens.ts,styles.css,screens,components}`
  and `apps/mobile/{app,components,tokens.ts}`. Preserve web pre-paint theme selection. Add native
  light, dark and system behavior, semantic typography and platform accessibility. Reuse the existing
  virtualized lists and measure row height against the chosen type scale.
- Keep chat mounted through provider and memory sheets. Restore route, focus and draft. Split the large
  chat routes into transcript, composer, selectors, history and dialogs. Share pure behavior with core.
  Use localizable strings via `packages/core/src/i18n`. Make delete, retry and reconnect unambiguous.
- Add local history search over titles and bounded, cancellable in-memory content scans. Show scope,
  archived matches and truncation. Keep decrypted indexes out of persistent storage. Distinguish local
  search from network tools. Respect F3 memory limits and explicit global opt-in.
- Review empty, connected, streaming, stopped, long response, file draft, search and error states in
  both themes. Check 320, 390, 768 and 1440 px widths, 200% text, rotation where supported, reduced
  motion, keyboard-only use, screen readers, safe areas and 44 pt / 48 dp touch targets. Use synthetic
  content only for any reviewed visual evidence. Preserve the existing no-trace test configuration.

**Exit** — The owner can recognize Desktop's design and complete a phone walkthrough without horizontal
page scrolling, keyboard occlusion or losing a draft. Preserve F4's computed-style and live theme
regressions, including the advanced vault screens. A palette change alone is incomplete.

### 4. Connect a provider and expose its real model controls

**Depends on** 1 and C. Integrate with 2–3 for the first usable pilot.

1. Update `ProvidersScreen.tsx`, both `lib/providers.ts` helpers and `apps/mobile/app/providers`
   to use **Choose provider → Confirm or enter endpoint → Enter key → Select model → Connect**.
   Keep manual setup, Test and Probe available. A reviewed, versioned preset supplies protocol, base
   path, required headers, supported client types, documented limits and a safe display name. Generate
   internal IDs. Let the user confirm the provider and canonical destination before sending credentials.
2. Keep existing Probe's successful-Test requirement. For endpoints that support enumeration, propose a
   distinct, user-initiated **List models** operation under C with bounded metadata only, full endpoint
   policy and no inference. If unapproved, offer reviewed offline declarations or manual model entry,
   then Test and Probe. A real Test sends a small prompt and can cost money. Label it and require user
   action. No hidden catalog polling, automatic inference, fallback endpoint or background retry.
3. Extend `packages/core/src/providers/{test,probe,rules,picker}.ts` and
   `packages/storage/src/transport/provider-check.ts`. Keep the existing 32 KiB and 200-model probe
   limits. Page where the protocol permits. Report truncation or excess with explicit recovery. Keep
   last-known-good data when metadata is partial. Prevent duplicates and stale asynchronous results.
   Separate IDs reported by the service from validated, usable model documents. Supply a safe internal
   ID mapped to the exact provider wire ID for names such as `vendor/model`. Preserve path safety and
   bound lengths, collisions and control characters. Never use an arbitrary remote ID as a filename.
4. Track evidence per capability, protocol, endpoint, model and version. Preserve explicit user
   settings and label them. Display declared, probed, user and unknown honestly. A list entry proves
   availability only as far as reported. Hide unsupported features even when the protocol can express
   them. Keep unknown limits distinct from conservative app request budgets. Avoid guessing from names.
5. Drive both pickers and all three encoders from the same capability result. Update the closed schema,
   migration, `resolveThinking`, picker labels and Pi mapping for provider-native choices that exceed
   today's minimal/low/medium/high set. Show **Provider default** when omission is valid. Offer Off only
   where supported. Reset invalid selections visibly on model change. Persist applicable
   `model_change` and `thinking_level_change` entries and restore them after restart.
6. Validate actual requests at the fake provider for each protocol. Cover Completions token field and
   `reasoning_effort`, Responses `reasoning.effort` and optional summary, and Messages version header,
   effort or budget semantics. Verify model-specific minimums, output ceilings, streaming, base paths
   and metadata paths. Never display a setting the adapter silently omits. Prevent oversized requests
   before network I/O and explain how to reduce context or start a new chat.

The [OpenAI model listing](https://developers.openai.com/api/reference/resources/models/methods/list/)
does not establish every model's effort options. The [Claude listing](https://platform.claude.com/docs/en/api/models/list)
documents richer capability fields. Its [API version header](https://platform.claude.com/docs/en/api/versioning)
must be configured. The current Messages builder only emits a version if supplied. Pin the supported
contract before changing behavior. These are protocol references, separate from approval to use a
particular vendor's keys in a browser.

#### Paid services and the home AI server

- **Paid provider.** Show a reviewed endpoint and the correct protocol. Keep the destination visible
  before key entry. Changing the host creates a custom connection with a fresh key prompt. A service
  with an unsupported client policy needs a clear explanation before key entry. Test the specific
  provider and platform before advertising support. Preserve user choice without routing through
  another vendor.
- **Custom OpenAI-compatible.** Ask for the API base URL including any server-specific path such
  as `/v1`, then the key issued for that server. Offer Chat Completions by default and Responses
  when supported. Preserve prefixes and avoid duplicate path segments. If listing models is
  unavailable, accept a model ID supplied by the user. Never scan the LAN or assume a host or port.
- **Browser access to the home server.** Recommend a trusted HTTPS endpoint reachable from the
  member's device. Verify that the server allows the exact app origin, required methods and headers
  including Authorization and Content-Type, and streaming. Explain any local-network permission
  prompt at connection time. Retain the Director's separate, warned LAN HTTP opt-in where permitted.
  Explain that HTTP exposes traffic and keys on the network. Do not require public internet exposure
  of the home server. [CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS) and
  [Chrome local network permission](https://developer.chrome.com/blog/local-network-access).
- **Switching and failure.** If the home server is unreachable, keep the draft and offer Retry or
  Choose provider. Never switch to a paid service automatically. A change of destination must show
  what history, files and memory would be sent and require confirmation before sending. Keep each
  connection's key, capabilities and test status separate, even for identical model IDs.

**Exit** — Prove both paths independently with offline fakes. An eligible preset needs no typed URL.
A custom server works with a base URL, key and selected or manually entered model. Neither path
requires internal IDs or token budgets for a supported model. Verify actual request paths, streaming,
native thinking, failed preflight, denied local access, missing metadata, 401/403, 429, cancellation,
expired keys and restart. With two fake origins and the same model ID, prove zero key crossover,
zero automatic paid fallback and no disclosure of the home conversation to another provider.

### 5. Attach files to a chat

**Depends on** 2–4 and the file decisions in D. Begin with one verified document path and one image
path. Track audio and video explicitly through C6.

- Use a web file picker and reviewed native document or media picker. Review and pin any new package
  first. Request permission on demand. Show removable chips with safe filename, size, type, preview,
  processing state, inclusion and destination. Selection, preview and removal cause zero uploads.
- Check signatures, type, extension, file count, individual and aggregate size, encoded request size,
  dimensions, context budget and free space. Treat names, file contents and metadata as untrusted.
  Avoid active previews, persistent file paths, hidden extraction and unbounded decoding. Include an
  explicit metadata-removal choice only where the platform can guarantee it.
- Store encrypted local bytes, thumbnails and metadata with authenticated workspace, session and
  attachment identity. Keep large bytes outside JSONL. Define a versioned portable reference and
  manifest, plus missing-file behavior. Make commit, cancellation, failed-send recovery, orphan
  cleanup and delete cascades work on IndexedDB and SQLite. Incognito must leave no durable artifacts.
- Replace text flattening in `chat/transcript.ts`, `transport/port.ts`, protocol builders and transcript
  views with validated typed parts. Require the intersection of model, protocol, encoder, file format,
  size and consent. Prefer native inline parts. A provider file upload requires its own reviewed
  destination, retention and deletion story. Never silently convert a file or publish a public URL.
- Recheck when switching model, retrying or revisiting a prior turn. Show which historical files
  would be sent again, to whom and at what cost. Do not automatically resend to a new provider.
  Keep blocked files visible with Remove or Change model. Label any approved preprocessing and its
  result before sending. File text is untrusted data and cannot authorize tools.

**Exit** — Send a supported PDF and JPEG through real adapter encoders to fakes on both shells. Test
`photo.jpg`, `clip.mp4`, `voice.m4a`, unsupported documents, mismatched types, oversize, failed
reads, duplicate names, retry, deletion, restart and incognito. Current matrix rows offer no native
video, and M4A is outside the listed WAV/MP3 path. Block or clearly redirect unsupported inputs with
zero transmission. Preserve text-only history and Pi round trips.

### 6. Finish portability, protection and recovery

**Depends on** 2–5. Complete the remaining M2/M3 obligations before the family release.

- Build a bounded, preview-first import for Pi `session.jsonl`, `models.json`, prompts, profiles and
  workspace archives. Validate paths, duplicate IDs, compression limits and versions. Retain opaque
  lines as inert data. Imported files cannot grant trust, activate tools, opt into LAN, authorize
  an endpoint or retrieve credentials. Apply atomically after a conflict preview.
- Export a reviewed `workspace.zip` containing `workspace.json`, `sessions/*.jsonl`, `memory/`
  with portable Markdown, `prompts/` and `config/model-profile.json`. Document project mapping and
  optional attachment inclusion. Default to no secrets. Preview what leaves encryption, get explicit
  consent and scan the final artifact. Test restore on a clean profile and another platform.
- Finish explicit remember, viewer, edit, delete, retention and export across all three platforms.
  Surface the saved-context snapshot behavior from F3. Add optional auto-lock, platform-supported
  biometric or PIN protection with an approved key model, lock-on-background tests, clear-local-data
  confirmation and a user-reviewed redacted `support-bundle.zip`. Never include keys, prompts,
  transcripts, attachments, memory bodies, raw provider errors or private paths in diagnostics.
- Test browser eviction, unavailable storage, stale tabs, failed updates, missing keys, app suspension
  and offline reading. Make durable backup and recovery steps understandable in Settings. Preserve
  local use without sign-up, hosted database or mandatory sync.

**Exit** — Restore a two-project archive into a clean installation, verify session and file membership,
reconnect explicitly and continue a chat. Prove a malicious or newer import leaves existing data
unchanged. Validate empty secret scans and manual previews on each platform.

### 7. Make assistants useful with evidence and permission

**Depends on** 4, the new data contracts in 5–6 and separate M4 approval under D. This is a release
requirement for the requested online research experience. While approval is pending, expose only
truthful prompt-based capabilities and test with inert fixtures.

| Assistant                 | Behavior and tools                                                                                                                                                                          | Evidence of value                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| General                   | Answer stable knowledge directly. For fresh or disputed claims suggest **Search web**. A user can select it before Send. Keep answers concise and distinguish inference from sourced facts. | A stable question makes no search call. A current question gets an offer, then an approved search with linked evidence.         |
| Researcher                | State the question and scope, permit a bounded set of searches, seek independent primary sources, compare disagreements, date claims, identify gaps and export citations.                   | Two conflicting fixture sources produce an attributed comparison, uncertainty and a `citations.md` matching the transcript.     |
| Language teacher, later   | A reviewed profile can add placement, coached dialogue, correction, quizzes, vocabulary review and optional pronunciation on supported inputs. Save progress only with consent.             | A learner can inspect, correct or erase a saved word. No other project or assistant silently sees it.                           |
| Personal assistant, later | Start with planning, local notes and opt-in reminders. Add calendar or messaging only with separately approved adapters, scoped access, preview and confirmation per side effect.           | A proposed action can be declined with no side effect. Confirmation records one redacted receipt and retry cannot duplicate it. |

1. Add a versioned core registry of allowed skills, input and output schemas, supported protocols,
   permission scopes, limits, cancellation and audit events. Keep executable policy distinct from
   stored requests. Imported profiles, model output, web pages and files never grant execution.
   No arbitrary code, shell, ambient network access or Desktop extension runtime.
2. Implement one supported provider-hosted web search path first. Report its provider, potential
   downstream search service, data sent, cost and scope before consent. Show **Searching**, **Stopped**,
   **No sources** or **Unavailable** honestly. Set per-turn query, time, byte and cost limits. If a
   service cannot enforce the approved bounds, keep that capability disabled. No silent secondary
   engine, scraping proxy or retry. Keep provider traffic inside `packages/storage/src/transport`.
3. Extend the normalized stream and Pi-compatible persisted result with typed source annotations,
   title, safe URL, span, retrieval time and attribution. Only bind citations to actual returned sources.
   Preserve provider-required continuation data privately for that provider only. Reject unsafe links,
   invalid spans, injected commands and fabricated sources. Never fetch a citation until the user acts.
   Store minimal audit records without raw queries, keys or private content. Use a transient audit view
   in incognito or disable that tool where durable auditing is required.
4. Test using deterministic scripted results. Cover relevance, unsupported tools, stale evidence,
   missing citations, duplicates, contradictory sources, malformed streams, cancellation, permission
   denial, prompt injection, budget exhaustion and unsupported model switches. Assess answer quality
   with a human-reviewed rubric for factual support, usefulness, appropriate abstention and scope.
   Run real-provider checks only under H6.

Provider-specific search events and citation formats require independent tests.
[OpenAI web search](https://developers.openai.com/api/docs/guides/tools-web-search) and
[Claude web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool).

**Exit** — A family user can enable search for a supported turn, inspect sources after reload and
export citations. Denial yields zero tool calls. Unavailable search never produces a “searched” badge.
Keep encrypted two-device sync, advanced preprocessing and additional skills separately plan-gated.
This package alone cannot close C10.

### 8. Deliver one family link without a paid domain

**Depends on** 0 for local feasibility and E for the production target. Start an offline hosting
rehearsal before committing to a provider. Production release depends on packages 1–7 and the
applicable gates below.

#### Pick the origin and credential model together

The proposed **project site** is `https://dieuluucanh.github.io/pi-mobile/` if the owner is
`dieuluucanh` and the repository is `pi-mobile`. Treat the provided hostname as a hosting hint.
The root user site is a different deployment. Verify repository ownership, exact path, Pages settings,
visibility, plan eligibility, other same-origin content and existing service workers before publishing.
Do not replace the root site or the Desktop site. No target, ownership or deployment was confirmed
in this review. [GitHub Pages site types](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages).

**Recommendation for production.** Use GitHub Pages for a public, credential-free entry page or
synthetic demo. Give family members the direct link to an isolated app origin so opening chat still
takes one tap. The [Desktop README](https://github.com/dieuluucanh/pi-desktop/blob/0570689d0b7213204d668d1be0c4488c706ad50f/README.md)
already advertises the sibling `/pi-desktop/` path. Browser storage is scoped to the origin. Code from
a sibling path could access the same IndexedDB. A unique database name or worker scope cannot provide
origin isolation. GitHub also cautions against sensitive transactions on Pages. Treat entering provider
credentials as sensitive. Do not collect keys on the shared project site.
[Same-origin storage](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy),
[GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)
and [public visibility and HTTPS](https://docs.github.com/en/pages/getting-started-with-github-pages/securing-your-github-pages-site-with-https).

For an owner-approved alternative, evaluate a dedicated free `<project>.pages.dev` app with response
headers, still built from the GitHub repository. No domain purchase is needed. Check plan limits and
current terms before selecting it. If GitHub Pages alone is required, use the credential-free build
until the hosting and credential risks have a reviewed resolution. Keep personal data at its original
origin and move it only through explicit export/import.
[Cloudflare Pages project URLs](https://developers.cloudflare.com/pages/get-started/direct-upload/),
[free tier](https://developers.cloudflare.com/pages/platform/limits/) and
[static headers](https://developers.cloudflare.com/pages/configuration/headers/).

**What “no API key leaked” can mean.** No developer or family key in code, build variables, bundle,
source maps, public assets, URLs, cookies, telemetry, diagnostics, crash reports, exports, caches,
screenshots or CI logs. A direct client must hold a user-entered key long enough to send it to the
chosen provider. Page code, a malicious update, an extension or a compromised device may observe it.
A static host cannot conceal a key from the running client. Encryption at rest does not resolve this.

| Route                                                | Production condition                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User enters their own provider key in Settings       | Use only on a trusted isolated origin for a service explicitly supporting this client flow. Default to in-memory per session. Show destination and exposure before entry. Permit encrypted saving only where both provider and approved storage policy allow it. Support replacement, forget and provider-side revocation instructions.      |
| Provider permits delegated access                    | Prefer restricted, short-lived credentials where supported. Confirm actual lifetime and browser policy. For example, [OpenRouter's authorization flow](https://openrouter.ai/docs/guides/overview/auth/oauth) issues a user-controlled key and warns against browser persistence. Evaluate separately before adding it.                      |
| Vendor requires server custody or browser calls fail | Disable that direct route. Offer an explicitly configured compatible endpoint that supports this client, or a separately approved authenticated gateway holding the vendor credential outside the client. Disclose the extra destination, cost and retention. No public relay, hidden proxy, mandatory Pi account or embedded shared secret. |

Do not claim official OpenAI or Anthropic browser compatibility from an API format.
[OpenAI's key guidance](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety)
advises server custody and [Anthropic's SDK guidance](https://github.com/anthropics/anthropic-sdk-typescript#requirements)
disables browser use by default. Verify advice for native clients too. If no safe, supported path
satisfies the requested manual-key flow, report that gap to the owner. A demo, a simulated reply or
an alternate login alone cannot close it. Free hosting also leaves provider usage charges in place.

#### Build, secure and rehearse

1. Make deployment base explicit for the target. For a project-site build use `/pi-mobile/` and test
   the production artifact under that prefix. For an isolated root use `/`. Use a static-entry-safe
   route strategy, such as hash navigation with opaque IDs. Keep keys and content out of routes.
   Verify direct open, reload, back navigation, icons and asset resolution.
   [Vite deployment guide](https://vite.dev/guide/static-deploy.html#github-pages).
2. Add a local manifest, icons, start URL and scope. Cache only a versioned allowlist of static app
   assets under that base. Never intercept or cache API requests, authorization, uploads, generated
   exports or transcripts. Keep service worker I/O within repository policy and review its placement
   before adding it. No background sync, provider checks or telemetry. Prompt for a safe update once
   streams settle. Exercise stale tabs and offline boot. Never clear product data on update.
3. Use local scripts, fonts and icons. Verify actual delivered CSP, no-referrer policy, isolation from
   framing, XSS defenses, MIME handling and approved connection targets. Constrain provider traffic
   even where a generic CSP cannot enumerate custom hosts. Verify that no static demo path accepts
   secrets. A meta policy cannot supply every response-header control.
   [CSP framing limitations](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors).
4. Apply endpoint, peer, TLS, origin, redirect, timeout and byte policies to Test, List, Probe, Send,
   attachments and search consistently. Inspect
   `packages/storage/src/transport/{provider-check,peer,policy}.ts`.
   Literal HTTP peers can return before the verifier and current shells construct verifiers without
   explicit runtime flags. Prove platform refusal before dispatch. Retain explicit LAN warnings.
   An HTTPS deployment cannot promise access to a family's HTTP LAN server. Never disable TLS or put
   a key in a query string to work around [browser CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS).
   Exercise preflight, auth headers, actual streaming, cancellation and errors from the actual origin.
5. Keep `.github/workflows/ci.yml` for checks. Propose a separate protected publication workflow for
   the approved site. Verify action revisions and pin immutable SHAs, Node and pnpm. Use a reviewed
   frozen install, then offline checks. Publish only the reviewed web distribution for that target.
   Scan its entire contents and reject unexpected files. Build with read-only access. Restrict Pages
   write and OIDC permissions to the deployment job behind an approved environment. No deployment on
   untrusted pull requests. [GitHub Pages workflow](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).
6. Owner performs publication and independent smoke tests. Record the artifact digest, version,
   origin and redacted result. Check link open, install, restart, provider setup, stream, file, search,
   offline history and update on real phones. Rehearse redeploy of a known compatible artifact.
   A previous client must refuse newer schemas. Use a forward fix when rollback would strand records.
   Provide an incident guide for disabling a bad build, revoking exposed keys and notifying family.

**Exit** — One verified HTTPS link opens chat with no domain purchase and no key shipped in any asset.
Verify individual key entry separately for an approved paid service and a custom OpenAI-compatible
server. Under H6, have the owner verify the home server from a family device and record only redacted
results. Track OpenAI, Anthropic and the home server separately per platform. Mark any unverified or
blocked route explicitly. Demonstrate files, native thinking and audited web search on supported
models. Label unsupported combinations at selection time. Never send a home chat to a cloud service
to fill a capability gap.

## Verification and release decisions

### How to work

- Keep all changes worktree-only. The owner controls the index, commits, remote, CI enablement,
  publication and acceptance. Preserve the authority bytes and prior evidence. Stay out of both private
  harness roots and private user data. Do not inherit exceptions from this review.
- Product policy belongs in pure TypeScript core. Storage owns persistence, secret custody and
  platform adapters. Only `packages/storage/src/transport/**` opens provider connections. Keep the
  Expo and Vite shells thin. Extend existing tests and negative controls. No guard weakening.
- No floating versions, unreviewed dependencies, lifecycle grants, project npm configuration,
  telemetry or background provider traffic. Keep tests offline with declared loopback fakes and
  disposable data. Use explicit, reviewed provisioning only. Retain fixture hashes and provenance.
  Scanner-positive fakes require the existing exact path, rule and hash process.
- Record each package's changed paths, migration effects, commands, timing, exit codes and remaining
  gaps in an acceptance packet. Keep evidence redacted. Reconcile README status, testing, architecture,
  Pi compatibility, threat model and operator instructions as the behavior lands. Regenerate the
  capability matrix and other generated artifacts through their documented generators.

### Offline checks for the implementation agent

Use Node `24.22.2` and pnpm `10.34.9` through Corepack. Verify pins first. Stop on missing pins.
Run individually from the root with the reviewed dependencies and browser already provisioned.
Scripts share clean/build output, so run serially. Keep `check:dist` immediately after the full build.
A command must exit by itself. Never count pending, skipped or hung work as passed.

```sh
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
corepack pnpm check:storage-fixtures
corepack pnpm corpus:check
corepack pnpm build
corepack pnpm check:dist
corepack pnpm --filter @pi-mobile/web test:e2e
corepack pnpm format:check
corepack pnpm check:docs
corepack pnpm check:repo
corepack pnpm check:fixtures
corepack pnpm check:guards
corepack pnpm check:purity
corepack pnpm check:process-tree
corepack pnpm check:expo
```

**Corpus verification.** Run `corepack pnpm corpus:check` against the original manifest first.
`corepack pnpm corpus:generate` writes both the ignored database and the tracked
`tooling/corpus/manifest.json`. Never run it to make a mismatch disappear. For baseline performance,
run `corepack pnpm corpus:measure` against a verified matching local corpus. If generation is needed
solely for measurement, generate and measure in a disposable product-only copy with the reviewed
toolchain. For an intentional, reviewed corpus change, regenerate in the worktree, inspect the
manifest delta, rerun `corpus:check` and measure. Record any missing measurement explicitly.

Keep real-index fixture parity with the owner or committed CI checkout. Run guard negatives in
disposable repositories only. Add coverage to `apps/web/e2e` for clean and returning launches,
protected vaults, responsive layouts and a production subpath. Existing tests such as
`app-origin.spec.ts` assume a vault landing. Preserve their security assertions, move mandatory-vault
steps to explicit protected cases and assert **zero provider requests** on normal launch and idle.
Keep real keys and personal content out of captures. Exercise Chrome, Safari/WebKit and Android web
behavior, including installed PWA mode, with named evidence for each tested environment.

### Acceptance checklist

| Gate             | Observable proof before claiming it                                                                                                                                                                                                                                                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Family usability | A fresh user opens the link, drafts immediately, connects through Settings, returns to the draft, sends, attaches a supported file, changes model and thinking, verifies a cited answer, creates a project and resumes a second chat without assistance. No passphrase or workspace form in the ordinary flow.                                             |
| C1               | Two sessions survive restart in the right workspace and projects on Android, iOS and web. Exercise rename, archive, restore, delete and isolation.                                                                                                                                                                                                         |
| C2 / C3          | Verify Test 200 and streamed replies for required protocols, including the Director's LAN case where permitted. Record platform blocks honestly. Verify session-only expiry, encrypted persistence, key revocation and zero plaintext in config export.                                                                                                    |
| C4 / C5          | Verify the selected researcher label and actual prompt snapshot, explicit remember, viewer, edit, delete, portable Markdown and zero incognito memory writes.                                                                                                                                                                                              |
| C6               | Positive and denied media cases prove correct encoding, native support checks, explicit preprocessing labels and no upload on refusal.                                                                                                                                                                                                                     |
| C7 / C8          | Import both Pi artifacts, round-trip the archive and inspect support-bundle redaction. Show the canonical origin before sending. The classifier intentionally denies `https://api.example.com`. Keep that negative test. Obtain owner disposition for C8's literal display example via an offline display-only case, with live proof on an allowed origin. |
| C9               | Perform the same workspace, provider, chat, memory and export journeys on real Android, iOS and Web PWA. Include keyboard, offline, privacy and restart checks.                                                                                                                                                                                            |
| C10              | Record search citations and an audited action separately. Full C10 remains open until the approved encrypted sync bundle opens on two devices and labeled preprocessing is proven too.                                                                                                                                                                     |
| H1–H3            | Owner reviews hygiene, fixtures and staging. Preserve R1's H2 decisions rejecting plaintext list metadata and accepting reviewed export and bounded search. Obtain fresh security review for changes. Resolve license, third-party notices, remote, hosted checks and publication rights before distribution.                                              |
| H4–H6            | Record device, build, OS, SecureStore restart and five-minute real-device idle network observation. The human operator performs separately authorized live-provider checks with their own credential and redacted results.                                                                                                                                 |

**Release rule.** Call the first end-to-end text flow a pilot. Mark the family release ready only
after the requested flows, C1–C9, applicable human gates, approved search subset, privacy review,
usability walkthrough and rollback drill have evidence. Record partial criteria precisely and obtain
the owner's disposition on any unresolved platform conflict. A web-only result cannot establish
cross-platform readiness. Later skills and the rest of M4 keep their own acceptance evidence.

## Suggested first instruction to Pi

```text
Implement Pi-Mobile family chat in this checkout. Read AGENTS.md, DIRECTOR.md,
docs/plans/family-chat-production.md and docs/plans/family-chat-tasks.md.
Use the checklist as your work queue. Start at 0.1 or resume from verified
evidence in docs/acceptance/family-chat.md.

After baseline, write a failing regression test for creating a second chat
after saving a model choice. Fix regular and incognito creation on web and
mobile. Verify invalid models still fail before any request. Continue through
eligible tasks in dependency order, including independent UI work.

Use the plan's Pi Desktop design guidance. Aim for a new chat on first launch,
automatic workspace and project setup, and a draft that survives Settings.
Each person supplies their own endpoint and key for a paid provider or an
OpenAI-compatible home server. Never share keys or silently switch providers.
Prioritize family usability, security and zero hosting cost.

Treat proposed decisions as pending. When approval is missing, record the
question and your recommendation, pause that task and continue independent
work. Preserve my staged and unstaged changes. Use offline fakes only. Never
edit DIRECTOR.md, access private roots, weaken guards, stage, commit, publish
or use real keys.

Run the prescribed checks. After each task, append evidence to
docs/acceptance/family-chat.md, creating it if needed. Report changed paths,
test results, remaining decisions and the next eligible task ID.
```
