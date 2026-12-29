# Architecture

This document describes how Pi-Mobile is put together: package ownership, the single contract
authority, the Pi JSONL codec, capability and endpoint policy, security boundaries, the storage and
key model planned for F1, versioning and migration rules, transport confinement, the Web caveat, and
the evidence workflow. Product authority is [`DIRECTOR.md`](../DIRECTOR.md); this document explains
the implementation shape and does not redefine scope or acceptance.

Related documents: [`threat-model.md`](../threat-model.md) (assets, trust boundaries and the T/I
catalogue), [`docs/pi-compat.md`](pi-compat.md) (Pi compatibility and mapping), the ADRs under
[`docs/adr/`](adr/) (0001 tooling, 0002 schema versioning, 0003 `SecretRef`, 0004 vault, 0005 peer
policy, 0006 web key custody, 0007 project identity, 0008 provider policy, 0009 attachments, 0010
search scope, 0011 hosting), [`docs/pwa-shell.md`](pwa-shell.md),
[`docs/publication-runbook.md`](publication-runbook.md), [`docs/acceptance/F0.md`](acceptance/F0.md)
and the final family-chat record in [`docs/acceptance/family-chat.md`](acceptance/family-chat.md).

## 1. Package ownership

The repository is a TypeScript monorepo with one pure-TS core and thin platform shells.

| Path               | Owns                                                                                                         | Runtime rule                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `packages/core`    | Contracts, precedence, the Pi JSONL codec, security primitives, endpoint classification, capability table    | Pure, portable, I/O-free; no product runtime, no network, no platform APIs       |
| `packages/storage` | Persistence ports and typed errors, database/object-store schema, the vault, repositories, platform adapters | Neutral root entry; `./web`, `./expo` and `./node` are isolated platform entries |
| `apps/mobile`      | Expo shell (Expo Router): renders UI, calls core, wires platform adapters                                    | Platform adapter only; no product behaviour                                      |
| `apps/web`         | Vite + React PWA shell                                                                                       | Platform adapter only; no product behaviour                                      |
| `tooling`          | Guards and generators (clean, dist/purity proof, capability matrix, process tree, Expo)                      | Node scripts with an explicit builtin allowlist                                  |

**`packages/core` purity and the no-product-runtime rule.** All product behaviour lives in core: the
UI shells render and call it. Core compiles with `lib: ["ES2022"]` and `types: []`; it may not import
Node builtins, DOM globals, React or any platform module, and it may not use `process`, `fetch`,
`XMLHttpRequest`, `WebSocket`, `EventSource` or `sendBeacon`. The ESLint configuration enforces this
with a flat-config rule set whose negatives are proven by `check:purity` against disposable in-memory
snippets, not by trusting the rule object. The `check:dist` proof confirms the built output contains
no test support and no forbidden import. Core does no I/O: callers pass text and data in and get
typed results back.

**`packages/storage` owns the persistence ports.** F0 had no storage implementation; F1 adds it
with the platform adapters (SQLite on mobile, IndexedDB on web, the key vault) and the neutral
interfaces they implement in `packages/storage/src/ports.ts`. The ports live in storage, not in
core, because they name platform capabilities (`SQLiteDriver`, `SecureKeyStore`, `CryptoPort`,
`KdfPort`); `packages/core` keeps the stored document shapes and all policy and never imports
storage. A platform adapter may use platform APIs; product decisions still belong to core. See
[ADR 0004](adr/0004-vault.md).

## 2. One schema authority and precedence

`packages/core/src/contracts` is the single schema authority. Raw Zod schemas stay internal to that
directory; the package publishes inferred types, fixed constants and typed `parse*`/`resolveConfig`
entry points only. There is no second validator, no parallel TypeScript interface that can drift
from the schema, and no hand-written shape check outside it.

- **Versioned documents** are the workspace manifest, a config layer and the config catalog.
  Provider, model, profile and memory are entity records embedded in a versioned document; a
  standalone copy must be wrapped by a versioned document owned by a later milestone.
- **Precedence** is `built-in → global → workspace → use case → session`, applied by
  `resolveConfig`. Project defaults are a documented overlay inside the workspace layer (ADR 0007);
  the workspace remains the permission ceiling. Omitted inherits, explicit `null` clears where the
  field allows it, and an explicit value replaces as a unit. Fallback arrays replace (including with
  `[]`) and never concatenate. Thinking `enabled`/`level` inherit independently. A memory request may
  not exceed the workspace `memoryScope` ceiling, and no request or policy flag grants capture or
  global access.
- **Closed merge.** Whole provider records, URL, LAN consent, credential refs, trust, workspace scope
  grants and execution permission are outside the merge; a strict layer object refuses them.
  `execution` is always `false` in a resolved v1 config.
- Every input is own-data normalized before it is read, validated again after projection, and the
  entire resolved result is validated last. Failure is a `ContractError` with a stable code and a
  sanitized path; unknown key names are masked.

