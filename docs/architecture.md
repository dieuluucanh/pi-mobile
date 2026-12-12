# Architecture

This document describes how Pi-Mobile is put together: package ownership, the single contract
authority, the Pi JSONL codec, capability and endpoint policy, security boundaries, the storage and
key model planned for F1, versioning and migration rules, transport confinement, the Web caveat, and
the evidence workflow. Product authority is [`DIRECTOR.md`](../DIRECTOR.md); this document explains
the implementation shape and does not redefine scope or acceptance.

Related documents: [`threat-model.md`](../threat-model.md) (assets, trust boundaries and the T/I
catalogue), [`docs/pi-compat.md`](pi-compat.md) (Pi compatibility and mapping), the ADRs under
[`docs/adr/`](adr/) (0001 tooling, 0002 schema versioning, 0003 `SecretRef`), and
[`docs/acceptance/F0.md`](acceptance/F0.md) (evidence and open gates).

## 1. Package ownership

The repository is a TypeScript monorepo with one pure-TS core and thin platform shells.

| Path               | Owns                                                                                                      | Runtime rule                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `packages/core`    | Contracts, precedence, the Pi JSONL codec, security primitives, endpoint classification, capability table | Pure, portable, I/O-free; no product runtime, no network, no platform APIs |
| `packages/storage` | SQLite/IndexedDB adapters, the key vault, file/transport adapters                                         | **Starts in F1**; does not exist in F0                                     |
| `apps/mobile`      | Expo shell (Expo Router): renders UI, calls core, wires platform adapters                                 | Platform adapter only; no product behaviour                                |
| `apps/web`         | Vite + React PWA shell                                                                                    | Platform adapter only; no product behaviour                                |
| `tooling`          | Guards and generators (clean, dist/purity proof, capability matrix, process tree, Expo)                   | Node scripts with an explicit builtin allowlist                            |

**`packages/core` purity and the no-product-runtime rule.** All product behaviour lives in core: the
UI shells render and call it. Core compiles with `lib: ["ES2022"]` and `types: []`; it may not import
Node builtins, DOM globals, React or any platform module, and it may not use `process`, `fetch`,
`XMLHttpRequest`, `WebSocket`, `EventSource` or `sendBeacon`. The ESLint configuration enforces this
with a flat-config rule set whose negatives are proven by `check:purity` against disposable in-memory
snippets, not by trusting the rule object. The `check:dist` proof confirms the built output contains
no test support and no forbidden import. Core does no I/O: callers pass text and data in and get
typed results back.

**`packages/storage` starts in F1.** F0 has no storage implementation. F1 adds the platform
adapters (SQLite on mobile, IndexedDB on web, the key vault) behind interfaces defined by core. A
platform adapter may use platform APIs; product decisions still belong to core.

## 2. One schema authority and precedence

`packages/core/src/contracts` is the single schema authority. Raw Zod schemas stay internal to that
directory; the package publishes inferred types, fixed constants and typed `parse*`/`resolveConfig`
entry points only. There is no second validator, no parallel TypeScript interface that can drift
from the schema, and no hand-written shape check outside it.

- **Versioned documents** are the workspace manifest, a config layer and the config catalog.
  Provider, model, profile and memory are entity records embedded in a versioned document; a
  standalone copy must be wrapped by a versioned document owned by a later milestone.
- **Precedence** is `built-in → global → workspace → use case → session`, applied by
  `resolveConfig`. Omitted inherits, explicit `null` clears where the field allows it, and an
  explicit value replaces as a unit. Fallback arrays replace (including with `[]`) and never
  concatenate. Thinking `enabled`/`level` inherit independently. A memory request may not exceed the
  workspace `memoryScope` ceiling, and no request or policy flag grants capture or global access.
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

## 8. Storage: F1 SQLite and IndexedDB

F1 implements persistence behind core interfaces:

- **Mobile:** `expo-sqlite` on the platform store.
- **Tests and Node tooling:** Node 24's built-in `node:sqlite`, wrapped by a test adapter. It is the
  Node-side test driver, not a product runtime dependency.
- **No `better-sqlite3`.** It is a native addon with an install script; the lifecycle allowlist is
  empty and no native build is granted.
- **Web:** IndexedDB for the browser store.

Core defines shapes and policy; the adapters own platform calls. Stored data is encrypted where
DIRECTOR.md requires it: sensitive records at rest, with secrets never in plaintext.

## 9. The key model

F1 owns the vault. Two platforms, one policy:

- **Mobile:** the key lives in SecureStore, backed by the OS keystore (iOS Keychain / Android
  Keystore).
- **Web:** the key is passphrase-derived at **each launch unlock** and held in memory for the
  session (AES-GCM via WebCrypto). A passphrase is never persisted, and no empty or default
  passphrase is accepted.
- **Confirmed creation.** Creating a vault requires confirming the passphrase (or the key
  material) before anything is written.
- **Fail-closed wrong passphrase.** A wrong passphrase is refused and nothing is decrypted; there is
  no retry-with-default, no partial decrypt and no plaintext fallback.
