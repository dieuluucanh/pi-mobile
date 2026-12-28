# ADR 0006: Web key custody — automatic encrypted history beside the passphrase vault

- **Status:** Proposed
- **Date:** 2026-12-26
- **Owners:** F1 storage (`packages/storage`), Web composition (`apps/web/src/lib/storage.ts`,
  `apps/web/src/App.tsx`, `apps/web/src/screens/VaultScreen.tsx`), native composition for contrast
  (`apps/mobile/lib/storage.ts`, `apps/mobile/components/StorageProvider.tsx`,
  `apps/mobile/components/VaultGate.tsx`)
- **Related:** `docs/adr/0004-vault.md` (**Accepted** — this ADR proposes to amend/supersede parts of
  it and does not edit it), `packages/storage/src/ports.ts`, `packages/storage/src/vault/`,
  `packages/storage/src/store/`, `packages/storage/src/web.ts`, `threat-model.md`,
  `docs/plans/family-chat-production.md` §"A. Get to chat without abandoning encryption",
  `docs/acceptance/family-chat.md` (Entry 2), `docs/adr/0002-schema-versioning.md`,
  `docs/adr/0003-secret-ref.md`, `docs/adr/0005-transport-peer-policy.md`,
  `docs/adr/0007-project-identity.md`, `docs/adr/0011-hosting-and-credentials.md`

## Context

The family-chat plan asks that a fresh browser profile open a link and start typing immediately: the
app provisions a local **Personal** workspace and **My chats** project and persists an encrypted
history automatically, with no passphrase wizard in front of the draft. [ADR 0004][adr4] (Accepted)
currently makes the Web vault passphrase-based: every protected Web record is encrypted under a
passphrase-derived data key, and the accepted launch flow (`apps/web/src/App.tsx` →
`apps/web/src/screens/VaultScreen.tsx`) requires vault creation before any chat. That is exactly the
setup step the plan removes.

This ADR **proposes to amend/supersede parts of the Accepted ADR 0004** — specifically the Web
coverage of Decision 7 (Web key custody) and any reading of Decisions 9–11 under which every Web
record requires the passphrase vault. It is a draft: **it takes legal and product effect only when
the repository owner (a human) records a disposition**, and that disposition must include a fresh
security review of the change to ADR 0004 and a revisit of `threat-model.md` (plan step 31 names
this explicitly). Nothing in this row edits `docs/adr/0004-vault.md`, and no test, build or plan
text constitutes approval.

[adr4]: 0004-vault.md

## Decision (proposed — pending the owner's recorded disposition)

1. **Two Web key classes, explicitly separate.**
   - **History key (new, proposed):** an origin-scoped, **non-extractable** AES-256-GCM WebCrypto
     `CryptoKey` persisted as a key record inside IndexedDB and used through handle-based
     operations only. It encrypts the automatic local history: workspace documents, Pi JSONL
     session payloads, project and attachment metadata, memory records — the record kinds of
     ADR 0004 Decision 8. Provider secrets never use it.
   - **Passphrase vault (unchanged):** the ADR 0004 `passphrase` envelope and its data key remain
     the only custody for durable provider credentials and for users who opt into protected
     history. Enrollment keeps the 12-code-point policy and exact confirmation.
     An auto-opened history key must be cryptographically unable to decrypt a persistent credential,
     and the passphrase key must not be required to open the automatic history. The separation is
     enforced by key class, not by convention.
2. **Versioned adapter and envelope work.** The history key is introduced as a new `keySource`
   variant of the versioned vault envelope in `packages/storage/src/vault/envelope.ts` (closed,
   refused-closed per ADR 0002/0004 practice) and a new handle-based operation set on the ports in
   `packages/storage/src/ports.ts`. The canonical record AAD binding of ADR 0004 Decision 8 is
   preserved; the key class is distinguished outside the identity fields so an existing protected
   record cannot authenticate under the history key or vice versa.
3. **Provider keys default to session-only in memory.** On Web a newly entered key lives in the
   session-only vault slot of ADR 0005 until the person explicitly chooses persistent saving, and
   persistence is offered only for providers whose client policy and the approved hosting policy
   allow it (decision C, ADR 0008; decision E, ADR 0011).
4. **Existing passphrase vaults are detected before anything is created.** If a `passphrase`
   envelope exists in `pi-mobile-web-vault`, the app keeps it protected, asks to unlock when those
   records are needed, and offers a separate temporary chat from the landing surface. It never
   auto-converts, creates replacement keys, auto-resets or mixes the two histories. The current web
   reset order is re-checked against ADR 0004 as part of implementation, including blocked database
   deletion from another tab (plan package 2).