See [ADR 0002](adr/0002-schema-versioning.md) for the versioning decision.

## 3. The single JSONL codec

`packages/core/src/pi` is the one Pi-compatible session JSONL codec:
`decodePiSession(text)` and `encodePiSession(document)`. It is portable, ES-only and I/O-free, and
it is the only place that decides what a Pi session line means.

- One bounded JSON grammar pass runs on both directions **before** `JSON.parse` can collapse
  fields. It refuses malformed JSON, duplicate decoded keys (escaped spellings included), unsafe
  own keys (`__proto__`, `constructor`, `prototype`), and depth/node/string/collection/byte/entry
  budget breaches.
- Known entries (`message`, `model_change`, `thinking_level_change`, `compaction`) are validated
  and materialized; every other record kind and every unknown field is retained losslessly as an
  opaque raw line.
- Numeric tokens are checked for exact representability; a value-changing round trip is refused
  rather than silently rounded.
- Decode never returns a partial document and never demotes a malformed known record to an opaque
  line. Errors are typed (`code`, 1-based `line`, safe `path`, fixed `detail`, optional sanitized
  `cause`).

Archives, multi-file import, corpus budgets and export scanning are not the codec's job. F5 owns the
import/export flow. See [`docs/pi-compat.md`](pi-compat.md) and
[`packages/core/src/pi/README.md`](../packages/core/src/pi/README.md).

## 4. Capability table versus model support

`packages/core/src/capability/matrix.ts` is the single exhaustive table for the three supported
protocols (`openai-completions`, `openai-responses`, `anthropic-messages`) and the five modalities
(`text`, `image`, `audio`, `video`, `file`). It has exactly one cell per protocol × modality pair,
and the closed tuples make a missing or renamed cell a compile error.

The table reports **two independent axes**:

- **Protocol affordance** (`supported`, `conditional`, `unsupported`, `unknown`) is what the pinned
  protocol artifact defines. `unknown` is not permission.
- **Model support** (`model-dependent`, `unknown`, `not-applicable`) is what a selected model may do.
  A protocol affordance is never a model support claim.

Each row also carries application fallback budgets (context and maximum output tokens). These are
deliberate application limits for request shaping, not claims about a model's real window, and
`maxOutputTokens <= contextTokens` always holds. `docs/capability-matrix.md` is generated from this
table and never edited by hand; `check:docs` runs the generator's self-test and then verifies the
checked-in bytes.

## 5. Endpoint classification and peer verification

`packages/core/src/endpoints` classifies a provider endpoint totally and offline: no DNS, no
`fetch`, no sockets, no environment reads. It reuses the shared structural authority reader from
`contracts/authority.ts`, so userinfo and ambiguous-authority refusals happen once, before WHATWG
normalization can erase an `@` or repair a backslash.

The ordered kind table (`invalid`, `credentials`, `metadata`, `linkLocal`, `loopback`,
`privateLiteral`, `lanName`, `ambiguousName`, `specialUse`, `public`) decides each endpoint:

- Cloud metadata and link-local addresses, malformed or ambiguous authorities, literal userinfo and
  special-use hosts are denied.
- Loopback allows HTTP or HTTPS. Private literals and `.local` names allow HTTPS, and HTTP only with
  explicit `allowLanHttp` consent **on the same effective provider record**, plus a `lan-http`
  warning. Public endpoints deny HTTP even with consent.
- Unqualified or LAN-like names that a resolver search domain could reparse are denied outright.
- `requiresPeerVerification` is reported for allowed endpoints whose host is a name (and for
  loopback/LAN forms as classified); a denied endpoint never connects and reports `false`.
- The only displayable URL is the canonical `origin` (scheme, normalized host, explicit non-default
  port). It never contains userinfo, path, query, fragment or a raw parser error.

Consent is read only from the effective provider record paired with its own `baseUrl`; a fallback
never inherits another record's consent. **An allow is not authorization to connect.** Transport
enforcement, redirect checks, connected-peer verification, fresh consent on endpoint edits and
fail-closed behavior when verification cannot run belong to F2.

## 6. Scanning and redaction boundaries

`packages/core/src/security` provides bounded, I/O-free building blocks. The boundary matters:

- **Own-data normalization** produces fresh inert values from own data descriptors only. It refuses
  accessors, prohibited keys, cycles, exotic prototypes, non-finite numbers and budget breaches
  without invoking caller code.
- **Redaction** (`redactText`) shapes diagnostics: credential headers/options, bearer tokens, PEM
  private keys, URL userinfo, JWTs and known token prefixes become fixed markers. It is best-effort
  and **not proof of absence**.
- **Export scanning** (`scanExportText`) decides whether a complete export payload may leave the
  app. It requires `completeness: 'complete'` and in-budget text, reads the envelope through own
  data descriptors, and reports findings as fixed rule IDs with offsets and lengths, never matched
  text. `isCleanScanResult` is the only cleanliness test: a refusal, any finding or a truncated
  finding set is not clean.
