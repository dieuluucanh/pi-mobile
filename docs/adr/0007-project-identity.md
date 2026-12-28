# ADR 0007: Project identity inside the Workspace boundary

- **Status:** Proposed
- **Date:** 2026-12-26
- **Owners:** F0 contracts (`packages/core/src/contracts`), F1 storage
  (`packages/storage/src/store`, `packages/storage/src/schema.ts`), Web/mobile compositions
  (`apps/web/src/lib/workspace.ts`, `apps/web/src/App.tsx`,
  `apps/mobile/components/WorkspaceForm.tsx`, `apps/mobile/app/workspace/[workspaceId].tsx`)
- **Related:** `DIRECTOR.md` ("Project identity — primary unit: `Workspace` is the portable primary
  unit"), `docs/adr/0002-schema-versioning.md`, `docs/adr/0004-vault.md`,
  `docs/plans/family-chat-production.md` §"B. Organize without introducing another setup form",
  `packages/core/src/contracts/{schema,parse,workspace-upgrade,config}.ts`,
  `packages/core/src/session/`, `docs/pi-compat.md`, `docs/acceptance/family-chat.md` (Entry 2),
  `docs/adr/0006-web-key-custody.md`, `docs/adr/0008-provider-policy.md`

## Context

The family experience needs lightweight grouping ("My chats", "School") without another setup form,
while `DIRECTOR.md` fixes **Workspace** as the portable primary unit, security boundary and export
shape (`workspace.json` + `sessions/*.jsonl` + `memory/` + `prompts/` + `config/model-profile.json`).
Today `packages/core/src/contracts/schema.ts` has a workspace with a flat session index and no
project concept; both shells reconstruct the document on edits and can drop choices (baseline Entry
1 reproductions). Adding projects touches the shared workspace document, both encrypted stores, the
migration framework (ADR 0002), Pi JSONL compatibility, config precedence, memory scoping, exports
and the title/provenance defect — so the whole shape is decided once here instead of piecemeal.

This is a proposal. Nothing is adopted until the owner records a disposition.

## Decision (proposed — pending the owner's recorded disposition)

1. **Workspace stays the portable security and export boundary.** Projects are a lightweight
   grouping **inside** one workspace document. There is no project-level export, encryption scope,
   permission grant or trust boundary; a project never appears as a standalone portable artifact.
   A Pi session maps to exactly one chat, and a chat belongs to exactly one project of its
   workspace.
2. **Identity model.**
   - A stable **local default-workspace pointer** (an opaque workspace id held in the local profile,
     outside the document) records which workspace a fresh launch opens. It is device-local, never
     exported, and never inferred from a display name.
   - Projects have stable opaque **project IDs** (UUID, generated locally), a name, an archive
     state, optional instructions and optional defaults. Session index entries gain a **project
     membership** field. The workspace gains a **project list**, a **default project ID** and a
     **last-active project** pointer; deleting the current project atomically chooses a valid
     replacement. A deleted workspace or project is never silently resurrected.
3. **Forward workspace revision.** A new product workspace `schemaVersion` adds the project list,
   default project ID and per-index-entry project membership, following ADR 0002: pure one-way
   upgrade function, full revalidation, as-shipped fixture, refuse-closed on newer versions, no
   downgrade. **The Pi session JSONL header/version stays independent** of the product
   `schemaVersion` and of the storage database revision (ADR 0002 Decision 2 unchanged); session
   payload bytes are not edited by this migration. All encrypted (ADR 0004 record binding), so no
   plaintext project names, pointers or membership leak; database-structure upgrades stay separate
   from transformations that need an unlocked vault.
4. **One-time default-project migration.** For **every** existing workspace, the upgrade generates
   exactly one default project (display name "My chats"; the name is ordinary renameable metadata)
   and assigns every original session-index entry to it exactly once. The migration preserves
   workspace and session IDs, ordering, titles, archive flags, source links, prompt snapshots,
   trust, model choices, memory and unknown Pi lines; untouched Pi payloads stay byte-identical. It
   is idempotent under restart and failed-upgrade recovery. **Existing workspaces remain separate:
   workspaces are never merged by display name or any other heuristics.**
5. **Config precedence with a documented project overlay.** The existing precedence
   global → workspace → use case → session (`packages/core/src/contracts/config.ts`) is unchanged.
   **Project defaults resolve as a documented overlay inside the workspace layer** — they can
   narrow, never widen, what the workspace allows: the workspace remains the permission ceiling for
   provider/endpoint reach, tools, LAN consent, trust and memory scope.
6. **Safe defaults for every new workspace and project** (recorded here so no shell invents its
   own): use case **General**, memory **off**, global memory access **off**, trust **untrusted**,
   empty instruction bundle, **provider default** reasoning, **no tools**, **no preprocessing**,
   **no LAN consent**, and **no selected endpoint or model until the person configures one**. A new
   project may inherit the workspace's already-chosen model with its destination visible.
7. **Per-chat destination switching.** Switching provider/model/thinking in a chat is scoped to
   that chat session. Persisting a choice as the project/workspace default requires the explicit
   **"Use for new chats"** action. An old chat's destination never changes because another chat
   switched, and changing a live chat's destination requires the ADR 0008 confirmation that shows
   what history, files and memory would go to the new destination.
8. **Project context is separate from chat context.** Adding a file or note to one chat does not
   attach it to the project. Workspace-wide memory injection requires an explicit choice with the
   scope shown; the F3 snapshot semantics are preserved and the UI warns that deleting a source
   memory does not erase earlier chat snapshots. **Incognito** chats inject no memory and create no
   durable chat records, search-index entries, remembered choices or files.
9. **Trusted context provenance (fixes the title defect).** Under the new session version,
   injected context entries are stored with **trusted local context-entry IDs, separate from
   user-authored entries**; titles and previews derive only from authored turns at create and
   append time; framed context stays in the authorized transport snapshot only; arbitrary imported
   text is never classified by delimiter matching. The active assistant/profile identity **and
   version** are stored alongside the prompt snapshot instead of being re-derived by matching
   prompt text, with a frozen exact-match legacy mapping for pre-existing chats and `Custom` kept
   for edited prompts. Existing payloads are never rewritten.
10. **Export and import shape.** `workspace.zip` keeps its Director shape; `workspace.json` carries
    the project list, default ID and per-session membership under the new `schemaVersion`, and
    export/import **documents the project mapping** (a project is metadata inside the workspace
    archive, not a separate file). Import of an older, project-less archive applies the same
    one-default-project migration; imported documents grant no capabilities (ADR 0002), and a newer
    version is refused closed. Memory export stays portable Markdown at workspace scope.

## Migration behavior

Summary of Decisions 3–4 and 10: forward-only product workspace revision bump with ADR 0002
mechanics; one default project per existing workspace assigned exactly once; Pi JSONL bytes and
session/header versions untouched; idempotent, recoverable, refusal-closed; both stores
(IndexedDB and SQLite) prove it through the extended conformance suite; no plaintext metadata;
`docs/pi-compat.md` and previously shipped catalog/config documents are reviewed together with the
shared `PRODUCT_SCHEMA_VERSION` change.

## Security and privacy impact

- No new plaintext surface: project names, default/last-active pointers and membership live inside
  the existing encrypted record bindings (ADR 0004 Decision 8; a new record kind is **not** needed
  because projects live inside the workspace document).
- The workspace stays the permission ceiling, so a project cannot silently gain tools, LAN, trust
  or memory authority; imports and unknown Pi lines grant nothing.
- Context provenance closes the defect where supplied notes became a conversation title and prevents
  imported text from being mistaken for user authorship.

## Affected plan steps

From the plan's Owner decision gates table: **plan steps 8, 10, 11, 12 and 17** (title/assistant
provenance; project membership + migration; boot to blank draft; project management; unified
capability/persistence fields).

