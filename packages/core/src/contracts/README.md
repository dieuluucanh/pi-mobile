# F0 contracts and configuration precedence (Step 4)

Portable, ES-only, I/O-free contract authority for the F0 foundation. Raw Zod
schemas stay internal to this directory; the package publishes inferred types,
fixed constants and the typed `parse*`/`resolveConfig` entry points only.
`docs/architecture.md` (Step 9) owns the product architecture docs.

## Versions

| Kind            | Value                                           |
| --------------- | ----------------------------------------------- |
| Product schema  | `schemaVersion: 2` (`PRODUCT_SCHEMA_VERSION`)   |
| Pi release      | independent; no Pi tag is encoded in a contract |
| Database schema | independent; F1 owns it                         |
| Package version | independent                                     |

Versioned documents are the **workspace**, a **config layer** and the
**config catalog**. A numeric version newer than `1` returns
`UnsupportedSchemaVersion` (`newer-version`); a missing version returns
`missing-version`; a negative/non-integer version returns `invalid-version`.
Provider, model, profile and memory are entity records embedded in a versioned
document, so they carry no independent version. A standalone persisted or
imported copy must be wrapped by a versioned document owned by F1/F5; the
record schemas are strict, so adding a stray `schemaVersion` to a record is an
`InvalidDocument` rather than an unverified version claim. Tests cover the
version-placement split (workspace/catalog/layer refuse newer versions; entity
records have no version dispatch).

## Contracts

| Contract         | Shape (closed)                                                                                                                                                                                                                                                                                                                                                                                    | Public parse                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Workspace        | `schemaVersion`, `workspace_id` (UUID), `name`, `icon`, `source` (`pi-folder`/`git`/`manual`), defaults, prompt, `instructions.agentsMd`/`notes`, `memoryScope` (ceiling), optional `memory` (request), `projects` (UUID id, name, archive, instructions, closed defaults), `defaultProjectId`, `lastActiveProjectId`, `sessionIndex` (each entry has exactly one `projectId`), `trust`, `policy` | `parseWorkspaceDocument`     |
| Provider         | `id`, `name`, `baseUrl`, `api` (`openai-completions`/`openai-responses`/`anthropic-messages`), `headers`, `options`, branded `credentials` `SecretRef` slots, `allowLanHttp` (default `false`)                                                                                                                                                                                                    | `parseProviderDocument`      |
| Model            | `id`, `provider`, `input` (text/image/audio/video/file), `contextWindow`, `maxOutputTokens` (≤ context), thinking map, optional cost, `source` (`declared`/`probed`/`user`)                                                                                                                                                                                                                       | `parseModelDocument`         |
| Profile/use case | `profile_id`, `name`, default/fallback model, system prompt, memory/tool/preprocessing policy data                                                                                                                                                                                                                                                                                                | `parseProfileDocument`       |
| Memory           | `id`, `kind`, workspace/global scope, title/body, provenance, tags, confidence, pinned, flat inert `extensions`                                                                                                                                                                                                                                                                                   | `parseMemoryDocument`        |
| Config layer     | Closed v2 override allowlist: provider/model/profile/use-case refs, thinking, fallbacks, prompt, memory, tool/preprocessing policy data                                                                                                                                                                                                                                                           | `parseConfigLayerDocument`   |
| Config catalog   | `schemaVersion`, `providers[]`, `models[]`; every provider is validated before selection                                                                                                                                                                                                                                                                                                          | `parseConfigCatalogDocument` |
| Effective config | `resolveConfig` result (see below)                                                                                                                                                                                                                                                                                                                                                                | `resolveConfig`              |

`workspace.json` is the portable workspace manifest. It is **not** an archive
manifest: F5 derives archive roles, counts, hashes and materialization
separately. Read-only projections such as `prompts/` and
`config/model-profile.json` are projections of these contracts, not additional
authorities. There is no second manifest and no F0 archive field.

## Trust, memory scope and policy

- `trust` defaults to `untrusted`. `trusted` is metadata only: it grants no
  credential access, network consent, tool execution or preprocessing.
- `memoryScope` is the validated **ceiling only**. The optional workspace
  `memory` leaf is the workspace's own request; omitted inherits and `off`
  clears. A request from any layer may not exceed `memoryScope`. A ceiling of
  `workspace` does not itself request memory, and a request grants no capture
  or writes.
- `policy.allowGlobalMemory` is inert metadata: it grants no global access and
  does not widen `memoryScope`. A global request still needs a `global` ceiling
  and explicit user consent at the product layer (F3).
- `policy` carries tool/preprocessing/memory **data** with safe defaults
  (`false`/`null`). No policy value grants authority in v1.
- `allowLanHttp` lives on the provider record and is resolved as part of that
  record. A config layer cannot override it, and F0 never grants HTTP consent.
  Step 6 pairs the effective provider's own `baseUrl` and `allowLanHttp` and
  classifies them together; a fallback never inherits another record's consent.

