# Owner review packet — H1 hygiene/staging, H2 fresh security review, H3 license/notices/rights

Status: **prepared for owner review; H1, H2 and H3 are all PENDING and no sign-off is recorded
here.** This is a redacted owner-review artifact for plan step 30 / step 31. Nothing may be
distributed, pushed or published before the owner records disposition for H1–H3 (plan step 31) and
completes the later owner steps in [`docs/owner-handoff.md`](owner-handoff.md). This packet contains
no secrets, credentials, personal email addresses, private paths or private user content.

Authority: [`AGENTS.md`](../AGENTS.md), [`DIRECTOR.md`](../DIRECTOR.md) (read-only),
[`docs/plans/family-chat-production.md`](plans/family-chat-production.md) §Verification/Acceptance
checklist, [`threat-model.md`](../threat-model.md), ADRs 0001–0011, and the evidence log
[`docs/acceptance/family-chat.md`](acceptance/family-chat.md) (final Entry 42). Owner dispositions
already recorded: Entry 20 (decisions A–E, dependency review, C8 literal option A) and Entry 35
(license MIT, paid route approval, publication checklist, native export decision, formatting).

---

## H1 — Hygiene, staging and repository boundaries (PENDING)

### Current evidence (worktree-only, uncommitted)

- **Candidate:** local `master` at HEAD `adfce8b131a7ca9708aaee8a367333452d037af9`; all family-chat
  work since then is **unstaged worktree changes** (modified and untracked product paths). No staging
  (`git diff --cached --name-only` is empty), commit, amend, reset, stash, revert or push was done by
  any build row; no push or fetch occurred.
- **Private roots untouched:** `.pi/` and `agent/` are anchored in `.gitignore` (`/.pi/`, `/agent/`)
  and were never read, copied, staged or listed as product paths. No `.env*`, credentials, session
  directories or private profiles are in the candidate.
- **Authority and history preserved:** `DIRECTOR.md` was not edited (pinned bytes in
  `docs/acceptance/F0.md`); earlier acceptance Entries 1–41, plan files and guards were not
  weakened/rewritten. Generated `docs/capability-matrix.md` regenerated through its documented
  command with bytes unchanged (`5807 bytes`, sha256
  `4b6f575dca5492c6fb19d4d0e7a0c2f995be1a726f92f139401c29f41b4e8fb9`).
- **Fixture provenance and scan:** `fixtures/pi/PROVENANCE.md` records the Pi 1.8.0 release, tag
  commit, npm shasum/integrity, source blobs/SHA-256, sanitization and MIT notice;
  `fixtures/storage/PROVENANCE.md` and `fixtures/usefulness/PROVENANCE.md` record provenance for
  storage and usefulness fixtures. `fixtures/security/` holds 8 obvious fake payload files with 9
  reviewed exact path/rule/hash entries in `fixtures/security/exceptions.json`; no exemption by
  extension, basename or directory exists. `corepack pnpm check:fixtures` scans the worktree corpus
  (98 files / 659117 bytes) and matches the 9 reviewed findings; after staging, the owner must also
  run `corepack pnpm check:fixtures --verify-index` against the real index.
- **Local guard/purity evidence (all exit 0 in the final serial run recorded in Entry 42):**
  `format:check`, `check:docs`, `check:repo` (ignores/private-root/authority/index hygiene),
  `check:fixtures`, `check:guards` (all guard probes/negatives), `check:purity` (25 effective-config
  negatives plus transport confinement probes), `check:dist` (no test support/sentinel/fake markers
  or forbidden imports in emitted output), `check:process-tree`, offline `check:expo`,
  `check:storage-fixtures` (12 entries v1–v5), `corpus:check` (10 workspaces / 500 sessions), and
  `tooling/check-release-artifact.mjs` (full-content digest scan). These are **local results**, not
  hosted-CI results.
- **Honest limits:** hosted CI is **NOT RUN**; no physical device, live provider, deployment,
  publication or hosted environment exists from this work.

### Exact owner staging rules (H1)