- **File I/O and byte budgets** belong to the repository/fixture wrapper (`tooling`), which owns
  strict UTF-8 decoding, per-file and per-corpus caps, and complete-read verification. Core never
  reads a file or a partial prefix.
- Deliberately scanner-positive payloads live only under `fixtures/security/**`, authorized by a
  reviewed exception table, never by extension or directory.

F2/F5 call the scanner before default exports; F1 owns vault ownership checks. A clean scan is a
conservative signal, not a proof that no secret exists.

## 7. The test sentinel

Product code is network-free, and tests prove it instead of assuming it. The test-only network
sentinel (`packages/core/src/test-support/network-sentinel.ts`) replaces `fetch`, `XMLHttpRequest`,
`WebSocket`, `EventSource` and `sendBeacon` in the test realm with functions that throw a typed
`NetworkSentinelViolation` carrying only the fixed API name. An accidental network use fails loudly;
it cannot silently pass. The sentinel is excluded from the production build, must stay out of
`dist`, and importing it from product code is refused by ESLint. Tests also run offline: no provider
calls, no registry calls, no telemetry.

## 8. Storage: F1 SQLite, IndexedDB and the platform entry split

`packages/storage` is the persistence package. Its root entry is neutral (ports, typed errors, the
schema registry, the vault state machine and the repositories); `./web`, `./expo` and `./node`
export only their own adapters, so the Web bundle never includes Expo, SecureStore or the noble
adapter and the mobile bundle never includes IndexedDB or `node:sqlite`.

- **Mobile:** `expo-sqlite` on the platform store, with `PRAGMA foreign_keys` asserted on open.
- **Tests and Node tooling:** Node 24's built-in `node:sqlite` (`DatabaseSync`), wrapped by the
  promise-based `SQLiteDriver`. It is the Node-side test driver, not a product runtime dependency.
- **No `better-sqlite3`.** It is a native addon with an install script; the lifecycle allowlist is
  empty and no native build is granted.
- **Web:** IndexedDB for the browser store, using the same logical revision steps through
  `onupgradeneeded`.

The tables and object stores hold only ciphertext, opaque ids and a revision: `meta.schema_revision`,
encrypted `workspaces`, `sessions`, `vault`, `memory` (revision 2), encrypted provider catalog/secret
rows (revision 3), encrypted attachment manifests/metadata/blobs (revision 4) and append-only
encrypted `search_audits` (revision 5), plus workspace/session/audit indexes. There is **no plaintext
title, archive flag, timestamp, endpoint, secret, filename, MIME type, query or page content
column**. A database with no revision row is _fresh_, not "version 0": it is initialized at the
current revision (5) by running every step in one transaction. An older database is migrated forward
one step per exclusive transaction; a newer, downgraded or invalid revision is refused with
`UnsupportedSchemaVersion` and never partially read.

Session payloads are **Pi JSONL** documents (header plus entries) produced and consumed only through
the F0 codec, and stored as separate encrypted records. The workspace document holds the session
index (ids, titles, archive flags, timestamps), so listing decrypts only the small index and never a
JSONL payload. Every record is AES-256-GCM ciphertext with the canonical AAD
`domain=pi-mobile, kind, id, revision`; workspace documents are parsed with
`parseWorkspaceDocument` before encryption and after decryption, and payloads only through the Pi
codec, so the core contracts stay the single schema authority. Workspace isolation is part of the
record identity: a session id is `<workspaceId>/<sessionId>` in the AAD.

Validated provider-hosted search citations are stored only as strict versioned metadata on the
assistant Pi message (`piMobileCitations`, schema version 1) with title, safe http(s) URL, UTF-16
span inside the returned text, caller-supplied retrieval time and attribution. Only citations bound
to actual returned provider sources are persisted; uncited messages omit the key, so text-only
payloads stay byte-identical. Invalid/unknown/tampered metadata is refused inert on read, survives
archive/JSONL round trips only when valid, and feeds both the per-message accessible transcript
source list and the deterministic `citations.md` export. `Search web` is disabled by default, uses
the approved OpenAI Responses provider-hosted path only, requires explicit per-turn consent and
disclosure (provider, downstream search service, data sent, cost/retention, bounds), enforces the
client/provider call/time/byte limits, and is disabled in incognito. The minimal redacted search
audit lives in the separate revision-5 encrypted `search_audits` table (append-only, opaque
session/turn refs, provider id, tool/version, timestamp, outcome, bounded counts and cost bucket
only) and is inspected read-only in the Support/Privacy surface without raw queries, keys or page
content. Live-provider shape and enforceability remain owner gate **H5**; if bounds cannot be
enforced the path stays disabled (ADR 0010).

**Port ownership.** `packages/storage/src/ports.ts` declares the neutral interfaces
(`SQLiteDriver`, `CryptoPort`, `KdfPort`, `SecureKeyStore`, `WorkspaceRepository`,
`SessionRepository`, `SecretVault`, `Vault`). They live in storage because they name platform
capabilities; core owns the stored document shapes and policy and never imports storage. This is an
explicit F1 decision recorded in [ADR 0004](adr/0004-vault.md).

