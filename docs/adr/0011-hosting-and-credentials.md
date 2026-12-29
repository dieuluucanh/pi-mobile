# ADR 0011: Hosting — zero-cost origin isolation and the credential model

- **Status:** Accepted — Cloudflare Pages isolated-origin target, credential model and publication mechanism recorded 2026-12-28 (`docs/acceptance/family-chat.md` Entry 20 and Entry 35); publication remains an owner-only, not-yet-performed action
- **Date:** 2026-12-26
- **Owners:** Repository owner (publication is a human action); release tooling
  (`apps/web/vite.config.ts`, `apps/web/`, `.github/workflows/`), F2 transport origin policy
  (`packages/storage/src/transport/`, `packages/core/src/endpoints/`)
- **Related:** `docs/plans/family-chat-production.md` §"Pick the origin and credential model
  together", `docs/adr/0004-vault.md`, `docs/adr/0005-transport-peer-policy.md`,
  `docs/adr/0006-web-key-custody.md`, `docs/adr/0008-provider-policy.md`,
  `docs/adr/0009-file-attachments.md`, `.github/workflows/ci.yml`, `threat-model.md`,
  `docs/acceptance/family-chat.md` (Entry 2)

## Context

The family release should be reachable through **one HTTPS link with no paid domain**. The plan
carries an unverified hosting hint — a GitHub Pages **project site** at
`https://dieuluucanh.github.io/pi-mobile/` _if_ the owner is `dieuluucanh` and the repository is
`pi-mobile` — and warns that the sibling `/pi-desktop/` path is already advertised by the Desktop
README. Browser storage is scoped to the **origin**, not the path: any page under the same
`dieuluucanh.github.io` origin can read the same IndexedDB, so a unique database name or worker
scope cannot isolate app data, and GitHub itself cautions against sensitive transactions on Pages.
Entering a provider key is a sensitive transaction. No target, ownership or deployment was
confirmed in the plan review. This ADR proposes the target policy and the credential model so steps
26/29 can build toward a recorded answer; publication itself remains owner-only (steps 31–32).

## Decision (accepted — owner disposition recorded)

1. **Zero-cost only, and verified before use.** No paid domain or hosting plan. The owner's
   recorded checklist (Entry 35): Cloudflare Pages project name **`pi-mobile`**, final origin
   **`https://pi-mobile.pages.dev`**, deployment base **`/`**, owner-controlled Cloudflare account
   handle `dieuluucanh` on the **zero-cost** plan (owner confirmed; no personal address stored);
   GitHub repository **`https://github.com/dieuluucanh/pi-mobile`** owned by `dieuluucanh`,
   **public**, with the owner holding publication rights. The origin is new and isolated with no
   same-origin sibling content or service workers expected, to be verified on deployment. The
   root user site and the Desktop site are never replaced or reused.
2. **Two roles, two origins.**
   - **Credential-free entry/demo origin:** a public GitHub Pages deployment (project-site build
     under an explicit `/pi-mobile/` base) may host an entry page or synthetic demo. It must never
     accept, prompt for, store or transit provider credentials or real user data; its demo path
     rejects secret-shaped input.
   - **App origin with credentials:** real family use with real keys requires an **isolated origin
     of its own** — recommended: a dedicated free `<project>.pages.dev` (Cloudflare Pages) app
     built from the same reviewed repository, with response headers configured, after checking
     current plan limits and terms. If the owner requires GitHub Pages alone, the Pages build stays
     credential-free until origin isolation and credential risk have a separately reviewed
     resolution; a shared-path compromise is not mitigated by obfuscation.