1. Review the full changed/untracked product-path inventory in
   [`docs/owner-handoff.md`](owner-handoff.md) §"Changed/untracked product-path inventory" and inspect
   the diff. Do not stage unrelated/private/generated files.
2. Never stage `.pi/`, `agent/`, `node_modules/`, `dist/`, `build/`, `coverage/`, `artifacts/`,
   `.expo/`, `.vite/`, `*.tsbuildinfo`, `.env*`, logs or OS metadata. `.gitignore` already excludes
   them; verify they remain untracked/ignored.
3. Stage **explicit reviewed product paths only** — do not use `git add -A` or a blanket directory
   add. Examples (adjust to the reviewed inventory):
   `git add -- LICENSE THIRD_PARTY_NOTICES.md README.md CONTRIBUTING.md package.json pnpm-lock.yaml ...`
   with each reviewed path listed or reviewed hunk by hunk (`git add -p`), including the new files
   under `docs/`, `apps/`, `packages/`, `fixtures/`, `tooling/` and `.github/workflows/publish.yml`.
4. Do not stage `DIRECTOR.md` (it stays byte-identical and ignored) and do not stage any prior
   acceptance history rewrite (Entry 42 is an append only).
5. Verify the index before committing:
   `git status --short`, `git diff --cached --check`, `git diff --cached --stat`,
   `git diff --cached --name-status`, and inspect the staged diff. Confirm no `.pi/`, `agent/`,
   `dist/`, secret or private path is staged.
6. Run `corepack pnpm check:fixtures --verify-index` with the staged candidate and confirm the same
   98 files / 9 reviewed findings as the worktree scan. Re-run the local checks if any staged hunk
   differs from the reviewed worktree.
7. Commit only after H2/H3 disposition is recorded (owner action; agents never stage/commit/push).
   Use any owner-chosen message; keep the worktree uncommitted until then.

### H1 sign-off (owner only — intentionally blank)

| Reviewer handle | Date (local, zone) | Candidate commit/candidate | Disposition (approve / reject / notes) | Notes |
| --------------- | ------------------ | -------------------------- | -------------------------------------- | ----- |
| Pending         | Pending            | Pending                    | **Pending owner H1 review**            |       |

---

## H2 — Fresh security review packet (PENDING)

Scope: **fresh human security review of all family-chat changes since the earlier R1 H2 disposition
of T17/T18/T19 (2026-12-22)**, including the web key-custody amendment, provider/credential policy,
attachments, portability, search/citations/audit, PWA/CSP/service worker, native folder save and the
protected publication workflow. This packet summarises the security-relevant design and evidence for
the reviewer; it does not replace reading the code/tests or constitute a security sign-off.

Primary reference: [`threat-model.md`](../threat-model.md) (assets, trust boundaries, T1–T19 /
I1–I14 catalogue, updated family-chat controls and residual risks), plus ADRs 0004–0011.

### High-risk changes for reviewer attention (across rows)

