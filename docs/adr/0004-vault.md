# ADR 0004: Encrypted vault, platform key models and port ownership

- **Status:** Accepted — amended in part by ADR 0006 (Web key custody, owner-approved 2026-12-28)
- **Date:** 2026-12-13
- **Owners:** F1 storage (`packages/storage`), F1 Web and mobile compositions
  (`apps/web/src/lib/storage.ts`, `apps/mobile/lib/storage.ts`)
- **Related:** `packages/storage/src/ports.ts`, `packages/storage/src/vault/{envelope,vault}.ts`,
  `packages/storage/src/adapters/crypto/`,
  `packages/storage/src/adapters/secure-store/expo-secure-store.ts`,
  `packages/storage/README.md`, `docs/architecture.md` §8–9, `threat-model.md`,
  `docs/adr/0002-schema-versioning.md`, `docs/adr/0003-secret-ref.md`

## Context

F1 is the first milestone that persists user data. Workspace documents (including the session
index), Pi JSONL session payloads, vault entries and the reserved memory records must be encrypted
at rest on two very different platforms: an Expo/React Native app on Android and iOS, where the OS
keeps a durable key, and a Web app, where a browser has no OS keystore equivalent and the only
secret the user can supply is a passphrase. The Web and Node test environments also have
WebCrypto; Hermes, the mobile JavaScript engine, has neither WebCrypto nor any password-based key
derivation.

That split creates several decisions that outlive F1: where the persistence interfaces live, what
the vault envelope may contain, which cryptography is allowed on which platform, how records are
bound to their identity, and what "lock" and "reset" actually destroy. This ADR records them once so
later milestones do not re-litigate them in code.

## Decision

1. **The persistence ports live in `packages/storage`, not in core.** `packages/storage/src/ports.ts`
   declares `CryptoPort`, `KdfPort`, `SQLiteDriver`, `SecureKeyStore`, `WorkspaceRepository`,
   `SessionRepository`, `SecretVault` and `Vault`. They name platform capabilities (a database
   driver, a secure key store, a cipher, a KDF), so they belong to the package that owns the
   adapters. `packages/core` keeps the stored document shapes and all policy: it stays free of
   Node, DOM and Expo imports and never depends on storage. This explicitly replaces the earlier
   architecture wording that the adapters sit "behind interfaces defined by core".
2. **The vault envelope is versioned and refused closed.** The only persisted vault metadata is a
   JSON envelope with `version: 1` and a discriminated `keySource`:
   - `passphrase`: `{ kdf: { id: 'PBKDF2-HMAC-SHA-256', salt: base64url(16 bytes), iterations:
600000 }, wrap: { nonce, wrappedDataKey, tag, aad: 'pi-mobile:vault:v1:wrap' }, verifier }`.
     The KEK derived from the passphrase wraps a random 32-byte data key.
   - `secure-store`: `{ keyHandle, verifier }`. The data key itself lives in the platform secure
     key store under `keyHandle` and never in the envelope.

   An unknown `version`, an unknown `keySource`, an unknown or missing field, malformed base64url,
   a wrong field length or a KDF iteration count outside `100000`–`10000000` is `VaultCorrupted`.
   Nothing is defaulted or coerced, and a newer envelope is never "best effort" parsed. The
   verifier is a fixed check value (`pi-mobile:vault:v1:verifier-check`) encrypted under the data
   key with AAD `pi-mobile:vault:v1:verifier`; a verifier that does not decrypt to that exact value
   is corruption, not a wrong passphrase.

3. **KDF, pin and audit basis.** The passphrase KDF is PBKDF2-HMAC-SHA-256 with 600 000 iterations
   for new envelopes; a stored envelope below 100 000 is refused so a tampered envelope cannot
   silently downgrade the work factor. The native AES-256-GCM implementation is
   `@noble/ciphers` **2.5.0**, pinned exactly in `packages/storage/package.json` and recorded in
   `pnpm-lock.yaml` with integrity
   `sha512-8GB6VZwFrAex77/Mu3UBHhoTKxod8lc0yXxoGyhhyp9uXDLBVE4LoIQCJyOcQInmU7s7GcT0jqa3Vm7aTu7Xww==`.
   The audit basis is the Director decision of 2026-12-13 that noble is the single native AES-GCM
   dependency because it is audited, pure JS, has zero transitive dependencies and runs on Hermes;
   this project ran no independent audit of its own and claims none.
4. **The AES-GCM port boundary is one narrow interface.** `CryptoPort` is exactly
   `randomBytes(length)`, `encrypt({ key, plaintext, aad })` and
   `decrypt({ key, nonce, ciphertext, tag, aad })`. `encrypt` deliberately accepts **no nonce**: the
   adapter always draws a fresh 96-bit nonce from its injected random source, so a caller cannot
   request nonce reuse. It returns the 128-bit tag separately from the ciphertext and never returns
   a key. `KdfPort.deriveKey({ passphrase, salt, iterations })` is a separate capability. Adapters
   are the only place platform crypto is called: WebCrypto (Web and Node 24) implements both
   ports, the noble adapter implements `CryptoPort` only, `expo-crypto` is the native entropy
   source, and tests inject a deterministic random source.
5. **Web/Node derive; native is SecureStore-only.** On Web (and in Node tests) the vault is opened
   with a passphrase through WebCrypto PBKDF2-HMAC-SHA-256. On native, Hermes has no KDF and noble
   provides none, so the native composition supplies no `KdfPort` and a passphrase envelope is
   refused with `VaultUnavailable('no-kdf')` instead of falling back to a weaker derivation. The
   mobile vault is therefore `secure-store`-only: the data key is created once and kept in
   `expo-secure-store`.