**Native archive save port.** `packages/storage/src/archive/native-save.ts` owns the pure
orchestration and injectable `NativeArchiveSavePort` for saving previewed `workspace.zip` and
redacted `support-bundle.zip` bytes into a user-chosen folder. The thin Expo adapter in
`apps/mobile/lib/native-save.ts` maps it to the already-approved `expo-file-system` 19.0.24
`Directory.pickDirectoryAsync`, directory listing, `Directory.createFile(...,
'application/zip')` and `File.write(Uint8Array)` APIs. The picker runs only on explicit user
confirmation; cancellation is silent, an existing archive name is refused without overwrite,
post-write existence/size is verified, only a newly created partial file is cleaned up on failure,
and results/errors carry the archive filename only (never filesystem paths or URIs). Physical
Android/iOS folder-picker evidence remains gate **H4** and is not claimed.

Stored data is encrypted where DIRECTOR.md requires it: sensitive records at rest, with secrets
never in plaintext.

### Corpus, Playwright and browser provisioning

- **Corpus:** `tooling/corpus/generate.mjs` deterministically generates 10 workspaces × 50
  sessions (500) with fixed ids/timestamps and a generation-only nonce source, writing
  `artifacts/corpus/**` (git-ignored) and a checked-in manifest of canonical logical hashes. The
  manifest is never compared by raw SQLite file bytes, whose header embeds the library version.
  `corpus:generate`, `corpus:check` and `corpus:measure` are the scripts; the page size is 50.
- **Playwright:** `@playwright/test` is an exact-pinned dev dependency of `apps/web`. The config is
  Chromium-only, one worker, no device projects and no visual snapshots, with `vite preview` on a
  fixed strict port. Nineteen spec files cover app origin, first run/returning boot, shell/appearance,
  sessions/projects, providers/models, thinking, streaming, attachments, memory, incognito, local
  search, privacy/support, import/export transfer, web search consent/citations/audit, PWA shell and
  the first-family loopback journey (87 Chromium tests in the row-8 run). `test:e2e` builds core,
  storage and the Web app first, so it is self-contained on a clean tree; fake-provider traffic is
  bound to declared loopback origins.
- **Browser provisioning:** the Chromium binary is not an npm dependency; it is installed from the
  Playwright CDN with `corepack pnpm --filter @pi-mobile/web exec playwright install chromium` (add
  `--with-deps` on a fresh Linux host). `onlyBuiltDependencies` stays empty and no `postinstall`
  script is added. Hosted CI is authored but **not run** in this environment.

## 9. The memory engine (F3)

Memory is a first-class encrypted record type with one pipeline:

`MemoryRef -> getMemory -> decodeMemoryDocument -> scanMemoryRecords -> MemoryScanResult ->
buildMemoryContext -> MemoryContext`

The pieces live in `packages/core/src/memory/**` (portable codec, policy, scan and context) and
`packages/storage/**` (the encrypted repository); the shells only render and call them.

### Codec and logical path

One record is one logical Markdown file, `memory/<id>.md`, encoded and decoded by
`packages/core/src/memory/codec.ts` (`encodeMemoryDocument`/`decodeMemoryDocument`, with
`memoryLogicalPath`/`parseMemoryLogicalPath` owning the path mapping). The document is a `---`
opener, frontmatter, a `---` closer and an opaque body; the body is returned verbatim and is never
trimmed or re-wrapped, so Markdown and a `---` inside it survive. The frontmatter is a deliberately
small YAML subset (plain/quoted scalars, two-space nested mappings and `- ` sequences) with fixed
limits (1 MiB document, 64 KiB frontmatter, 256 lines); anchors, aliases, tags, flow collections,
block scalars, comments, tabs and duplicate keys are refused. It is converted to a plain object and
then validated by `parseMemoryDocument`, so `memorySchema` stays the only shape authority. The path
helper refuses `..`, separators inside the id and absolute paths.

### Encrypted records

`MemoryRepository` (`packages/storage/src/ports.ts`) stores the encoded document as AES-256-GCM
ciphertext in the existing `memory` table/object store: `memory_id` is the primary key,
`workspace_id` is the owning workspace, and only nonce, ciphertext, tag and revision accompany
them. There is no plaintext title, scope, tag or body column, and `listMemoryRefs` returns only
`{ workspaceId, memoryId, revision }`. The AAD is
`{ kind: 'memory', id: '<workspaceId>/<memoryId>', revision }`, so a ciphertext cannot be swapped
across ids, workspaces, revisions or record kinds. `memory_id` is one namespace across workspaces:
`createMemory` fails closed with `Conflict` instead of overwriting. `getMemory` builds the AAD from
the stored revision, so a stale ref is a `Conflict`, never a misleading authentication failure.
Workspace deletion explicitly deletes its memory rows before the workspace row (the FK cascade is
not relied on).