| Area                                           | High-risk changes to review                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Key locations / evidence                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web key custody                                | Automatic origin-scoped, non-extractable history key separate from the passphrase vault; durable provider keys and optional protected history in the passphrase vault; legacy passphrase vaults preserved/unmixed; temporary chat warning; explicit destructive reset; lock clears live key/drafts/views and invalidates background results; failed provisioning/crash/quota/unknown version leave data intact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `apps/web/src/App.tsx`, `apps/web/src/lib/storage.ts`, `apps/web/src/screens/VaultScreen.tsx`, `apps/web/src/screens/TemporaryChat.tsx`, `packages/core/src/bootstrap/**`, `packages/storage/src/vault/**`, `packages/storage/src/web.ts`, `apps/web/e2e/first-run.spec.ts`, `apps/web/e2e/privacy.spec.ts`, ADR 0006                                                                                                                       |
| Vault/crypto and platform isolation            | AES-256-GCM record AAD binds domain/kind/id/revision; fresh nonce from injected source; no caller nonce; PBKDF2 floor/iterations; SecureStore iOS accessibility/Android backup exclusion; platform entry isolation (`./web`, `./expo`, `./node`); no plaintext fallback or plaintext metadata                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `packages/storage/src/vault/**`, `packages/storage/src/adapters/**`, `packages/storage/src/schema.ts` (revision 5), `packages/storage/src/store/**`, `packages/storage/src/vault/raw-records.test.ts`, `apps/mobile/lib/storage.ts`, `apps/mobile/components/{StorageProvider,VaultGate}.tsx`, `check:purity`, `check:dist`                                                                                                                 |
| Transport and peer policy                      | Single transport boundary `packages/storage/src/transport/**`; core remains network-free (ESLint + purity negatives); endpoint classification denies metadata/link-local/ambiguous/special-use and unsupported LAN names; HTTPS TLS validation only; LAN HTTP requires same-record consent/warning; peer verification refuses unobservable named-plaintext targets; no redirects followed; origin/status/byte/event/timeout caps; secret lifetimes (session-only in-memory vs encrypted `sref_` row); locked vault never falls back                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `packages/core/src/endpoints/**`, `packages/core/src/transport/**`, `packages/storage/src/transport/{policy,peer,pipeline,node-driver,web-driver,expo-driver,secrets,provider-check}.ts`, `packages/storage/src/transport/enforcement.test.ts`, `peer.test.ts`, `apps/web/e2e/providers.spec.ts`, `app-origin.spec.ts`, ADR 0005/0008                                                                                                       |
| Credentials, destinations and provider routes  | Canonical destination binding across endpoint/protocol/provider/credential generation; endpoint edit detaches old refs, clears LAN consent, invalidates checks, removes failed-save slots; no key crossover across fake origins or fallback; session-only default, encrypted save by choice, no shared/embed key/relay; approved OpenAI/Anthropic direct routes labelled `approved-unverified` with honest H4/H5-pending copy; custom/home server HTTP/HTTPS/LAN policy; reviewed Anthropic non-secret direct-browser/version headers only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `packages/core/src/providers/{setup,credential-save,rules,picker,discovery,probe,capabilities}.ts`, `packages/core/src/i18n/messages.ts`, `packages/core/src/transport/protocols/anthropic-messages.ts`, `packages/storage/src/transport/{provider-check,secrets}.ts`, `packages/core/src/providers/destination-binding.test.ts`, `packages/storage/src/transport/transport-audit.test.ts`, `docs/adr/0008-provider-policy.md`, Entry 35/41 |
| Attachments and typed parts                    | Browser/native pickers; signature/MIME/extension/size/count/aggregate/encoded-request validation; encrypted attachment manifest/metadata/blob stores outside JSONL with identity-bound AAD; file text untrusted data; deletion/cascade/orphan cleanup; incognito zero artifacts; capability intersection for PDF/JPEG typed parts; `clip.mp4`/`voice.m4a` blocked/redirected with zero transmission; metadata stripping only where guaranteed; no provider upload API/public URL; preprocessing execution `false`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `packages/core/src/attachments/**`, `packages/core/src/transport/parts.ts`, `packages/storage/src/attachments.ts`, `packages/storage/src/store/attachment-records.ts`, `packages/storage/src/transport/protocol-bodies.test.ts`, `apps/web/e2e/attachments.spec.ts`, ADR 0009                                                                                                                                                               |
| Portability/import/export sanitization         | Bounded preview-first `workspace.zip`/Pi import using `fflate` 0.8.4; path validation (no absolute/drive/backslash/NUL/control/traversal, duplicate/case-collision refusal), bounds/ratio/method/encryption/header/CRC/inflated-size/truncation checks; staged commit (no filesystem extraction/symlink handling); unknown Pi lines kept opaque inert; imported profiles/settings/archives cannot grant trust, tools, preprocessing, LAN consent, endpoint authorization or credentials (credential slots stripped, LAN consent forced off); export free-form + final archive scan, default no secrets, preview/consent; scanner is conservative not proof                                                                                                                                                                                                                                                                                                                                                                                  | `packages/core/src/portability/**`, `packages/core/src/pi/**`, `packages/storage/src/archive/**`, `packages/storage/src/config/export-service.ts`, `apps/web/e2e/transfer.spec.ts`, `packages/core/src/portability/*.test.ts`, `apps/web/e2e/first-family-journey.spec.ts`                                                                                                                                                                  |
| Native folder save                             | Pure orchestration + injectable port; approved `expo-file-system` 19.0.24 directory picker only on explicit confirmation; silent cancel; refuse existing archive name without overwrite; verify written existence/size; clean only newly created partial file on failure; filename-only errors (no paths/URIs); no new sharing dependency                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `packages/storage/src/archive/native-save.ts`, `apps/mobile/lib/native-save.ts`, `packages/storage/src/transport/native-journey.test.ts`, Entry 40                                                                                                                                                                                                                                                                                          |
| Search, citations and audit                    | Disabled by default; one approved `openai-responses` provider-hosted `web_search` path; explicit per-turn consent disclosure (provider, downstream search service, data sent, cost/retention, bounds) before any tool call; ≤ 5 calls/turn guard/provider cap, 60 s wall-clock with visible Stop, existing byte caps, hard stop on rate/budget; no scraping proxy/second engine/silent retry; incognito disables tool and writes no audit; citations strictly bound to returned sources with safe `http(s)` URL/no userinfo/control chars, bounded spans, retrieval time/attribution; tampered/unknown citation metadata inert/omitted; `citations.md` deterministic; minimal append-only encrypted revision-5 audit (opaque refs, provider id, tool/version, timestamp, outcome, bounded counts, cost bucket; no raw query/key/page content), read-only redacted Support/Privacy view; page text/imported content treated as untrusted prompt-injection data; live bounds/shape H5-pending and path stays disabled if bounds unenforceable | `packages/core/src/skills/**`, `packages/core/src/pi/assistant-citations.ts`, `packages/core/src/pi/{attachment-content,shapes}.ts`, `packages/storage/src/transport/web-search*`, `packages/storage/src/store/search-audit-records.ts`, `packages/storage/src/transport/transport-audit.test.ts`, `apps/web/e2e/web-search.spec.ts`, `packages/core/src/usefulness/**`, `docs/usefulness-review.md`, ADR 0010                              |
| PWA shell, CSP, headers, service worker        | Explicit base `/`; root URL path/query/fragment stripped before render (no IDs/content/keys in URLs, no static demo credential entry); manifest + original SVG icons; content-hashed cache version and static allowlist only; worker never intercepts/caches API/provider/auth/uploads/exports/transcripts/other origins/non-GET/non-precached paths; no background sync/push/telemetry/provider check; never reads/mutates/clears IndexedDB/product data; waits to activate, prompts reload only after active streams settle, stale tabs not auto-reloaded; `_headers` CSP (`connect-src 'self' https:`, `frame-ancestors 'none'`, upgrade-insecure-requests), no-referrer, nosniff, X-Frame-Options DENY, COOP/CORP, Permissions-Policy, HSTS, cache-control; meta CSP limitations documented; generic CSP cannot enumerate custom provider hosts (transport policy constrains); actual delivered headers/installability/origin isolation need post-deploy owner verification                                                             | `apps/web/public/{manifest.webmanifest,icons,_headers}`, `apps/web/pwa/sw-template.js`, `apps/web/src/lib/{route,pwa,streams}.ts`, `apps/web/index.html`, `apps/web/vite.config.ts`, `tooling/check-dist.mjs`, `apps/web/e2e/pwa.spec.ts`, `docs/pwa-shell.md`, `docs/pwa-assets.md`, ADR 0011                                                                                                                                              |
| Release/publication workflow and artifact scan | Manual `workflow_dispatch` only; job guard `refs/heads/master`; `permissions: contents: read` (no pages/OIDC write); full-SHA action pins; exact Node/pnpm; frozen install; serial offline checks; Chromium e2e; read-only build; `check:dist`; `tooling/check-release-artifact.mjs` fail-closed full-content allowlist/header/worker/source-map/symlink/scanner/digest scan; separate secret-free pinned CLI install (`wrangler@4.128.0` in `$RUNNER_TEMP`, exact version check, no manifest/lockfile change); final deploy step is the only secret-bearing step, invokes binary directly with metrics disabled, asserts non-empty without echo; Cloudflare Pages Direct Upload project `pi-mobile` isolated origin on zero-cost plan; rollback only compatible schema (older clients refuse newer), forward fix otherwise, origin moves via explicit export/import; **not run**                                                                                                                                                           | `.github/workflows/{ci,publish}.yml`, `tooling/check-release-artifact.mjs`, `packages/core/src/release/publication.test.ts`, `docs/publication-runbook.md`, ADR 0011, Entry 41                                                                                                                                                                                                                                                              |
| Memory/incognito and support diagnostics       | Explicit remember preview/Save; ceiling-limited access, global requires policy + explicit include; delimited context as data; bounded 500-record/16 MiB scan with 32 KiB final budget; pinned-first ordering; snapshots immutable; incognito ephemeral with zero session/index/memory/search/audit writes; manual lock/auto-lock; redacted `support-bundle.zip` excludes keys/prompts/transcripts/attachment/memory bodies/raw provider errors/private paths                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `packages/core/src/memory/**`, `apps/web/src/screens/{SupportScreen,TransferScreen}.tsx`, `apps/mobile/components/AttachmentTray.tsx`, `apps/web/e2e/{memory,incognito,privacy,local-search}.spec.ts`, `packages/storage/src/vault/raw-records.test.ts`                                                                                                                                                                                     |

