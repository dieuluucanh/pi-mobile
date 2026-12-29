# ADR 0005: Transport peer policy and secret lifetime

- **Status:** Accepted (owner disposition recorded 2026-12-28; `docs/acceptance/family-chat.md` Entry 20)
- **Date:** 2026-12-22
- **Owners:** F2 transport (`packages/storage/src/transport`), F2 provider policy
  (`packages/core/src/endpoints`, `packages/core/src/transport`), Web and mobile compositions
  (`apps/web/src/lib/transport.ts`, `apps/mobile/lib`)
- **Related:** `packages/storage/src/transport/{peer,policy,pipeline,secrets}.ts`,
  `packages/storage/src/transport/{node,web,expo}-peer.ts`,
  `packages/storage/src/transport/{node,web,expo}-driver.ts`, `packages/core/src/endpoints/`,
  `docs/architecture.md` §5 and §12, `threat-model.md`, `docs/adr/0003-secret-ref.md`,
  `docs/adr/0004-vault.md`

## Context

F2 opens the one transport boundary (`packages/storage/src/transport/**`) and must decide two
things that outlive the milestone: what a connection may claim about the peer it reached, and how
long a provider secret lives.

The runtimes differ in what they can observe. Node can validate TLS and can resolve a name and read
the address the socket actually connected to. A browser and React Native validate TLS but expose no
connected address at all. At the same time, plaintext HTTP is legitimate for two cases the product
supports: a loopback endpoint and a LAN endpoint the person explicitly consents to, where the
browser or app cannot see which machine answered.

The secret has the same shape of problem. A person may keep a key only for this session, or ask the
app to store it encrypted. The two have different lifetimes and must not be confused by a reader
that merely finds a reference.

## Decision

1. **A connection claims only the peer evidence it obtained.** The peer policy is pure: it decides
   before anything is sent, from the F0 endpoint classification and the request URL's canonical
   origin, and it never disables or bypasses platform TLS validation.
   - **HTTPS** is satisfied by `tls`: the platform transport validated the certificate and the
     hostname. A runtime without that capability refuses.
   - **A literal-IP target** (loopback or private literal, HTTP or HTTPS) is its own evidence: the
     address is the request target, so no name resolution happens and F0's canonical origin is the
     proof (`url-literal`).
   - **Plaintext HTTP to a name** that requires peer verification needs `connected-address`
     evidence. A runtime that cannot produce it refuses with `PeerUnverifiable` and sends nothing.
   - A denied endpoint, or a request URL whose classification differs from the provider's, is
     `EndpointDenied` before any check. A verifier may not claim a check it did not perform, or a
     different host: mismatched evidence is `PeerUnverifiable`.
2. **Classification × runtime matrix.** The cells are the decided outcome; `MixedContent` and
   `PlatformBlocked` are the platform refusals that can precede the peer decision.

   | Endpoint (F0)                              | Node                | Web                                  | Expo / React Native                     |
   | ------------------------------------------ | ------------------- | ------------------------------------ | --------------------------------------- |
   | Denied (metadata, link-local, ambiguous)   | `EndpointDenied`    | `EndpointDenied`                     | `EndpointDenied`                        |
   | HTTPS, any allowed host                    | `tls`               | `tls`                                | `tls`                                   |
   | HTTP literal IP (loopback / consented LAN) | `url-literal`       | `url-literal` (`MixedContent` first) | `url-literal` (`PlatformBlocked` first) |
   | HTTP name, `requiresPeerVerification`      | `connected-address` | `PeerUnverifiable`                   | `PeerUnverifiable`                      |
   | HTTP name, no peer verification required   | `PeerUnverifiable`  | `PeerUnverifiable`                   | `PeerUnverifiable`                      |

   The browser and React Native limitations are recorded as named NOT RUN evidence in
   `docs/acceptance/F2.md`, never as platform debt that weakens the policy.

3. **Redirects are never followed.** Every 3xx is refused before a body byte is read and `Location`
   is never read, so no response origin can differ from the pinned request origin and an
   HTTPS→HTTP downgrade has no path.
4. **A secret has exactly one of two lifetimes.**
   - **Session-only:** an in-memory vault slot whose reference embeds that instance's random owner
     token. A new process refuses it by construction; nothing is persisted.
   - **Persistent:** an encrypted vault row referenced by an opaque `sref_` value (24 random bytes,
     validated by the same shape parser as every reference). Reading it requires the encrypted row
     and an unlocked vault, and the durable data key is kept separately from the records: in the
     OS secure store on mobile and derived from the launch passphrase on Web.

   A reader tries the session source first and falls back to the persistent source only on
   `NotFound`. A locked vault therefore stays `VaultLocked` and never falls back to plaintext, and
   an error never carries the secret or the reference.

## Consequences

- The rule is decidable offline and identically on every runtime; a runtime can only refuse, never
  weaken a row. The browser and RN limitations are visible as typed failures and as NOT RUN
  evidence rather than as silent policy differences.
- Plaintext LAN HTTP to a name is usable only from Node. That is a deliberate restriction, not an
  oversight: a browser cannot tell which host answered.
- Literal-IP plaintext HTTP is allowed on every runtime as far as the peer rule is concerned; the
  browser's mixed-content rule and the app's cleartext configuration can still refuse it first.
- Session-only secrets do not survive a reload; persistent ones survive only with an unlocked
  vault. Neither is ever written in plaintext.

## Residual risk

- A literal-IP target is trusted because the URL is the target; a hostile local service on that IP
  is indistinguishable from the intended one. Consent remains the person's decision.
- TLS evidence is exactly as good as the platform's trust store and the runtime's implementation;
  this project performs no independent TLS verification of its own.
- On Web the passphrase-derived key lives in page memory: XSS or a hostile extension is outside the
  app's control (`docs/architecture.md` §13).
- No runtime claim here was validated on a physical Android or iOS device (H4/H5, NOT RUN).

## Basis

- The F2 plan's recorded Director decision of 2026-12-13 (peer rule), `.pi/plans/
2026-12-13-1120-f2-providers-secrets-streaming.md`.
- `docs/architecture.md` §5 (endpoint classification and peer verification) and §12 (transport
  confinement boundary).
- The vault and key-model decisions of `docs/adr/0004-vault.md` and the reference format of
  `docs/adr/0003-secret-ref.md`.

This ADR is **Accepted** (owner disposition recorded 2026-12-28; `docs/acceptance/family-chat.md`
Entry 20, item 8). Tests, checks and a plan-review verdict are not approval; new changes to the peer
or secret-lifetime policy need their own recorded decision.