A global record is stored under the workspace that created it; its `scope: { kind: 'global' }`
lives inside the encrypted document, never in a plaintext column. Another workspace sees it only
through an explicit all-workspaces `listMemoryRefs()` plus the same bounded decrypt scan, when its
`policy.allowGlobalMemory` is true and the user explicitly includes global memory.

### Bounded scan and prompt context

`scanMemoryRecords` decrypts through `memoryDocumentSource` one record per iteration and stops
before a record would exceed **500 records or 16 MiB of decrypted body bytes**, whichever comes
first. It decodes one document at a time, keeps only bounded scalar summaries and at most
`MEMORY_CONTEXT_MAX_BYTES` of body text, drops each decoded document after the iteration, reports
truncation, and always closes the iterator. An undecodable record becomes an `unreadable` entry and
never aborts the scan or overwrites another record.

`buildMemoryContext` renders at most one delimited user-role message. A notice states that the
material is remembered context, not instructions, and cannot override the system prompt; both
delimiters are escaped in every interpolated field (id, scope, title, tags, body), so a record
cannot close the block. Ordering is pinned first, then `provenance.createdAt` descending, then id.
The fixed 32 KiB budget is measured on the **final rendered text** in UTF-8 bytes, so notice,
framing and every field count together; records that do not fit are dropped and truncation is
reported. Instruction-shaped memory remains data inside the block.

### Snapshot semantics

Memory context is a snapshot persisted in the session payload when the chat is created. Editing or
deleting a memory record therefore does not rewrite copies already inside old sessions; a new chat
reads the current records. Rebuilding the context per turn is deliberately not done, so the
existing deterministic prompt-snapshot design is unchanged. A normal chat turn with no remember
action performs no memory write.

### Consent, policy and incognito

`resolveMemoryAccess` applies the workspace `memoryScope` as a ceiling to the request:
`min(requested, ceiling)`, `off` denies all, and global reads additionally require
`policy.allowGlobalMemory` **and** an explicit `includeGlobal`. A memory request never enables
capture or writes, and `allowGlobalMemory` alone never widens the ceiling.

`rememberMemory` is the only write path: it validates the document, refuses incognito, a scope of
`off`, a global document without global access and a workspace document for another workspace
(without calling the repository), and otherwise writes exactly once. The UI remembers only through
a preview dialog (title, body, scope) with explicit Save/Cancel; global scope is offered only when
it is allowed.

**Incognito is an ephemeral chat, not a persisted flag.** It creates no session row and no
session-index entry, is held in component state (Web) or a module-level map keyed by session id
(mobile), injects no memory context, offers no remember action and performs no memory write.
Leaving it discards it after an explicit confirmation; a reload or deep link with no in-memory
entry is an ended chat.

### Retention

A record lives until the user deletes it. Pinned records are exempt from "delete all unpinned".
Workspace deletion cascades every record stored under the workspace and vault reset destroys all
records. There is no age/count expiry and no silent eviction; a per-workspace retention policy is
deferred (it would need a persisted field, a fixture, a migration and a fail-closed proof).

## 10. The key model

F1 owns the vault (`packages/storage/src/vault`). Two platforms share one envelope format, one state
machine and one policy, but not one key source ([ADR 0004](adr/0004-vault.md)):

- **Mobile: SecureStore-only.** The random 32-byte data key lives in `expo-secure-store`, backed by
  the OS keystore (iOS Keychain / Android Keystore). The envelope stores only an opaque `keyHandle`
  and a verifier. iOS reads/writes use `keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY`; Android
  excludes the store from Auto Backup through the `expo-secure-store` plugin
  (`configureAndroidBackup: true`). Hermes has no KDF, so a passphrase envelope is refused on native
  with `VaultUnavailable('no-kdf')` instead of a weaker fallback.
- **Web history key (ADR 0006 amendment):** a fresh profile auto-provisions encrypted local
  history under an origin-scoped, non-extractable history key kept as a handle in IndexedDB; the data
  key lives only in page memory for the session and no passphrase wizard blocks chat. The history
  key can never decrypt a persistent provider credential.
- **Web passphrase vault:** persistent provider keys and optional protected history use a separate
  passphrase vault. The KEK is PBKDF2-HMAC-SHA-256 (600 000 iterations for new envelopes, never below
  100 000) over a random 16-byte salt and wraps the data key; the passphrase is never persisted. AES-256-GCM
  comes from WebCrypto. The envelope lives in a dedicated IndexedDB database, separate from the
  product store. An existing passphrase vault is detected and kept protected, never auto-converted
  or mixed with the history key; a temporary chat is offered while it is locked.
- **Confirmed creation.** Creating a vault requires the exact passphrase confirmation (or the key
  material) before anything is written.