### Reviewer questions / checklist (answer with redacted notes; do not paste secrets)

1. Does the amended web key-custody model (automatic history key + separate passphrase vault +
   temporary chat) match ADR 0006 and the threat model, with no key mixing, no plaintext fallback and
   correct lock/reset/provisioning failure behavior?
2. Are credential bindings, endpoint/protocol edits, LAN consent, peer verification, redirect refusal,
   transport confinement and session-only/persistent secret lifetimes coherent across Test, List,
   Probe, Send, attachments and search? Any path that can reuse a key across origins or bypass the
   transport policy?
3. Do the approved OpenAI/Anthropic route labels remain honest (`approved-unverified`, H4/H5
   pending, no verified support/other vendor claim)? Any route/header/secret leak or shared key?
4. Are attachment validation, encrypted storage/AAD, budgets, typed-part encoding, capability gates,
   blocked media, retention/cascade/orphan cleanup and incognito zero-artifact behavior sound?
5. Does preview-first import/export validate paths/versions/sizes/ratio/CRC/truncation and sanitize
   imported content so it cannot grant trust/tools/LAN/endpoint/credentials? Is export scanning
   applied before any plaintext leaves encryption? Is native folder save non-overwriting and
   path-free in errors?
6. Does provider-hosted search require explicit per-turn consent, keep search disabled in incognito,
   bind citations only to returned sources, reject unsafe/tampered citations, write only minimal
   redacted audit and avoid hidden engines/proxies/retries? Do live-provider bounds remain clearly
   H5-pending with a disable-if-unenforceable rule?
