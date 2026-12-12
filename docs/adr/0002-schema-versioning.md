# ADR 0002: One schema authority, forward migration and fail-closed versioning

- **Status:** Accepted
- **Date:** 2026-12-12
- **Owners:** `packages/core/src/contracts` (schema, parse, upgrade), F1 storage for the database
  revision
- **Related:** `packages/core/src/contracts/{schema,parse,workspace-upgrade}.ts`,
  `packages/core/src/contracts/README.md`, `docs/architecture.md`, `docs/pi-compat.md`,
  `fixtures/contracts/`

## Context

The product reads and writes several versioned documents (the workspace manifest, config layers and
the config catalog), embeds entity records in them, and will persist them in F1. Three different
"versions" meet here: the product's own document `schemaVersion`, the Pi session header version that
arrives in imported JSONL, and the storage adapter's database migration revision. Conflating them
would let a Pi format change force a product schema bump, or let a storage migration silently change
what a document means. Independently, a document written by a newer release must never be read
partially or guessed at, and a migration must never lose rows.

## Decision

1. **The Zod schemas in `packages/core/src/contracts` are the single schema authority.** Raw Zod
   constants stay internal to that directory; the package publishes inferred types, fixed constants
   and typed `parse*`/`resolveConfig` entry points. There is no second validator, no parallel
   hand-written TypeScript interface that can drift, and no ad-hoc shape check outside the
   contracts package.
2. **The product `schemaVersion` is independent of the Pi header and of the database revision.**
   `PRODUCT_SCHEMA_VERSION` is `1` and belongs to product documents only. Pi's own session header
   version is interpreted by the JSONL codec (`packages/core/src/pi`) and is never encoded into a
   product contract. The F1 database revision is the storage adapter's own migration counter. A Pi
   upgrade does not bump the product schema, and a database migration changes neither document
   contract.
3. **Upgrades are explicit, one-way and revalidated.** A document is upgraded forward to the
   current version by a pure function, then fully revalidated with the current schema. The F0
   `schemaVersion: 0` → `1` workspace upgrade copies only the closed v1 allowlist, defaults unknown
   `trust` to `untrusted` and unknown `memoryScope` to `off`, drops v0-only fields (including
   `allowLanHttp` and `defaults`) and grants no LAN consent, credential, network, tool or
   preprocessing authority. It never mutates its input. There is no downgrade path.
4. **Every persisted shape keeps one as-shipped fixture.** A fixture holds exactly the bytes an
   earlier release wrote, so an upgrade is tested against real history instead of a document
   reconstructed from the current schema. Adding a shape means adding its as-shipped fixture and,
   where relevant, its provenance.
5. **Newer or unknown data is refused closed.** A numeric `schemaVersion` newer than the supported
   one returns `UnsupportedSchemaVersion` with detail `newer-version`; a missing version is
   `missing-version`, and a negative or non-integer version is `invalid-version`. The document is
   never partially read, coerced or "best effort" parsed. The same refusal applies to a Pi record
   the codec does not know: it is retained as an opaque raw line instead of being reinterpreted.
6. **Migrations preserve rows.** A migration runs in a way that either completes or leaves the
   original data intact; a failed migration must not delete, truncate or half-write rows. The
   adapter reports the failure and keeps the previous revision readable. Data is forward-migrated,
   never rewritten in place by guesswork.

## Consequences

- A document's meaning is determined by its own version field, not by the release or storage engine
  that happens to be running.
- Consumers get typed refusals (`ContractError` with a stable code, a sanitized path and a fixed
  detail) instead of exceptions or partial values.
- An upgrade must be written and tested for every new document version, together with an
  as-shipped fixture; bumping `PRODUCT_SCHEMA_VERSION` alone is not a migration.
- Reading data written by a newer release fails visibly. That is intentional: the user must upgrade
  the application or export the data, not have it silently mangled.
- F1 storage must keep its migration revision separate from the document version and prove
  row-preserving migration in its own tests.

## Alternatives not taken

- **A shared version number for product schema, Pi header and database revision.** Refused: the
  three evolve for unrelated reasons and a shared number would force spurious migrations.
- **Lenient parsing of newer documents (ignore unknown fields, keep known ones).** Refused: it
  silently drops data the newer release considered meaningful and can misread changed semantics.
- **A second validator or a hand-written interface next to Zod.** Refused: two authorities drift;
  the single schema is the point.
- **In-place destructive migration with a backup only on success.** Refused: a failure mid-way
  would lose rows; the migration must preserve the original on failure.
- **Treating v0 as a shipped format.** Refused: v0 is an upgrade test contract, not a claim that v0
  ever shipped.