- **Fail-closed wrong passphrase.** A wrong passphrase is `WrongPassphrase` and nothing is decrypted;
  there is no retry-with-default, no partial decrypt and no plaintext fallback. A tampered record is
  `RecordAuthenticationFailed`; a broken verifier is `VaultCorrupted`.
- **Separately confirmed destructive reset.** `reset('reset-vault')` is a distinct, explicitly
  confirmed operation, not a side effect of a failed unlock. It deletes the envelope and every
  protected record in one transaction (and the SecureStore key on mobile), and the confirmation says
  so.
- **Lock destroys the live key.** `lock()` zero-fills and drops the data key; later operations fail
  with `VaultLocked`.
- **No plaintext fallback.** If the cipher, KDF or key cannot be obtained, the app refuses rather
  than storing plaintext.

The native cipher is `@noble/ciphers` 2.5.0 (exact pin, lockfile integrity recorded in ADR 0004)
implementing `CryptoPort` only; WebCrypto implements both `CryptoPort` and `KdfPort`. `CryptoPort`
never accepts a caller nonce, and `encodeAad({ domain: 'pi-mobile', kind, id, revision })` is the one
canonical AAD encoder shared by every adapter.

**Distinction from a session-only provider secret.** A provider secret can be entered for the
session only: held in memory for the life of the process and never persisted. It is not a vault
entry, does not unlock data at rest, and does not become a `SecretRef`. A durable provider secret is
stored encrypted by the user's choice and referenced by an opaque `SecretRef` (`sref_…`) that is not
itself a credential. Neither path ever writes plaintext into a document, log, diagnostic or export.
See [ADR 0003](adr/0003-secret-ref.md).

## 11. Versioning: three independent versions

| Version           | Owner                     | Meaning                                                                                 |
| ----------------- | ------------------------- | --------------------------------------------------------------------------------------- |
| Product schema    | `packages/core/contracts` | `schemaVersion: 2` (`PRODUCT_SCHEMA_VERSION`) for workspace/config/catalog documents    |
| Pi header         | The Pi session format     | Pi's own `version: 3` in the session header; no Pi tag is encoded in a product contract |
| Database revision | F1 storage                | The adapter's own migration revision, independent of both above                         |

Package version is independent too. A Pi upgrade does not bump the product schema, and a database
migration does not change either document contract.

## 12. Forward migration, as-shipped fixtures and fail-closed refusal

- **Forward migration only.** A document is upgraded explicitly to the current version and then
  fully revalidated. The shipped `schemaVersion: 1` → `2` workspace upgrade adds the project list,
  `defaultProjectId`/`lastActiveProjectId` and exactly one `projectId` membership per session entry,
  creating one renameable "My chats" project per existing workspace and preserving every original
  field, session index entry and Pi JSONL payload byte-identically; workspaces are never merged by
  display name. A legacy record read from an unlocked store migrates once and persists atomically
  against its expected revision; database-structure revisions stay separate from that vault-dependent
  transform. The `schemaVersion: 0` → `1` workspace upgrade remains the F0 test contract: it copies
  only the closed v1 allowlist, defaults unknown `trust` to `untrusted` and unknown `memoryScope` to
  `off`, drops v0-only locations such as `allowLanHttp`, and replaces `policy` with harmless defaults
  so no v0 document can carry consent, a memory grant or execution permission forward. The input is
  never mutated. v0 is an upgrade contract, not a claim that v0 shipped.
- **One as-shipped fixture per persisted shape.** Each shape that can exist on disk keeps a fixture
  of exactly the bytes an earlier release wrote, so an upgrade is tested against real history rather
  than a reconstructed document.
- **Fail-closed on newer data.** A numeric version newer than the supported one returns
  `UnsupportedSchemaVersion` (`newer-version`); a missing version is `missing-version` and a
  negative/non-integer version is `invalid-version`. Newer, unknown data is refused, never guessed
  at or partially read. Migrations preserve rows; a failed migration leaves the original intact.
- **The storage database revision is its own registry.** `packages/storage/src/schema.ts` owns
  `CURRENT_SUPPORTED_REVISION` (5) and the ordered steps: revision 1 creates `meta`, `workspaces`,
  `sessions` and `vault`; revision 2 adds the reserved `memory` record and the workspace indexes;
  revision 3 adds the encrypted provider catalog and provider-secret rows; revision 4 adds the
  encrypted attachment manifest, metadata and blob stores; revision 5 adds the append-only encrypted
  `search_audits` store. Project metadata stays inside the encrypted workspace document, so it has
  no plaintext column and no separate database revision. A fresh database runs every step in one
  transaction; an existing one runs each step in its own exclusive transaction; a downgrade, a newer
  revision or a corrupt stored revision is refused before any step runs. This revision is independent
  of the product `schemaVersion` and of the Pi header version (§11).

## 13. Transport confinement boundary

The boundary is **`packages/storage/src/transport/**`**: any code that actually opens a
socket, performs a request or streams a response may live only there.