## Provider credential slots

- `credentials.apiKey` and `credentials.api_key` are dedicated, schema-declared
  branded `SecretRef` slots; ordinary strings are refused there by the schema.
- `headers.authorization`, `headers['x-api-key']`, `options.apikey` and
  `options.api_key` are also declared reference slots and must hold a
  `SecretRef`; a literal credential there is `LiteralCredential`, even when a
  valid sibling reference exists.
- Any other credential-bearing header/option/field is refused
  (`UndeclaredReferenceSlot` / `LiteralCredential`). A `SecretRef`-shaped value
  at an undeclared non-credential header/option key is also refused, so a
  reference cannot be smuggled through an ordinary value.
- Both parse entry points publish the brand in their result types:
  `parseProviderDocument` returns `ProviderDocument`, and
  `parseConfigCatalogDocument` returns `ConfigCatalog` whose `providers`
  entries are `ProviderDocument`s. Both derive from one shared set of slot
  shapes (`ProviderHeaderSlots`, `ProviderOptionSlots`), so the four canonical
  slots above are typed `SecretRef` on a parsed record.
- Runtime matching is case-insensitive: `checkProviderCredentials` lowercases
  each declared key, so `options.apiKey` is enforced exactly like
  `options.apikey`. The branded aliases name only the canonical spellings, so
  the residual gap is that a case variant such as `options.apiKey` is
  runtime-enforced but plain-typed (it falls back to the `Record` index
  signature) rather than `SecretRef`.
- The brand is public-type only. The Zod constants stay plain `z.record(...)`
  maps; the refusal is a runtime check in `parse.ts`, not a schema shape.
- These are structural checks: shape validation is not vault ownership. F1
  still owns vault issuance/ownership and must re-check the slot.

## Representation choices (explicit F0 assumptions)

- `memoryScope` is only the ceiling. The workspace's own request is the
  optional `memory` leaf; there is no implicit request from a ceiling value.
- Model IDs are unique per provider (`provider` + `id`); the same `id` may
  exist under different providers. Provider IDs are globally unique in one
  catalog.
- `profile` and `useCase` are bounded opaque reference IDs in F0; F2/F4 own
  their catalogs and behavior. F0 validates only provider/model references
  because those are the references it must resolve.
- A resolved provider always comes from the explicit provider reference. A
  non-null model never derives/selects one; after `provider: null`, an
  inherited model fails `IncompatiblePrimaryModel` until replaced or cleared.
- Tool/preprocessing `execution` is always `false` in a resolved v1 config;
  documents may carry requested policy data for a later, explicitly authorized
  consumer. Tool/preprocessing objects are data, not closed override
  permissions: a layer cannot grant execution through them.

## Precedence and closed merge

Order: built-in → global → workspace → use case → session. Each raw layer is
own-data normalized, version-dispatched, schema-validated, projected, validated
again, then merged; the entire resolved result is validated last.

| Override group                                 | Semantics                                                                                                                                                                                                              |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider, default model, profile, use-case ref | Unset by default. Omitted inherits; explicit `null` clears; an explicit value replaces as a unit. Model refs carry both provider and model identity.                                                                   |
| Fallback models                                | Default `[]`. Omitted inherits; an explicit array replaces (including `[]` to clear). No `null`, concatenation or implicit remap.                                                                                      |
| Thinking                                       | Defaults off. `enabled` and `level` inherit independently; explicit `enabled: false` is a value, not omission. No `null`.                                                                                              |
| System prompt                                  | Opaque leaf. Omitted inherits; `""` explicitly clears. No `null`.                                                                                                                                                      |
| Memory request                                 | Defaults `off`. Omitted inherits; `off` clears. The workspace `memoryScope` is an upper bound only; a request may not exceed it, and no request or `policy.allowGlobalMemory` grants capture, writes or global access. |
| Tool/preprocessing policy                      | Profile/use-case layers may carry data. The resolved result always reports `execution: false`; no override, `null` or omission can elevate authority.                                                                  |

All other fields are outside the merge: whole provider records, URL, LAN
consent, credential refs/headers/options, trust, workspace scope grants and
execution permission. Strict layer objects refuse them.

`resolveConfig` own-data normalizes its whole envelope before reading any
field, refuses getters/inherited/exotic values and unknown envelope keys, and
masks unknown key names. Each parsed layer is validated, then the entire
resolved result is validated again.

Post-merge, a primary model reference must resolve to a declared model of the
explicit effective provider. A non-null model with no effective provider, or a
provider switch with an inherited incompatible primary, fails
`IncompatiblePrimaryModel` until a higher layer replaces or clears it; a
cleared provider is never reselected from an inherited model. Each fallback is
validated independently against its own provider and model, and its
qualification and order are preserved. Catalog
`DuplicateProviderId`/`UnknownProviderId` diagnostics name only safe indices
and keys, never a URL, endpoint fragment or first/last winner. No fallback is
selected, retargeted or authorized in F0.