3. **Why a static host cannot hide a client key (recorded so no UI implies otherwise).** A direct
   client must hold the person's key long enough to send it to the chosen provider; the page's own
   code — or a malicious update, extension or compromised device — can observe it. Encryption at
   rest does not change this. Therefore: keys are never in code, build variables, bundles, source
   maps, public assets, URLs, cookies, telemetry, diagnostics, crash reports, exports, caches,
   screenshots or CI logs; a hosted app is **convenience-grade** (ADR 0004's Web caveat), and the
   UI says so.
4. **Credential policy per route.** User-entered keys are supported on the approved app origin only
   for services whose published guidance and tested platform policy **explicitly permit this client
   flow** (ADR 0008 Decision 3): default to in-memory session-only; persistent saving only where
   provider policy and this origin decision both allow. OpenAI's API-key guidance steers keys to
   server custody and Anthropic's SDK disables browser use by default, so each paid browser route
   needs the owner's explicit per-vendor approval; vendor routes requiring server custody are
   **disabled as direct routes** rather than proxied. No public relay, hidden proxy, mandatory
   account or embedded shared secret; a separately approved authenticated gateway would be its own
   future ADR with disclosed destination, cost and retention.
5. **Trusted origins are explicit.** The app origin (the approved isolated host) is the only origin
   whose pages may hold app storage; a family home server must be configured to allow exactly that
   origin's methods/headers/streaming (ADR 0008). Personal data stays at its original origin and
   moves only through explicit export/import. The service worker precaches only versioned static
   assets under the explicit base and never caches API traffic, authorization, uploads, exports or
   transcripts (plan step 26).
6. **Provider/platform support is tracked as a matrix, not a claim.** OpenAI, Anthropic and the home
   server are dispositioned **separately per platform** (web PWA, Android, iOS); unverified or
   blocked routes are labeled explicitly and stay credential-free; mocked transports and demos are
   never presented as provider support. Free hosting does not make provider usage free — usage
   charges remain the person's own.
7. **Publication stays a human, protected action.** `.github/workflows/ci.yml` remains read-only
   checks. The recorded publication mechanism (Entry 35) is a **protected manual-dispatch** GitHub
   Actions workflow using GitHub Environment **`production`** with a required reviewer, pinned
   action SHAs, pinned Node 24 / pnpm 10.34.9, a reviewed frozen install, offline checks, a
   read-only build, a full-content artifact scan, and **Cloudflare Pages Direct Upload** for project
   `pi-mobile`. The owner configures environment secrets `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` and creates/uses the Pages project; CI remains read-only; there is no
   deployment on pull requests; the agent never deploys or publishes. The incident runbook covers
   disabling a bad build, revoking exposed keys, notifying the family, and recording artifact
   digest/version/origin. The local git remote `origin` is
   `https://github.com/dieuluucanh/pi-mobile.git`; no network fetch/push was performed by the
   recording row.

## Migration behavior

No product-data migration. Build-base changes (`/pi-mobile/` vs `/`) produce different artifacts of
the same release; storage is origin-scoped, so **moving origins is a user data move** performed
only through explicit export/import (documented in Settings). A rollback must not strand records:
a previous client keeps refusing newer schemas (ADR 0002), and the tested path is redeploy of a
known-compatible artifact or a forward fix.

## Security and privacy impact

- Prevents the concrete shared-origin failure: a sibling Pages path (Desktop, a future project, or
  a compromised one) reading this app's IndexedDB history or vault.
- Keeps the key-exposure truth visible; the only routes allowed are ones whose vendors permit the
  flow and whose origin is isolated.
- No telemetry, no background traffic, no third-party scripts/fonts/icons on any hosted artifact.

## Affected plan steps

From the plan's Owner decision gates table: **plan steps 26, 29, 31 and 32** (PWA shell and headers;
protected publication workflow and runbook; owner release authorization; owner publication and live
evidence).

## Implementation state

- **Enabled by recorded decision:** authoring the protected manual-dispatch publication workflow
  and runbook for project `pi-mobile` / `https://pi-mobile.pages.dev` under base `/`, and the
  tested local rehearsal, with CI/code access read-only.
- **Owner-only / pending:** configuring environment secrets, creating/using the Pages project,
  enabling Pages write permissions, committing/pushing, running the workflow, deploying,
  publishing, and the H2/H3/H4/H5 release gates (plan steps 31–32); same-origin sibling/service
  worker absence is verified on deployment; live route support is never claimed before H5.

## Approval

**Accepted (owner-delegated):** On 2026-12-28 the repository owner selected **Cloudflare Pages**
for the isolated app origin under the owner-controlled account (handle `dieuluucanh`; no personal
address copied into the repository), approved deployment base `/`, the isolated-origin model and
credential policy (`docs/acceptance/family-chat.md` Entry 20). The checklist was recorded through
the delegated instruction in Entry 35: project name `pi-mobile`, final origin
`https://pi-mobile.pages.dev`, account handle `dieuluucanh` on the zero-cost plan, public GitHub
repository `https://github.com/dieuluucanh/pi-mobile` owned by `dieuluucanh` with owner-held
publication rights, new isolated origin with no same-origin sibling content or service workers
expected (verify on deployment), and the protected manual-dispatch Environment `production`
Direct-Upload mechanism above. Publication remains a human owner action and has not occurred;
no email/contact address is stored in the repository.

## Alternatives not taken

- **Ship the credentialed app directly on the GitHub Pages project path.** Refused: same-origin
  storage is shared with every sibling path, GitHub cautions against sensitive transactions on
  Pages, and a unique DB name is not isolation.
- **A paid domain for "real" isolation.** Refused under the zero-cost target; a free isolated
  origin achieves the isolation property that matters.
- **Replacing or reusing the root user site or `/pi-desktop/`.** Refused: different deployments and
  audiences; overwriting someone else's site is a publication-rights violation.
- **A small relay holding everyone's keys "just for the family link".** Refused as proposed: it is
  a shared secret and an undisclosed destination; any gateway needs its own approved ADR with
  disclosure.
- **Obfuscating the key in client state to "protect" it on a shared origin.** Refused: client-side
  obfuscation is theater (Decision 3) and encourages the exact false reassurance the ADR records.
- **Publishing first and deciding the origin model later.** Refused: the family audience does not
  make a public link private; publication is the last, owner-only step (H1–H3 first).