## Safe state while this decision is pending

- **Blocked:** any persisted project schema/metadata, the migration, project UI, "Use for new
  chats" persistence, per-chat destination persistence, context-provenance session fields. Steps
  8, 10, 11 (project parts), 12 and 17 stay paused, not completed.
- **Continues:** current workspace identity and selection semantics while steps 4–6 fix stale
  writes, catalog resolution and drafts (ungated); name-only project UX mockups without
  persistence; the shared pure workspace-builder extraction can land as behavior-preserving
  refactors that keep today's document shape.

## Approval

**None recorded.** This ADR is **Proposed**. No human approval is implied by its existence, a
passing test or check, or any plan or Builder document. Adoption requires the repository owner to
record a disposition (approve / reject / amend) in `docs/acceptance/family-chat.md`. Because it
changes shared documents, the review must cover the schema, parser, migration, known paths, public
exports, fixtures, exports and previously shipped catalog/config documents together.

## Alternatives not taken

- **Project as the portable unit (project-level export/encryption/trust).** Refused: contradicts
  the Director's Workspace-is-primary-unit decision and fragments the security boundary.
- **Projects as a side table outside the workspace document.** Refused: it would export without its
  grouping, break single-document atomicity/revision control, and tempt plaintext metadata.
- **Heuristic workspace merge or default assignment by display name.** Refused: name collisions
  would silently mix two people's histories; identity is by opaque ID only.
- **Reusing the Pi session header version for the product bump.** Refused: ADR 0002 keeps the three
  versions independent on purpose.
- **Silently making the first typed-chat model choice the workspace default.** Refused: defaults
  are an explicit "Use for new chats" action, per the plan's per-chat isolation rule.
- **Deriving assistant labels from prompt text as today, permanently.** Refused: prompt edits or
  translation relabel old chats; the frozen legacy mapping exists only so old payloads stay
  readable without rewriting them.
