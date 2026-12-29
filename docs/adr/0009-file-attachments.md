# ADR 0009: File attachments — formats, budgets, retention and resend policy

- **Status:** Accepted (owner disposition recorded 2026-12-28; `docs/acceptance/family-chat.md` Entry 20)
- **Date:** 2026-12-26
- **Owners:** F0 core (`packages/core/src/chat`, `packages/core/src/transport`,
  `packages/core/src/capability`), F1 storage (`packages/storage/src/store`,
  `packages/storage/src/ports.ts`), shell compositions (`apps/web/src/screens/ChatScreen.tsx`,
  `apps/mobile/app/session`)
- **Related:** `docs/plans/family-chat-production.md` §"5. Attach files to a chat",
  `docs/capability-matrix.md`, `docs/adr/0004-vault.md`, `docs/adr/0007-project-identity.md`,
  `docs/adr/0008-provider-policy.md`, `packages/core/src/chat/{transcript.ts,port.ts}`,
  `packages/storage/src/transport/`, `DIRECTOR.md` (C6, attachments security),
  `docs/acceptance/family-chat.md` (Entry 2)

## Context

Attachments are requested end-to-end (`photo.jpg` gated by declared capability, a supported
document path, previews, encrypted local bytes) while today `inputModeGate` defaults to text,
`transportMessages` flattens to strings and `TransportMessage.content` is a string, with no picker,
blob lifecycle or consent flow. The plan proposes a starting budget but the numbers, retention,
metadata and resend rules are product decisions that must be recorded before step 19 builds the
encrypted blob lifecycle. This ADR is that record — accepted by the owner on 2026-12-28 (Entry 20).

## Decision (approved — owner disposition recorded 2026-12-28)

1. **Formats, phased by proven capability.** Start with **PDF (documents) and JPEG (images)** on
   routes whose models natively accept them, per `docs/capability-matrix.md` regenerated through its
   generator. PNG is added only with the same per-protocol proof. The current matrix offers **no
   native video**, and M4A audio is outside the listed WAV/MP3 path: `clip.mp4` and `voice.m4a` are
   **blocked or clearly redirected at selection with zero transmission** (C6), never silently
   converted. Audio additions follow a separate matrix row and decision. Any preprocessing is
   labeled before sending (Director rule), and file text is untrusted data that can never authorize
   tools.
2. **Budgets (proposed starting point, each independently amendable).**
   - **≤ 5 files per message;**
   - **≤ 10 MiB per file;**
   - **≤ 25 MiB total per message (aggregate decoded bytes);**
   - plus an **encoded-request budget**: the fully encoded request (base64/JSON overhead, context)
     must fit the selected model's and protocol's documented limits and a conservative app request
     ceiling **before any network I/O**, and the device must have the free space the encrypted copy
     needs. The **strictest applicable limit wins**; over-budget input is rejected with a specific
     reduction action and the draft plus already-chosen files stay intact.
3. **Storage and retention.** Attachment bytes, thumbnails and metadata are encrypted at rest and
   bound to the **(workspace, session, attachment) identity** through the ADR 0004 AAD discipline,
   always **outside Pi JSONL**; JSONL carries only a versioned portable reference. Retention:
   bytes live as long as their session (or until the user removes the attachment), and removal,
   session deletion and draft cancellation cascade to the blobs with orphan cleanup proven by raw
   storage inspection after restart, delete and incognito. **Incognito leaves no durable artifact
   at all.** Portable exports include attachments only by explicit option (ADR 0007 export shape).
4. **Metadata removal offered only where the platform guarantees it.** Where the OS/browser cannot
   guarantee stripped EXIF/geolocation before the bytes are readable by the app, the UI says
   metadata is **not** removed instead of pretending. Names, types and contents stay untrusted:
   signature, MIME, extension, count, size, dimensions and context-budget validation all run, and
   previews are passive (no active content, no hidden extraction, no unbounded decoding).
5. **Resend policy.** A historical message's files are re-sent **only** when the user resends that
   turn, after re-checking the current model's capability, the total encoded size, the destination
   and consent, and after the UI shows **which files would be sent again, to whom, and at what
   cost**. A resend never targets a different provider automatically; a model/destination switch
   re-runs every check (plan step 20). Blocked files stay visible with Remove / Change model.
6. **Protocol versions and typed parts.** The typed-part encoding per protocol (Completions,
   Responses, Messages) is versioned inside the encoder contract: positive and negative fixtures at
   the fake provider pin the exact request bodies, and a provider-side **file-upload API** is out of
   scope unless that provider separately records its own destination/retention/deletion story. The
   portable attachment manifest carries a `version` and is refused closed on newer values (ADR
   0002). No public URL is ever published for a file.

## Migration behavior

No existing document changes: sessions without attachments are unaffected, and the reference
manifest is introduced with the first attachment write. The typed-parts refactor preserves
text-only history and Pi round trips byte-for-byte (regression-tested). Budgets apply forward; an
older over-budget artifact (if any is ever found) is surfaced read-only with Remove, never
auto-deleted.

## Security and privacy impact

- Nothing leaves the device before an explicit Send; selection, preview and removal cause zero
  uploads, and zero provider requests is an executable assertion.
- Encryption, identity binding and delete cascades extend the ADR 0004 model to large bytes; no raw
  filesystem path ever enters JSONL.
- The encoded-size gate prevents accidental exfiltration-shaped requests (huge aggregates to a
  fresh destination).

## Affected plan steps

From the plan's Owner decision gates table: **plan steps 19 and 20** (encrypted attachment
lifecycle; typed parts and C6 enforcement). Native picker work additionally waits on the plan step
3 dependency review.

## Safe state while this decision is pending

- **Continues:** text turns, capability-denial paths (the C6 block/redirect behavior is the
  current behavior and stays), picker/tray layout work with zero upload wiring, `TransportMessage`
  refactor groundwork behind existing behavior, and the capability-matrix measurement work.
- **Blocked:** any real attachment upload, encrypted blob lifecycle writes, budget constants in
  product code, metadata-strip claims. Steps 19–20's gated behavior stays paused, not completed.

## Approval

**Recorded:** Approved by the repository owner as proposed on 2026-12-28, including the proposed
Decision 2 budgets (5 files, 10 MiB per file, 25 MiB total per message); see
`docs/acceptance/family-chat.md` Entry 20. Native picker work remains subject to the separately
approved dependency install, and attachments still require their own implementation evidence.

## Alternatives not taken

- **Generous or unlimited budgets "until someone hits a wall".** Refused: the encoded request is
  also the exfiltration and cost surface; limits must precede the first upload.
- **Server-side or provider-side file hosting to shrink requests.** Refused by default: a provider
  upload is a new destination with retention duties and needs its own recorded decision (Decision 6).
- **Silent image downscaling/compression to fit budgets.** Refused as a default: it is unlabeled
  preprocessing (a Director non-goal); any future preprocessing must be explicit and labeled.
- **Storing attachment bytes inside session JSONL.** Refused: breaks Pi portability, bloats
  transcripts, and defeats encrypted-blob lifecycle.
- **Always stripping metadata "best effort".** Refused: an unenforceable promise is worse than an
  honest "not removed" label.
- **Re-sending history files automatically so old turns keep working after a model switch.**
  Refused: silent destination change and silent billing; resends are user-initiated and disclosed.
