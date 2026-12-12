# ADR 0003: SecretRef is an opaque reference, not a credential

- **Status:** Accepted
- **Date:** 2026-12-12
- **Owners:** F0 contracts (`packages/core/src/contracts`), F1 credential store
- **Related:** `packages/core/src/security/secret-ref.ts`,
  `packages/core/src/security/credentials.ts`,
  `packages/core/src/contracts/{schema,parse}.ts`,
  `packages/core/src/contracts/README.md`

## Context

Provider records can carry a credential in a header or an option map, and a
config catalog embeds whole provider records. A plain `string` type cannot tell
a credential reference apart from a literal secret, and storing a literal in a
declared reference slot silently defeats the vault model. At the same time, the
runtime schema must stay an ordinary map: refusing a literal is a policy
decision with a diagnostic path, not a Zod shape error.

## Decision

1. **`SecretRef` is a branded opaque string.** It is `sref_` followed by a
   16-64 character ID from a fixed alphabet. It is deliberately **not** a
   credential and **not** a URI: no scheme, no userinfo, no nested record, no
   extensible shape. The brand exists only in the type system.
2. **Declared slot matrix.** The provider-relative reference slots are
   `headers.authorization`, `headers['x-api-key']`, `options.apikey`,
   `options.api_key`, `credentials.apiKey` and `credentials.api_key`.
   `credentials.*` is declared in the Zod schema with `secretRefSchema`;
   the header/option slots stay plain `z.record(...)` maps.
3. **Case-insensitive runtime matching.** `checkProviderCredentials`
   lowercases each key before comparing it with the declared matrix, so
   `options.apiKey` is enforced exactly like `options.apikey`.
4. **Parse-enforced literal refusal.** `parseProviderDocument` runs
   `parseWith(providerSchema)` and then `validateProviderRecord` ->
   `checkProviderCredentials`, which refuses a literal in a declared slot with
   `ProviderCredentialInvalid` / `LiteralCredential` and the masked slot path.
   `parseConfigCatalogDocument` runs the same validation over every catalog
   provider before selection. A valid reference in a sibling slot never
   exempts another slot, and a `SecretRef`-shaped value outside a declared slot
   is refused as `UndeclaredReferenceSlot`. No runtime schema is weakened.
5. **Schema-authority typing.** The Zod constants remain the single schema
   authority and stay byte-identical. The brand is applied to the _public
   types_ of both parse entry points: `ProviderHeaderSlots` /
   `ProviderOptionSlots` are defined once in `contracts/schema.ts`,
   `ProviderDocument` substitutes them for the schema-inferred maps, and
   `ConfigCatalog.providers` is `ProviderDocument[]`. Both entry points expose
   the brand. `parse.ts` has exactly one documented narrowing helper,
   `toProviderDocument`, whose SAFETY comment cites the
   `validateProviderRecord` guarantee; it is used at the two success returns
   only. `config.ts` needs no cast.
6. **The residual gap is accepted and documented.** A case variant such as
   `options.apiKey` is runtime-enforced but plain-typed (it falls back to the
   `Record` index signature) because the aliases name only the canonical
   spellings. The full brand was carried, so the documentation-only fallback
   ("the four declared slots are parse-enforced reference slots typed as
   strings") was **not** taken.
7. **Shape validation is not vault ownership.** `isSecretRef` proves shape
   only. F1 owns issuance, storage and ownership checks and must re-check the
   slot against the vault at use time.
8. **Session-only versus durable secrets.** A session-only provider secret is
   held for the life of the process and is not persisted; a durable secret is
   stored encrypted by the user's choice and referenced by `SecretRef`.
   Neither path ever writes plaintext into a document, log or diagnostic.
9. **Canonical spellings.** The declared spellings are `options.apikey` and
   `credentials.apiKey`; prose that wrote `options.apiKey` was referring to a
   case variant, not to a second slot. Matching compares lowercased key names
   only. The value is never inspected for a provider prefix or any other
   meaning: a key in a declared slot is either a well-formed reference or a
   refusal, and a diagnostic reports the masked slot path, never the value.

## Consequences

- A parsed provider from either entry point types the four canonical slots as
  `SecretRef`, so a consumer cannot treat them as arbitrary strings.
- The runtime refusal remains a single policy check with a stable error code
  and masked path; changing the brand does not change runtime behavior.
- Code that wants the brand must go through a parse entry point; a
  hand-constructed `ProviderDocument` is trusted by its author.
- F1 must still validate that the referenced secret exists and belongs to the
  current vault entry.
- The brand is type-only and is erased at runtime: a serialized document is an
  ordinary JSON string. Shape must be re-checked with `isSecretRef` at any
  boundary that accepts untrusted data, and ownership with the vault.

## Alternatives not taken

- **Declare the four slots with `secretRefSchema`.** Refused: it would change
  the runtime schema and turn a policy diagnostic into a shape error, and it
  would not cover case variants.
- **Brand `SecretRef` as an object (`{ id, value }`).** Refused: it invites
  smuggling a value, is extensible, and complicates redaction.
- **Documentation-only fallback.** Available if a second narrowing cast were
  needed; the single `toProviderDocument` helper made it unnecessary.
- **Expose the Zod-inferred provider type directly.** Refused: it would erase
  the brand at both entry points.
