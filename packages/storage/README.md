# `@pi-mobile/storage`

Persistence for Pi-Mobile: encrypted workspace documents, Pi JSONL session payloads, the vault and
the platform adapters that implement them. The package is private to the workspace (`private: true`)
and ships only its built `dist`.

Read together with [`docs/architecture.md`](../../docs/architecture.md) §8–9,
[`docs/adr/0004-vault.md`](../../docs/adr/0004-vault.md) and
[`threat-model.md`](../../threat-model.md).

## Entry points and the platform split

| Entry                     | Exports                                                                                                              | Who imports it                             |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `@pi-mobile/storage`      | Neutral surface: ports, typed errors, the schema/revision registry, the vault state machine, the SQLite repositories | Every platform, tests, shells' shared code |
| `@pi-mobile/storage/web`  | `IndexedDbStore`, `encodeAad`, WebCrypto AES-GCM and PBKDF2 ports, `crypto.getRandomValues` entropy                  | The Web app and browser tests only         |
| `@pi-mobile/storage/expo` | Expo SQLite driver, SecureStore key store, `expo-crypto` entropy, `@noble/ciphers` AES-GCM port, `encodeAad`         | The mobile app only                        |
| `@pi-mobile/storage/node` | Node 24 `node:sqlite` driver                                                                                         | Node tests and tooling only, never an app  |

The split is enforced, not just documented. The neutral entry (and `ports.ts`, `errors.ts`,
`schema.ts`, `vault/**`, `store/**`) may not import `node:*`, Expo/React Native modules,
`fake-indexeddb`, `@noble/ciphers` or `**/adapters/**`; only the adapter files and the platform
entry modules may use platform modules. ESLint expresses that block, `check:purity` proves its
negatives, and `check:dist` proves the built output carries no test support. As a result the Web
bundle never includes Expo, SecureStore or the noble adapter, and the mobile bundle never includes
IndexedDB or `node:sqlite`.

## Module map

| Path                | Contents                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/ports.ts`      | `CryptoPort`, `KdfPort`, `SQLiteDriver`, `SecureKeyStore`, repository and vault ports                                                                                    |
| `src/errors.ts`     | Typed failures: `UnsupportedSchemaVersion`, `Conflict`, `VaultLocked`, `WrongPassphrase`, `RecordAuthenticationFailed`, `VaultCorrupted`, `VaultUnavailable`, `NotFound` |
| `src/schema.ts`     | Logical revision steps (SQL and IndexedDB forms), `migrate`, `openSchema`, fail-closed refusal                                                                           |
| `src/vault/`        | Versioned envelope, base64url, state machine, passphrase policy, lock/reset, secret slots                                                                                |
| `src/store/`        | SQLite and IndexedDB repositories with optimistic index/payload maintenance                                                                                              |
| `src/adapters/`     | WebCrypto, noble AES-GCM, AAD, Expo/random, SecureStore, Expo SQLite, Node SQLite                                                                                        |
| `src/test-support/` | In-memory fakes and the shared store conformance suite (never in the production build)                                                                                   |

## Invariants

- **Encryption is mandatory.** Workspace documents (including instructions and the session index),
  session payloads, vault entries and reserved memory records are AES-256-GCM ciphertext. There is
  no plaintext fallback when the vault is locked or a key is unavailable.
- **Record AAD binds identity.** `encodeAad({ domain: 'pi-mobile', kind, id, revision })` is
  `uint32be(len) || utf8(field)` over domain, kind, id and decimal revision. Kinds include
  `workspace`, `session`, `memory`, `provider-catalog`, `provider-secret` and the revision-4/5
  attachment/audit records; a session id is `<workspaceId>/<sessionId>` and attachment/audit ids bind
  their owning workspace/session.
- **No plaintext metadata.** The SQL tables and object stores hold ciphertext, opaque ids and a
  revision only. Titles, archive flags, timestamps, endpoints, secret values, filenames, MIME types,
  queries and page content live only inside encrypted records, so listing decrypts only the small
  workspace index. T17 was recorded rejected at H2 (2026-12-22) and stays unused by this design.
- **Optimistic concurrency.** Every session mutation updates the index entry and the payload in one
  transaction with `WHERE revision = expected`; a lost race is `Conflict` and both records are
  restored.
- **Fail-closed revisions.** A fresh database is initialized at the current revision (5) in one
  transaction; older ones migrate forward one step per transaction; newer, downgraded or corrupt
  revisions are refused and never partially read.
- **No ambient clock or id source.** `ports.ts` has no `Clock` or `IdGenerator`: callers pass an
  explicit `now` ISO timestamp and ids, which keeps behaviour deterministic and testable.
- **No caller-supplied nonce.** `CryptoPort.encrypt` draws a fresh 96-bit nonce from the injected
  random source, returns the 128-bit tag separately and never returns a key.

## Scripts

From the repository root:

```bash
corepack pnpm --filter @pi-mobile/storage build
corepack pnpm --filter @pi-mobile/storage typecheck
corepack pnpm test                     # vitest, including the conformance suites
corepack pnpm check:storage-fixtures   # checked-in fixture manifest
corepack pnpm check:purity             # platform-entry isolation probes
corepack pnpm check:dist              # no test support in the built output
```

The native device run (Android/iOS) is a human gate, not a test result. See
[`docs/testing.md`](../../docs/testing.md).
