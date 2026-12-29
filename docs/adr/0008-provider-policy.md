# ADR 0008: Provider policy — destination binding, presets, discovery and capabilities

- **Status:** Accepted (items 1–8; owner disposition recorded 2026-12-28; `docs/acceptance/family-chat.md` Entry 20)
- **Date:** 2026-12-26
- **Owners:** F2 provider policy (`packages/core/src/providers`, `packages/core/src/endpoints`,
  `packages/core/src/capability`), F2 transport (`packages/storage/src/transport`), Web/mobile
  compositions (`apps/web/src/screens/ProvidersScreen.tsx`, `apps/web/src/lib/providers.ts`,
  `apps/web/src/lib/transport.ts`, `apps/mobile/app/providers`, `apps/mobile/components/ProviderForm.tsx`,
  `apps/mobile/lib`)
- **Related:** `docs/adr/0003-secret-ref.md`, `docs/adr/0005-transport-peer-policy.md`
  (**Accepted** — separately recorded in Entry 20), `docs/adr/0004-vault.md`,
  `docs/plans/family-chat-production.md` §"Paid services and the home AI server",
  `packages/storage/src/transport/{provider-check,peer,policy}.ts`, `docs/capability-matrix.md`,
  `docs/architecture.md` §5/§12, `threat-model.md`, `docs/acceptance/family-chat.md` (Entry 2),
  `docs/adr/0011-hosting-and-credentials.md`

## Context

The owner has **already confirmed** the credential-ownership part: every family member configures
their own endpoint and their own key, paid services and custom OpenAI-compatible servers (such as
the family's home AI server) have equal visibility, and there is no shared app key, central billing,
mandatory intermediary, hard-coded home server or preselected provider. That confirmation resolves
who owns credentials; it does **not** record the rest of the provider policy, and the current code
has live gaps: `updateProvider` carries credential fields across an endpoint edit (source-review
finding, baseline Entry 1), the picker writes whole workspaces, native wire IDs containing `/` fail
the ID schema, and Probe cannot populate an empty catalog.

This ADR proposes the remaining policy so steps 9, 15–18 can be built against one recorded answer.
It is a proposal; each item is independently rejectable, and nothing here is approved by drafting it.

## Decision (approved — owner disposition recorded 2026-12-28)

1. **Destination binding is canonical and total.** A provider's identity for credential and
   check-state purposes is the tuple **(canonical endpoint URL including scheme, host, port and
   base path; protocol; provider ID; credential generation)**. Equivalent spellings of the same
   canonical origin may reuse state; anything else may not. On any endpoint, base-path, protocol or
   provider change: detach every credential slot, clear LAN consent, invalidate pending checks and
   require a fresh user choice before the new destination can transmit (rules today:
   `packages/core/src/providers/rules.ts`). A blank key box must never reuse a stored credential
   for an edited destination. Saves go against the expected catalog revision; superseded secret
   slots are revoked only after commit, newly issued slots only on failed save, with redacted
   recovery reporting if cleanup fails.
2. **Allowed client credential types and lifetimes.** Exactly the two ADR 0005 lifetimes:
   **session-only in-memory** (default everywhere; on Web always default, persistence never implied)
   and **durable encrypted** as an `sref_` `SecretRef` (ADR 0003) in the platform vault — on native
   the SecureStore-backed vault, on Web the passphrase vault only (ADR 0004, and ADR 0006 keeps the
   history key out of credentials). No OAuth/delegated flows in this release; a future delegated
   flow (e.g. a user-controlled short-lived key) needs its own recorded decision.
3. **Browser/native support is verified per route, never inferred.** A route may be advertised only
   after its actual browser and platform policy is tested on the target platforms; API-format
   compatibility is not evidence. OpenAI's published key-safety guidance steers keys to server
   custody and Anthropic's SDK disables browser use by default, so a direct browser route for a
   paid vendor requires the owner's explicit per-vendor approval (cross-referenced with the hosting
   decision, ADR 0011). Native routes are evaluated separately. The home AI server is a user input
   with no bundled assumption; the browser path needs the server to allow the exact app origin
   (methods, `Authorization`/`Content-Type` headers, streaming), and the Director's warned LAN HTTP
   opt-in is retained where the platform permits it.
4. **Versioned, reviewed presets.** Supported paid providers ship as **versioned reviewed preset
   records** in core supplying protocol, base path, required headers, supported client types,
   documented limits and a safe display name; the preset list is a reviewed code artifact, changed
   like code — never downloaded at runtime. **Custom OpenAI-compatible sits at the same level** as
   any preset; internal provider IDs are generated locally. Presets never preselect a provider.
5. **Discovery sequence.** `Choose provider → Confirm or enter endpoint → Enter key → Select model →
Connect`, with destination, key lifetime, potential test cost and next action shown **before**
   any credential is entered. `Test` remains one explicit, potentially billable small-prompt request;
   `Probe` stays gated on a matching successful `Test`.
6. **Explicit metadata-only `List models` action — recommended, approve or refuse as one item.**
   Where the protocol supports enumeration, a **separate, user-initiated** `List models` operation
   before model choice: bounded metadata responses under the full endpoint/peer policy (ADR 0005),
   the existing 32 KiB and 200-model limits, paging where the protocol permits, explicit truncation
   and error recovery, last-known-good preserved on partial results, deduplication, stale responses
   discarded after endpoint edits, **zero** background polling, no inference from names. If refused,
   the fallback is reviewed offline declarations plus manual model ID entry only.