7. Does the PWA shell/worker/header policy preserve no-hidden-traffic, no-caching of
   API/auth/uploads/exports/transcripts, offline/stale-tab safety and no product-data clearing, with
   meta-CSP limits and post-deploy header checks understood?
8. Does the publication workflow isolate secrets (secret-free CLI install; only the final deploy
   step references secrets; read-only permissions; protected environment required reviewer + master
   branch restriction to be configured by owner), validate artifact contents/digests and preserve
   the forward-only rollback constraint?
9. Are the updated `threat-model.md` residual risks, the earlier T17/T18/T19 dispositions and the
   no-waiver rule accurate? Any unaddressed threat, privacy regression or required migration/schema
   refusal issue?
10. Do the fixture provenance/exception table and guard/purity proofs remain intact, with no guard
    weakening or private root touched?

### H2 sign-off (owner/reviewer only — intentionally blank, PENDING)

| Reviewer handle | Date (local, zone) | Reviewed commit/candidate | Threats/areas reviewed           | Disposition (approve / reject / conditions) | Redacted notes/evidence ref |
| --------------- | ------------------ | ------------------------- | -------------------------------- | ------------------------------------------- | --------------------------- |
| Pending         | Pending            | Pending                   | All family-chat changes since R1 | **Pending owner H2 review**                 |                             |