## v0/v1 workspace upgrade

`parseWorkspaceDocument` accepts shipped `schemaVersion: 1`, upgrades it purely to `schemaVersion: 2` (one default project named "My chats", `defaultProjectId` and `lastActiveProjectId` pointing to it, and `projectId` on every original session index entry preserving ids, order, titles, archive flags and all other workspace fields), then fully revalidates as v2. Project ids are validated unique; default/last-active and session references must resolve inside the same workspace. Imports and project defaults never grant capabilities: project defaults use the same closed override allowlist with no provider record, URL, LAN consent, credential, trust or execution permission, and memory cannot exceed the workspace ceiling. Config layer and catalog documents written at v1 receive the same pure version bump to v2. The parser refuses newer versions closed and never mutates its input.

`schemaVersion: 0` applies one explicit, pure upgrade before v1 -> v2 validation:

- copies only the closed v1 allowlist into a fresh value;
- missing/unknown `trust` becomes `untrusted`;
- missing/unknown `memoryScope` becomes `off` as a ceiling; no v0 memory
  request is carried forward, so the upgraded value requests nothing;
- drops v0-only locations (`allowLanHttp`, `defaults`, any unknown field);
- replaces `policy` with harmless defaults (`allowGlobalMemory: false`, no
  tool/preprocessing data), so no v0 document can carry a LAN consent, memory
  grant or execution permission forward.

The input is never mutated. v0 is an upgrade test contract in F0 and is not a
claim that v0 shipped. Other document families have no v0 contract and return
`UnsupportedSchemaVersion` for version `0`.

## Memory record mapping (F3 owns the codec)

The codec is `packages/core/src/memory/codec.ts`: `encodeMemoryDocument` and
`decodeMemoryDocument` encode and decode one record, and `memoryLogicalPath` /
`parseMemoryLogicalPath` own the logical path mapping (`memory/<id>.md`).

- Logical path: `memory/<id>.md`, encrypted at rest by F1.
- Record key: `id` (`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`). It is one file stem
  and one Markdown record key; slashes, backslashes and dots are refused, so
  `../` cannot escape the logical folder.
- Frontmatter carries the scalar/list/enum fields: `id`, `kind`, `scope`,
  `title`, `provenance`, `tags`, `confidence`, `pinned`, `extensions`.
- Markdown body is `body` verbatim; the codec must preserve it as opaque text.
- `scope.kind: workspace` requires a UUID `workspaceId`; `scope.kind: global`
  has no workspace field. A global record still needs explicit user consent at
  the product layer (F3) — the contract only validates shape.
- `extensions` is a flat inert scalar map. F3/F5 own any interpretation.

## Authority reader ownership

`readProviderAuthority` is the shared bounded structural reader, **internal to
core**: it is not exported from the root `@pi-mobile/core` API. Step 6 imports
it through this directory (`./authority.js` or `../contracts/authority.js`). It
refuses embedded userinfo including empty `@` **before** WHATWG normalization
and before any other malformed-authority refusal (`https://user:pass@host:` is
still `ProviderUrlUserinfo`), refuses ambiguous syntax (controls/whitespace,
backslashes, missing `//`, trailing empty port) and returns the normalized
host, host kind, explicit port and a credential-free canonical origin.
Provider/catalog parsing calls it for every provider at `/baseUrl` or
`/providers/<index>/baseUrl`; Step 6 owns endpoint kind, LAN consent and
peer-verification decisions. A successful read is not authorization to connect.

## Diagnostics

Failures are `ContractError` values with a stable code, a sanitized `SafePath`
and an optional fixed detail token. Unknown object keys are masked as `*`,
array indices are structural, and Step 2 normalization failures keep their
fixed security rule ID as `cause`. No raw Zod issue, input value, URL, parser
message or arbitrary key/value is returned or rendered.

## Fixtures

`fixtures/contracts/<contract>/{valid,invalid}/` holds JSON contract vectors:
`workspace`, `provider`, `model`, `profile`, `memory`, `catalog` and `config`.
They contain no real credentials, no URL userinfo, no private data and no
provider traffic; deliberately scanner-positive security negatives stay under
`fixtures/security/**`. Tests import these files as data and exercise the
public package boundary.

## Residual risks

- Zod schemas are a shape authority, not a proof that a value is truthful.
- `trust`/`policy` are metadata; F4 and any opt-in audited action own behavior.
- The authority reader is structural only; DNS, redirects, connected-peer
  checks and fresh consent on endpoint edits belong to F2.
- Fallback routing is undefined in F0. A future consumer must resolve and
  classify each intended provider record's own URL and consent; it cannot
  reuse the primary's consent.
- F1 must confirm `SecretRef` issuance/ownership; shape validation is not a
  vault ownership check.