7. **Capabilities and identifier mapping.** Capability evidence is tracked per
   **(capability, protocol, endpoint, model, version)** and labeled **declared / probed / user /
   unknown** honestly; a list entry proves availability only as far as reported. One capability
   result drives both pickers and all three protocol encoders. A provider-reported **wire ID**
   (including `vendor/model` forms) is stored on the validated model document and mapped to a safe
   internal ID; length, collisions, path safety and control characters are bounded, and an
   arbitrary remote ID is never used as a filename. Unknown limits stay distinct from the app's
   conservative request budgets.
8. **Disposition of ADR 0005 (record with this decision).** Recommendation: **accept ADR 0005 as
   written** as the transport peer-policy and secret-lifetime baseline; `List models`, attachment
   requests and any approved search ride the same peer matrix, redirect and byte policies, with no
   new exceptions. The owner records ADR 0005's disposition (accept / amend / reject) explicitly —
   its own status may only change through that human record, and rejecting it would block every
   gated step below.

## Explicitly refused (recorded so no shell re-litigates)

No shared app key or embedded shared secret; no hidden fallback or automatic provider switch (an
unreachable home server never routes to a paid service); no model or provider inference; no LAN or
internet scanning; no background catalog polling, background retry or telemetry; no relay, proxy or
intermediary that sees keys or content; no credential in a query string; no redirect following
(ADR 0005). A change of destination for an existing conversation requires showing the history,
files and memory that would be sent, and explicit confirmation, with zero requests until then.

## Migration behavior

No document-format change is proposed beyond what gate B (ADR 0007) already versions. Existing
provider records keep their data; enforcement is forward-only: an already-stored credential remains
bound to the canonical destination it was issued for, and the step-9 regression suite proves an old
reference cannot resolve for a newly edited destination. Preset introduction changes no existing
custom record. If the owner amends any item, migration follows the amendment; none is implied here.

## Security and privacy impact

- Closes the credential-carry-across finding class (two-origin tests in plan step 9 make the
  intended refusal executable).
- Keeps ADR 0003/0005 guarantees intact: opaque refs, two lifetimes, no plaintext, peer evidence per
  runtime, redirects refused.
- Honest capability labels prevent silent over-reach (sending images, files or reasoning to a model
  that cannot handle them, or guessing limits).
- Per-vendor browser-custody review prevents shipping a route whose vendor disclaims browser keys.

## Affected plan steps

From the plan's Owner decision gates table: **plan steps 9, 15, 16, 17 and 18**. (Step 9 starts with
the injected two-origin failing tests.)

## Safe state while this decision is pending

- **Blocked:** presets, `List models`, per-vendor browser-custody advertising, destination-change
  confirmation UX with new persistence, any new network operation, credential-lifetime changes.
- **Continues:** the current `Test → Probe` rule and manual provider form unchanged; steps 4–7 and
  13–14; offline fake-transport coverage of the existing form and transport (plan step 9's test
  scaffolding may land as failing regressions without changing behavior); ADR 0005 was accepted as
  written on 2026-12-28 (Entry 20) and describes the code that exists.

## Approval

**Recorded:** Approved by the repository owner on 2026-12-28 — items 1–7 as proposed and item 8 as
accepting ADR 0005 as written; see `docs/acceptance/family-chat.md` Entry 20. Vendor guidance links
cited at drafting time remain protocol references; direct browser routes for paid vendors and live
route proof still require explicit per-vendor approval/verification and are not inferred here.

**Owner-delegated route approval (recorded in `docs/acceptance/family-chat.md` Entry 35):**
**OpenAI and Anthropic** direct client routes are approved on Web (isolated origin
`https://pi-mobile.pages.dev`) and native under the convenience-grade user-owned-key model:
session-only by default, no shared or embedded key, no relay, explicit key-safety disclosure and the
isolated-origin caveat. Their advertised route status stays honest that live/platform verification
(H5) is still pending before claiming verified support. Home/custom OpenAI-compatible servers may
be configured under the existing ADR 0005/0008 HTTP/HTTPS/LAN consent policy. No other vendors are
approved. ADR 0005 remains accepted as written.

## Alternatives not taken

- **Reuse credentials across "equivalent" providers on the same host.** Refused: the base path is
  part of the destination; one host can front different backends with different keys and retention.
- **Bundling a working key or a free tier for onboarding.** Refused: contradicts the owner's
  confirmed individual-ownership decision and creates a shared-secret liability.
- **Auto-detecting providers on the LAN.** Refused: scanning is discovery of the user's network by
  the app, prohibited by the Director's explicit-endpoint model.
- **Listing models automatically on launch/return for speed.** Refused: hidden network traffic and
  a leak of the origin to endpoints before consent.
- **Using the provider-reported ID as the internal ID.** Refused: slashes, collisions, path
  traversal and control characters in remote strings; the internal mapping is bounded and local.
- **Accepting ADR 0005 implicitly because code already follows it.** Refused: an ADR's status moves
  only by a recorded human disposition; this row can only recommend it.