5. **Unavailable storage or unresolved policy falls back honestly.** Where durable storage is
   unavailable — or while this decision is unrecorded — the app offers a clearly labeled,
   explicitly temporary in-memory chat with a warning before entry that reload loses it, and keeps
   legacy recovery accessible. A temporary path never claims durable restart.
6. **Honest disclosure in Settings.** The app shows "Saved in this browser" or "Temporary" with an
   explanation that clearing site data removes the history, and recommends separate browser or OS
   profiles on shared devices. Prohibited outright: any fixed passphrase, plaintext fallback, raw
   key material stored next to ciphertext, or a session-only secret saved to browser storage.
7. **No new lock key model is proposed here.** Plan step 22's optional biometric/PIN protection
   needs a platform key/authentication model (for example a WebAuthn-linked credential or the
   native keystore-backed lock) that this repository has no recorded decision for. Until such a
   decision exists as its own ADR, "lock" remains the ADR 0004 Decision 10 `lock()` that destroys
   the live key, and step 22 delivers manual lock/auto-lock timings only. Plan step 22 stays
   partially gated (see the gates table in `docs/acceptance/family-chat.md`).

## Migration behavior

- **No migration of existing data.** Existing protected Web profiles keep their passphrase vault,
  launch flow and recovery semantics byte-for-byte. No existing ciphertext is re-wrapped, copied or
  decrypted by this change.
- **New profiles only.** A genuinely new browser profile provisions the history key once (under the
  concurrency/Strict-Mode rules of plan step 11) and creates the safe-default workspace and project
  (decision B, ADR 0007).
- **Moving a user from automatic history into the protected vault is an explicit, later, reviewed
  action** (export/import or a reviewed conversion with its own ADR delta), never automatic.
- Refusal-closed still applies: a history-key envelope written by a newer release is refused as an
  unknown `keySource`/`version`, not guessed at.

## Security and privacy impact

- A browser-managed key **trades protection against another person using the same browser profile
  for convenience**. Non-extractability restricts key export, but scripts running in the origin
  (XSS, a hostile extension) can still ask the browser to decrypt — the ADR 0004 Web caveat is
  unchanged and must be restated in `threat-model.md` as residual risk covering the history key
  too, with the shared-device guidance above.
- Credential exposure is not increased: durable keys stay behind the passphrase vault, session-only
  keys keep the ADR 0005 lifetime model.
- Plaintext metadata stays prohibited: titles, project names, active pointers and attachment
  metadata remain inside encrypted records.

## Affected plan steps

From the plan's Owner decision gates table: **plan step 11** (boot to a blank draft with encrypted
local data; gates A and B) and **plan step 22** (lock/recovery) — step 22 only if a lock key model
beyond the existing vault lock is later proposed.

## Safe state while this decision is pending

- **Blocked:** the automatic durable Web launch (implementation of the fresh-profile history key,
  the new `keySource`, and the no-vault first-run boot in `apps/web/src/App.tsx`). Plan step 11's
  Web-auto path stays paused, not completed.
- **Continues:** plan steps 3–7 and 13–14 (chat correctness, revisions, drafts, visual shell, local
  search), the existing protected launch flow unchanged, the native transparent-SecureStore portions
  of step 11 that only touch existing ADR 0004 behavior, and a clearly labeled temporary-chat
  fallback on Web.

## Approval

**None recorded.** This ADR is **Proposed**. No human approval is implied by its existence, by a
passing test or check, or by any plan or Builder document. Adoption requires the repository owner to
record a disposition (approve / reject / amend) in `docs/acceptance/family-chat.md`, together with:

- a fresh H2-style security review of the amendment to Accepted ADR 0004, and
- a corresponding update to `threat-model.md` (reviewed at plan step 31).

Until then ADR 0004 stays Accepted as written and this document grants no permission to implement.

## Alternatives not taken

- **Keep the mandatory passphrase wizard for everyone.** Refused for the family goal: it reproduces
  the setup-before-chat defect the plan exists to remove; kept as the opt-in advanced path instead.
- **One key for history and credentials, auto-opened.** Refused: it would silently downgrade the
  ADR 0004 credential model and make an auto-open history key decrypt durable secrets.
- **Plaintext (unencrypted) local history.** Refused: conflicts with the Director's encrypted-at-rest
  baseline and leaks content to anyone with the device or profile.
- **Saving session-only keys to `localStorage`/IndexedDB for convenience.** Refused: browser storage
  is durable by definition; that is a persistent secret without consent or encryption.
- **Deriving the history key from a fixed or device-derived secret held in page code.** Refused: a
  constant or reconstructible key is obfuscation, not encryption.
- **Deciding the biometric/PIN key model now.** Deferred: no recorded platform-key decision exists;
  proposing one here would invent an answer the owner has not given (Decision 7 above).