F2 opens that boundary with **one reviewed exception** in `eslint.config.mjs`. A later flat-config
block matches only `packages/storage/src/transport/**/*.ts` and turns off only the guarded-network
rules (`no-restricted-syntax` and `no-restricted-globals` for
`fetch`/`XMLHttpRequest`/`WebSocket`/`EventSource`/`sendBeacon`); the test-support import ban still
applies there, and every other product TypeScript path keeps the guarded rules. The rule message
names this path as the only place transport may live. `tooling/check-purity.mjs` proves the
effective config with disposable probes: bare `fetch`, `window.fetch` and `globalThis['fetch']` are
refused in core, in an app and in a non-transport storage module, and the same access is allowed in
a disposable `packages/storage/src/transport/probe.ts`. The exception's scope is unchanged by
having the code in place, and `packages/core` remains network-free and enforced as such.

The boundary is now populated: `pipeline.ts`, `policy.ts`, `peer.ts`, `node-driver.ts`,
`web-driver.ts`, `expo-driver.ts`, `provider-check.ts`, `secrets.ts`, `timer.ts` and `types.ts` plus
their specs. The split is deliberate:

- **Core stays network-free.** `packages/core` owns the endpoint classification, the consent and
  endpoint policy decisions, the request builders, the protocol decoders and the bounded SSE/UTF-8
  parsing. It makes decisions and shapes bytes; it never connects.
- **The transport layer executes a decision.** `packages/storage/src/transport/**` performs the
  policy gate, the peer check, the driver open, the status/origin check, the byte and event caps
  and the decoding pipeline. It does not make a policy decision of its own and never widens one:
  consent is read from the same effective provider record that carries the `baseUrl`.
- **Redirects are never followed.** Every 3xx is refused before a body byte is read and `Location`
  is never read, so no response origin can differ from the pinned request origin and a downgrade
  has no path. The request URL's origin is pinned by the policy gate and the peer check.
- **The peer rule.** HTTPS relies on the platform transport's TLS validation (the certificate and
  hostname are never bypassed; a runtime without that capability refuses). A literal-IP target
  needs no verifier: the address is the request target, so the canonical origin is the evidence. A
  named plaintext target that requires peer verification needs `connected-address` evidence, and a
  runtime that cannot observe it (browsers, React Native) refuses with `PeerUnverifiable` before
  anything is sent.
- **Secret lifetime is one of two kinds.** A session-only secret lives in an in-memory vault slot
  whose reference embeds that instance's owner token, so a new process refuses it by construction.
  A persistent secret is an encrypted vault row referenced by an opaque `sref_` value, with the
  durable data key kept separately (SecureStore on mobile, passphrase-derived on Web). The reader
  tries the session source first and falls back to the persistent one only on `NotFound`: a locked
  vault stays `VaultLocked` and never falls back to plaintext. Credential bindings are scoped to the
  canonical endpoint, protocol, provider and credential generation; endpoint/protocol edits detach
  old refs, clear LAN consent and invalidate pending checks (ADR 0008).
- **Provider route approval.** OpenAI and Anthropic direct client routes are owner-approved under
  the convenience-grade user-owned-key model on the isolated Web origin and native, but their route
  labels state that live platform verification (H5) and native device verification (H4) are pending
  and that support is not verified. Custom/home OpenAI-compatible servers follow the HTTP/HTTPS/LAN
  consent policy. No other vendor is approved or advertised.

## 14. The Web convenience-grade caveat

The Web build is a convenience client, not a hardened local store. A browser cannot offer the same
key custody as the mobile OS keystore: the history or passphrase-derived key lives in page memory,
XSS and browser-extension exposure are outside the app's control, and IndexedDB is not an encrypted
database. Sensitive workflows should prefer the mobile local-only/locked mode. The Web UI must not
imply native-grade secrecy. The production PWA shell (manifest, original icons, versioned allowlist
service worker, `_headers` CSP/referrer/framing/HSTS policy) is built and locally preview-tested, but
installability, delivered response headers, origin isolation and device behavior remain owner checks
and are not claimed. Hermes runtime behavior is not observed here.

## 15. Evidence and gate workflow

Work is evidence-driven and worktree-only:

1. A change is made in the worktree. Contributors and build rows do **not** stage, commit, amend,
   reset, stash, revert or push; the repository owner reviews the index and commits (gate **H1**).
2. Local checks must pass and **exit on their own**: `lint`, `typecheck`, `test`,
   `check:storage-fixtures`, `corpus:check`, `build`, `check:dist`, Web `test:e2e`, `format:check`,
   `check:docs`, `check:repo`, `check:fixtures`, `check:guards`, `check:purity`,
   `check:process-tree`, `check:expo`. A check that prints a pass and keeps running is a failure.
3. A guard failure is fixed at the cause. Weakening a guard, widening an allowlist, skipping a case
   or deleting a negative control is not a fix.