- **Separately confirmed destructive reset.** Resetting the vault is a distinct, explicitly
  confirmed operation, not a side effect of a failed unlock. It destroys the wrapped key and the
  data it protects, and the confirmation says so.
- **No plaintext fallback.** If the key cannot be obtained, the app refuses rather than storing
  plaintext.

**Distinction from a session-only provider secret.** A provider secret can be entered for the
session only: held in memory for the life of the process and never persisted. It is not a vault
entry, does not unlock data at rest, and does not become a `SecretRef`. A durable provider secret is
stored encrypted by the user's choice and referenced by an opaque `SecretRef` (`sref_…`) that is not
itself a credential. Neither path ever writes plaintext into a document, log, diagnostic or export.
See [ADR 0003](adr/0003-secret-ref.md).

## 10. Versioning: three independent versions

| Version           | Owner                     | Meaning                                                                                 |
| ----------------- | ------------------------- | --------------------------------------------------------------------------------------- |
| Product schema    | `packages/core/contracts` | `schemaVersion: 1` (`PRODUCT_SCHEMA_VERSION`) for workspace/config/catalog documents    |
| Pi header         | The Pi session format     | Pi's own `version: 3` in the session header; no Pi tag is encoded in a product contract |
| Database revision | F1 storage                | The adapter's own migration revision, independent of both above                         |

Package version is independent too. A Pi upgrade does not bump the product schema, and a database
migration does not change either document contract.

## 11. Forward migration, as-shipped fixtures and fail-closed refusal

- **Forward migration only.** A document is upgraded explicitly to the current version and then
  fully revalidated. The `schemaVersion: 0` → `1` workspace upgrade is the F0 test contract: it
  copies only the closed v1 allowlist, defaults unknown `trust` to `untrusted` and unknown
  `memoryScope` to `off`, drops v0-only locations such as `allowLanHttp`, and replaces `policy` with
  harmless defaults so no v0 document can carry consent, a memory grant or execution permission
  forward. The input is never mutated. v0 is an upgrade contract, not a claim that v0 shipped.
- **One as-shipped fixture per persisted shape.** Each shape that can exist on disk keeps a fixture
  of exactly the bytes an earlier release wrote, so an upgrade is tested against real history rather
  than a reconstructed document.
- **Fail-closed on newer data.** A numeric version newer than the supported one returns
  `UnsupportedSchemaVersion` (`newer-version`); a missing version is `missing-version` and a
  negative/non-integer version is `invalid-version`. Newer, unknown data is refused, never guessed
  at or partially read. Migrations preserve rows; a failed migration leaves the original intact.

## 12. Transport confinement boundary

The future boundary is **`packages/storage/src/transport/**`**: any code that actually opens a
socket, performs a request or streams a response may live only there.

**There is no product exception today.** That path does not exist in F0, no transport code exists
anywhere, and `packages/core` is network-free and enforced as such. The boundary is documented now
so that a later milestone does not put transport in core or in a UI shell. Even when it lands,
consent and endpoint policy stay in core: the transport layer executes a decision, it does not make
one or widen one. Redirects, connected-peer verification and fail-closed behavior remain F2's.

## 13. The Web convenience-grade caveat

The Web build is a convenience client, not a hardened local store. A browser cannot offer the same
key custody as the mobile OS keystore: the passphrase-derived key lives in page memory, XSS and
browser-extension exposure are outside the app's control, and IndexedDB is not an encrypted database.
Sensitive workflows should prefer the mobile local-only/locked mode. The Web UI must not imply
native-grade secrecy, and no claim of PWA installability, device behavior or Hermes runtime is made
by F0.

## 14. Evidence and gate workflow

Work is evidence-driven and worktree-only:

1. A change is made in the worktree. Contributors and build rows do **not** stage, commit, amend,
   reset, stash, revert or push; the repository owner reviews the index and commits (gate **H1**).
2. Local checks must pass and **exit on their own**: `lint`, `typecheck`, `test`, `format:check`,
   `check:docs`, `check:dist`, `check:purity`, `check:process-tree`, `check:expo`, plus the
   repository/fixture/guard checks once they land. A check that prints a pass and keeps running is a
   failure.
3. A guard failure is fixed at the cause. Weakening a guard, widening an allowlist, skipping a case
   or deleting a negative control is not a fix.
4. Evidence is recorded in `docs/acceptance/F0.md` with explicit labels for **worktree-only**,
   **index**, **H2 pending** and **H1 pending**. A not-yet-landed guard is reported as pending,
   never as passing. Planned evidence is not passed evidence.
5. Human gates: **H2** is the per-threat disposition of T17/T18/T19; **H3** covers the
   license/notice and hosted-CI decisions. No waiver for unavailable review.

The threat model ([`threat-model.md`](../threat-model.md)) records assets, trust boundaries, the
T1–T19 / I1–I14 catalogue, control, evidence owner and residual risk per row.