6. **Mobile key custody is explicit.** SecureStore is called with
   `keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY` on iOS, so the item is unavailable while the
   device is locked and is not migrated to another device by backup. On Android the
   `expo-secure-store` config plugin is declared with `configureAndroidBackup: true`, excluding the
   key from Auto Backup so a restored database can never be opened with a restored key from a
   different install (or vice versa). The key is stored as unpadded base64url, never logged and
   never put in an error. A missing key is `VaultUnavailable('missing-key')` with a reset offer,
   never a plaintext fallback.
7. **Web key custody and its caveat.** The Web vault is passphrase-based: the passphrase is never
   persisted, the data key is held in page memory for the session and the envelope lives in a
   dedicated IndexedDB database (`pi-mobile-web-vault`) separate from the product database
   (`pi-mobile-web`). The Web build remains **convenience-grade**: XSS or a browser extension can
   read page memory, including the derived key, and IndexedDB is not itself an encrypted database.
   The UI must not imply native-grade secrecy, and sensitive workflows should prefer the mobile
   local-only mode.
8. **Record AAD binds domain, kind, identity and revision.** Every stored encrypted record uses one
   canonical AAD encoding shared by every adapter:
   `uint32be(len(field)) || utf8(field)` for `[domain, kind, id, decimal(revision)]`, with the fixed
   domain `pi-mobile`. Length prefixes make two different field tuples unable to collide. Kinds are
   `workspace`, `session` and `memory`; a session id is `<workspaceId>/<sessionId>`, so a payload
   copied into another workspace cannot authenticate. The revision is a non-negative safe integer
   written in canonical decimal form. The vault wrap and verifier use their own fixed AAD strings
   listed above.
9. **Passphrase policy is exact and never silently normalized.** A passphrase must be non-empty and
   not whitespace-only, at least 12 Unicode code points, and not one of the documented defaults
   (`password`, `passphrase`, `changeme`). Creation requires the exact confirmation string; nothing
   is trimmed or rewritten before derivation.
10. **Lock destroys the live key; reset destroys the vault.** `lock()` zero-fills and drops the data
    key; every later operation fails with `VaultLocked`. `reset(confirmation)` requires the exact
    token `reset-vault` and, in one transaction, deletes the envelope and every protected record,
    then deletes the SecureStore key on mobile; the vault returns to the `new` state. A reset is a
    distinct, explicitly confirmed destructive action, never a side effect of a failed unlock. A
    wrong passphrase leaves every ciphertext byte unchanged; it does not reset anything.
11. **No plaintext fallback under any condition.** If the cipher, the KDF or the key is
    unavailable, the vault refuses. It never stores plaintext, never returns a partial decrypt and
    never retries with a default.

## Consequences

- The mobile and Web vaults share one envelope format, one AAD encoding and one state machine but
  not one key source; the platform difference is explicit in the composition, not hidden in a
  runtime branch.
- A vault envelope written on one platform is structurally parseable on the other, but a
  passphrase envelope cannot be opened on native and a secure-store envelope needs that platform's
  key store. Moving data between platforms is an export/import concern (F5), not a vault concern.
- Core stays portable and storage stays the only place that knows about SQLite, IndexedDB,
  WebCrypto, noble, SecureStore or Expo.
- Anyone adding a new record kind must extend the AAD kind set deliberately; reusing a kind or
  omitting the revision would weaken the binding.
- The iteration floor makes an old or edited envelope a visible failure instead of a silent
  downgrade. Raising the cost later is a forward change with a migration/compatibility decision.
- The Web caveat is permanent for a browser build; it is documented in the threat model as residual
  risk rather than treated as a solved problem.

## Approval

This ADR was approved by the **repository owner (human operator)** on **2026-12-22** on the basis
of the H2 review of its decision set; the disposition is recorded in `docs/acceptance/R1.md`.

- **Named human review:** the repository owner / human operator responsible for the F1 acceptance
  packet and the H2 security dispositions. The Director is the product authority; the repository
  owner is the human who reviews and records the disposition. T17 was rejected at H2, so the
  `H2-pending` wording in the Alternatives list is superseded (the alternative itself is not
  reopened).
- **Approval source:** repository owner (human operator), 2026-12-22, basis: H2 review of the
  decision set; recorded in `docs/acceptance/R1.md`. No approval is inferred from a passing test, a
  green check, a Builder report or the plan's own reviewer verdict.

## Alternatives not taken

- **Putting the persistence ports in core.** Refused: `SQLiteDriver`, `SecureKeyStore`, `CryptoPort`
  and `KdfPort` name platform capabilities, and core must stay free of Node/DOM/Expo imports. Core
  keeps the document shapes and policy instead.
- **A caller-supplied nonce on `CryptoPort.encrypt`.** Refused: it makes nonce reuse requestable. The
  adapter owns nonce generation from the injected random source.
- **WebCrypto as the native AES-GCM implementation.** Refused: Hermes has no WebCrypto.
- **A weaker native KDF (or a pure-JS one) to let mobile accept passphrases.** Refused: it would make
  the mobile vault weaker than the Web vault without saying so. Native is SecureStore-only and
  refuses the passphrase source.
- **`keychainAccessible: AFTER_FIRST_UNLOCK` or default backup behaviour.** Refused: a key restored
  onto another device, or usable while the device is locked, is not the custody model the threat
  model assumes.
- **Plaintext metadata columns for titles, archive flags or timestamps.** Refused: the session index
  lives inside the encrypted workspace document; T17 stays H2-pending and unused.
- **A single unversioned envelope blob.** Refused: it cannot refuse a newer format closed or record
  which KDF parameters produced it.
- **Treating reset as automatic after a wrong passphrase or a missing key.** Refused: destructive
  actions require an explicit confirmation, and a failed unlock must not destroy data.