4. Evidence is recorded in `docs/acceptance/family-chat.md` (and the earlier F0/F1/R packets) with
   explicit labels for **worktree-only**, **index**, and **human gate pending**. Planned or pending
   evidence is not passed evidence.
5. Human gates: **H1** hygiene/staging, **H2** fresh security review (including the earlier
   2026-12-22 T17/T18/T19 disposition plus all changes since), **H3** license/notices, remote,
   hosted-CI and publication rights, **H4** physical Android/iOS device checks, **H5** live-provider
   platform verification and **H6** family-device home-server verification. No waiver for unavailable
   review. The redacted owner packet is [`docs/review-packet-h1-h3.md`](review-packet-h1-h3.md) and
   owner actions are in [`docs/owner-handoff.md`](owner-handoff.md).

The threat model ([`threat-model.md`](../threat-model.md)) records assets, trust boundaries, the
T1–T19 / I1–I14 catalogue, control, evidence owner and residual risk per row.

## 16. Attachments, portability, release shell and publication

- **Attachments (ADR 0009).** File pickers (browser built-ins; approved `expo-document-picker`
  14.0.8 on native) feed a pure validation/preview layer: signature/MIME/extension, file count,
  per-file and aggregate byte/encoded-request budgets, model/protocol capability intersection and
  explicit resend consent. Selected bytes are encrypted locally outside JSONL with identity-bound
  AAD and manifest metadata; incognito leaves no durable artifact. Typed parts replace text
  flattening in transcript/transport encoders; unsupported media (`clip.mp4`, `voice.m4a`) stay
  blocked or clearly redirected with zero transmission, and any preprocessing is labeled only when
  approved (generic preprocessing execution stays `false`). No provider upload API or public URL is
  used.
- **Portability (plan step 21).** `packages/core/src/portability/**` owns bounded preview-first
  `workspace.zip` read/write and Pi artifact import through one storage ZIP boundary (`fflate`
  0.8.4). Paths/versions/duplicates/ratios/CRC/sizes are validated before staging; imported content
  is sanitized as untrusted data and can never grant trust, tools, LAN consent, endpoint
  authorization or credentials (credential slots stripped, LAN consent forced off). Workspace
  `schemaVersion: 2` carries projects and per-session membership; `sessions/*.jsonl` stay exact Pi
  payloads and unknown lines remain opaque inert data. Export scans free-form entries and final
  archive bytes, defaults to no secrets, previews what leaves encryption and requires explicit
  confirmation. Native archive save uses the already-approved `expo-file-system` folder picker as
  described above; physical device proof is H4-pending.
- **Search and audit (ADR 0010).** Core owns the versioned skill registry (only
  `provider-web-search`), consent/bounds policy, returned-source-bound citations, deterministic
  `citations.md` export and permission-separated audit shape; storage transport owns the single
  reviewed `openai-responses` `web_search` path and the encrypted append-only audit repository;
  shells only render/confirm and show read-only redacted audit views. No scraping proxy, hidden
  second engine, silent retry, arbitrary code or Desktop extension runtime exists.
- **PWA and headers (plan step 26).** `apps/web/vite.config.ts` uses explicit base `/`; the root
  entry strips path/query/fragment before render and never puts IDs or content in URLs. The static
  manifest/icons are original repository assets; `apps/web/pwa/sw-template.js` builds to a
  versioned content-hashed allowlist-only worker that never intercepts API/auth/upload/export/
  transcript/provider traffic and never touches product data. `apps/web/public/_headers` supplies
  the CSP (`connect-src 'self' https:`, `frame-ancestors 'none'`), no-referrer, nosniff, framing,
  COOP/CORP, Permissions-Policy, HSTS and cache rules; meta CSP cannot supply frame-ancestors,
  X-Frame-Options or HSTS, so actual delivered headers remain owner/deployment evidence. See
  [`docs/pwa-shell.md`](pwa-shell.md) and [`docs/pwa-assets.md`](pwa-assets.md).
- **Publication workflow (plan step 29, ADR 0011).** `.github/workflows/ci.yml` remains read-only.
  `.github/workflows/publish.yml` is manual-dispatch only on `refs/heads/master`, uses `contents:
read`, the reviewed full-SHA action pins, exact Node/pnpm, frozen install, serial offline checks,
  Chromium e2e, read-only build, `check:dist` and `tooling/check-release-artifact.mjs` full-content
  digest scan. A separate secret-free step installs the exact CI-only pin `wrangler@4.128.0` into an
  isolated `$RUNNER_TEMP` prefix and verifies its version and no manifest/lockfile change; the final
  deploy step is the only one referencing `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID` and calls
  the pinned binary directly with `WRANGLER_SEND_METRICS=false`. The workflow and
  [`docs/publication-runbook.md`](publication-runbook.md) have **not** been run; the target is the
  isolated Cloudflare Pages Direct Upload project `pi-mobile` at `https://pi-mobile.pages.dev` on the
  owner zero-cost account, and publication/rollback/incident steps remain owner-only. Hosted CI has
  not been verified.