---

## H3 — License, notices, assets, remote/CI and publication rights (PENDING)

Checklist and current facts (owner review and sign-off required; no legal-completeness claim):

- [ ] **Repository license:** MIT `LICENSE` with `Copyright (c) 2026 dieuluucanh` and `"license":
"MIT"` in root/workspace manifests (owner-delegated Entry 35). Confirm this is the intended
      public license and copyright holder line (no personal email recorded).
- [ ] **Third-party notices:** [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) is a redacted
      draft inventory of declared runtime packages (observed SPDX identifiers), reviewed dev/CI
      tooling and upstream Pi fixture material. Legal/owner review is **pending**; transitive
      dependencies are not individually enumerated and exact copyright/license texts were not
      fabricated. Confirm notice/attribution completeness before distribution.
- [ ] **Upstream Pi fixtures:** `fixtures/pi/PROVENANCE.md` records MIT
      `Copyright (c) 2026 Earendil Inc.` and reproduces the required notice for retained material;
      confirm redistribution basis/notices.
- [ ] **Original SVG/PWA assets:** `apps/web/public/icons/{icon,maskable}.svg`,
      `manifest.webmanifest`, `_headers` and `sw-template.js` are original project content with
      rights/exposure recorded in [`docs/pwa-assets.md`](pwa-assets.md); confirm **Pi-Mobile**
      name/trademark/distribution posture and no third-party wordmark/logo.
- [ ] **Remote and visibility:** local `origin` is `https://github.com/dieuluucanh/pi-mobile.git`
      (fetch/push configured locally; **no fetch/push occurred**). Owner Entry 35 recorded the
      repository as owned by `dieuluucanh`, public, default branch `master` with publication rights.
      Confirm ownership/visibility/publication rights and that no private roots/credentials exist in
      the repository before pushing.
- [ ] **Hosting target and rights:** owner Entry 20/35 selected Cloudflare Pages Direct Upload project
      `pi-mobile`, isolated origin `https://pi-mobile.pages.dev`, base `/`, owner-controlled account
      handle `dieuluucanh`, **zero-cost** plan and no paid domain; confirm current terms/limits,
      account ownership, no same-origin sibling content/service workers and publication rights.
      GitHub Pages credential-free entry was not selected; root/Desktop sites are not replaced.
- [ ] **Hosted CI and secrets:** `.github/workflows/ci.yml` is read-only and **not hosted-run**;
      `.github/workflows/publish.yml` is manual/protected and **not run**; no GitHub Environment,
      secret, Cloudflare project or deployment exists from this build. The exact CI-only
      `wrangler@4.128.0` pin must be reviewed with hosted-tooling/cloud terms; owner configures
      Environment `production` required reviewer + deployment branch restriction to `master` and
      least-privilege `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID` secrets (never committed).
- [ ] **Publication rights and redistribution:** confirm the owner has the right to publish the
      repository, web artifact and any retained fixtures/assets, and that no personal data/contact
      addresses are included. `docs/publication-runbook.md` documents owner-only publication,
      rollback, forward-fix and incident handling.

### H3 sign-off (owner only — intentionally blank, PENDING)

| Owner handle | Date (local, zone) | License/notices disposition | Asset/rights disposition | Remote/CI/hosting/publication-rights disposition | Final H3 (approve / reject / conditions) |
| ------------ | ------------------ | --------------------------- | ------------------------ | ------------------------------------------------ | ---------------------------------------- |
| Pending      | Pending            | **Pending**                 | **Pending**              | **Pending**                                      | **Pending owner H3 review**              |

---

## Disposition boundary

- **H1, H2 and H3 are pending.** No row above is a passed gate, no owner sign-off is implied, and
  the worktree remains uncommitted/unstaged/undistributed.
- **Do not commit, push, enable hosted CI/secrets, create the Cloudflare project, run the publish
  workflow or distribute anything** until the owner completes H1–H3 review (plan step 31) and then
  performs the owner-only steps in [`docs/owner-handoff.md`](owner-handoff.md). Only the owner may
  record disposition; agents never make these decisions or claim acceptance.
