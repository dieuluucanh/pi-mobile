# Owner handoff — final review, commit/push, setup, publication and gate disposition

Status: **owner actions pending; nothing here has been performed by an agent.** This handoff covers
plan steps 30–32 and owner gates H1–H6. The worktree is **uncommitted and unstaged** at HEAD
`adfce8b131a7ca9708aaee8a367333452d037af9` on local `master`, with the reviewed family-chat changes
below plus this handoff, [`docs/review-packet-h1-h3.md`](review-packet-h1-h3.md) and
[`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md). No push, hosted CI run, secret setup,
Cloudflare project, deployment, publication, device check or live-provider check has occurred.

**No release/family-ready/verified-support claim is made.** Owner gates **H1–H3 are pending** and
must be recorded (plan step 31) before distribution; **H4–H6 are pending**; C1–C10 are not accepted.
Follow [`docs/publication-runbook.md`](publication-runbook.md) for the authoritative publication,
rollback and incident details.

## 0. Read these before acting

1. [`docs/review-packet-h1-h3.md`](review-packet-h1-h3.md) — H1 hygiene/staging, fresh H2 security
   review packet, H3 license/notices/rights checklist and blank sign-offs.
2. [`docs/acceptance/family-chat.md`](acceptance/family-chat.md) Entry 42 — final redacted evidence,
   per-criterion C1–C10 / H1–H6 status and non-claims.
3. [`threat-model.md`](../threat-model.md), [`docs/publication-runbook.md`](publication-runbook.md),
   [`docs/usefulness-review.md`](usefulness-review.md),
   [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md), [`LICENSE`](../LICENSE) and
   [`docs/pwa-assets.md`](pwa-assets.md).

## 1. Record H1–H3 owner disposition (plan step 31) — required before distribution

1. Review the redacted packet and fill the three owner sign-off tables in
   `docs/review-packet-h1-h3.md` (H1 hygiene/staging, fresh H2 security review, H3
   license/notices/assets/remote/hosted-CI/publication rights). Use handle-only identification and
   local date/zone; never include secrets, keys, personal email/contact data or private content.
2. Review `THIRD_PARTY_NOTICES.md` and `LICENSE` (MIT, `Copyright (c) 2026 dieuluucanh`) and confirm
   third-party notice/attribution completeness, retained upstream Pi MIT notice
   (`fixtures/pi/PROVENANCE.md`, `Copyright (c) 2026 Earendil Inc.`) and original PWA SVG/manifest
   asset rights (`docs/pwa-assets.md`). This draft does not claim legal completeness.
3. Confirm repository ownership/visibility/publication rights for
   `https://github.com/dieuluucanh/pi-mobile`, the Cloudflare zero-cost account handle `dieuluucanh`,
   Pages project `pi-mobile`, isolated origin `https://pi-mobile.pages.dev` and base `/` per Entry
   35 and the runbook.
4. If any review item is rejected or needs changes, stop and record the conditions; fix in a
   reviewed worktree and re-run the affected checks before staging. Do not waive H2/H3, weaken a
   guard or bypass a refusal.
5. Append the owner's disposition as a **new** acceptance entry after Entry 42 (do not rewrite
   Entries 1–42). Only after H1–H3 are dispositioned may distribution/publication proceed.

## 2. Stage, commit and push (H1 owner action; agents never commit/push)

1. Confirm the worktree and index before staging:
   `git status --short`, `git diff --cached --name-only` (must be empty), `git rev-parse HEAD`.
2. Inspect the complete sorted inventory in §8 below and the actual diff. Confirm no `.pi/`, `agent/`,
   `node_modules/`, `dist/`, `build/`, `coverage/`, `artifacts/`, `.expo/`, `.vite/`, `*.tsbuildinfo`,
   `.env*`, logs, OS metadata, secrets or private data are present. `DIRECTOR.md` stays untouched and
   ignored.
3. Stage **only reviewed product paths explicitly**. Do not use `git add -A` or `git add .`; use
   explicit paths or hunk-by-hunk (`git add -p`), for example:

   ```bash
   # Stage the reviewed inventory paths explicitly (add each reviewed path; repeat as needed):
   git add -- LICENSE THIRD_PARTY_NOTICES.md README.md CONTRIBUTING.md threat-model.md \
     package.json pnpm-lock.yaml eslint.config.mjs .github/workflows/publish.yml ...
   # or review every hunk interactively:
   git add -p
   ```

4. Verify the index:
   `git status --short`, `git diff --cached --check`, `git diff --cached --stat`,
   `git diff --cached --name-status` and inspect the staged diff. Confirm no ignored/private/generated
   path is staged.
5. Run the real-index fixture parity check on the staged candidate:
   `corepack pnpm check:fixtures --verify-index` (expect the same 98 files / 9 reviewed findings as
   the worktree check). Optionally re-run the full serial verification block from Entry 42 if any
   hunk differs from the reviewed worktree.
6. Commit with the owner's chosen message. Then push **only** the reviewed commit to the approved
   repository:

   ```bash
   git commit -m "<owner-reviewed message>"
   git push origin master
   ```

   Confirm `git status --short` is clean and `git log -1`/`git ls-remote origin master` match the
   intended commit if desired. Never rewrite history, force-push, or push `.pi/`/`agent/`.

## 3. GitHub repository and Environment `production` setup (owner-only)

1. Confirm the public GitHub repository `https://github.com/dieuluucanh/pi-mobile` has default branch
   exactly `master`, its pushed tree contains no `.pi/`, `agent/`, `.env*` or credential files, and a
   frozen install works on the pinned toolchain (`Node 24.22.2`, `corepack pnpm 10.34.9`).
2. In GitHub **Settings → Environments**, create environment **`production`** (the workflow cannot
   declare reviewers):
   - add the owner as a **required reviewer** (approval required before deployment);
   - restrict **deployment branches and tags** to the protected branch `master` (matching
     `refs/heads/master`), so other refs cannot deploy.
3. Add environment secrets **only to `production`** (never in repository files, logs, issues,
   screenshots or chat):
   - `CLOUDFLARE_ACCOUNT_ID` — owner Cloudflare account identifier;
   - `CLOUDFLARE_API_TOKEN` — least-privilege token scoped to the account and the `pi-mobile` Pages
     project (Pages deploy/edit only; no account-wide/unrelated permissions). Rotate/revoke in
     Cloudflare if exposure is suspected.
4. Confirm `.github/workflows/ci.yml` remains read-only and `.github/workflows/publish.yml` remains
   manual `workflow_dispatch` only on `refs/heads/master` with `permissions: contents: read` and no
   `pages: write`/`id-token: write`. Hosted CI has not run; if you enable/observe hosted CI, record
   only redacted results and do not claim it until it actually completes.

## 4. Cloudflare Pages setup (owner-only, before publish)

1. Sign in to the owner Cloudflare account handle `dieuluucanh`; confirm the **zero-cost** plan and
   current terms/limits before publication. No paid domain or plan is purchased.
2. Create/verify a **Direct Upload** Pages project named **`pi-mobile`**. Do not connect a build
   service that could deploy untrusted branches; the workflow uploads the reviewed `apps/web/dist`
   artifact directly. Confirm the origin is `https://pi-mobile.pages.dev`, base `/`.
3. Verify the origin is dedicated: no same-origin sibling content or pre-existing service workers on
   `pi-mobile.pages.dev` (browser storage/service workers are origin-scoped). Do not replace the root
   GitHub Pages user site or the Desktop `/pi-desktop/` site.
4. Confirm the Cloudflare token has only the scoped Pages permission needed for project `pi-mobile`;
   no secret is placed in the artifact, repository, workflow inputs or logs.

## 5. Manual publication and post-deploy verification (owner-only)

1. In GitHub **Actions**, select the `publish` workflow and choose **Run workflow** on `master`.
   Never run from a pull request, fork, tag or other branch. There are no user-controlled inputs.
2. Approve the `production` environment deployment as required reviewer when prompted. If the
   environment/branch rule is not configured, stop and finish §3–§4 first.
3. Let every step exit on its own: toolchain check, frozen install, offline checks, Chromium e2e,
   read-only build, `check:dist`, release artifact scan, secret-free pinned `wrangler@4.128.0` install
   into `$RUNNER_TEMP/pi-wrangler` with exact version/manifest check, then the sole secret-bearing
   deploy step. Do not bypass/cancel a failing step.
4. Record **redacted** evidence only (run URL/approver handle, commit SHA/branch, release artifact
   digest and file manifest summary, Cloudflare deployment id/project/origin, timestamp, redacted
   result/incident disposition; never tokens/account-secret values/keys/private paths/contact data).
5. Verify from a clean browser profile on `https://pi-mobile.pages.dev/` using the runbook §3.1
   checklist: link open, base `/` assets/manifest/icons, isolated origin/no sibling/worker, delivered
   `_headers` CSP/no-referrer/nosniff/framing/COOP/CORP/Permissions-Policy/HSTS/cache rules (note meta
   CSP cannot enforce frame-ancestors/X-Frame-Options/HSTS), service-worker scope/precache allowlist
   and no API/auth/upload/export/transcript/provider caching, reload/offline shell/update prompt,
   installability and no keys/test markers in bundles/URLs/logs/caches. Rehearse redeploy of a known
   compatible artifact and review rollback/forward-fix rules (never roll back across incompatible
   schemas; origin moves require explicit export/import; older clients refuse newer schemas).

## 6. Device, live-provider, home-server and usefulness checks (H4/H5/H6 — owner-only)

Use redacted evidence only; never paste real keys, private endpoints, personal email/contact data or
private content into the repository/packet/screenshots.

- **H4 physical Android/iOS/Web PWA checks:** on real devices record build/OS/browser/PWA-installed
  mode. Verify C1–C9 journeys that need device evidence: SecureStore restart and manual lock/
  auto-lock, offline reading/restart, five-minute real-device idle network observation (no hidden
  traffic), native document picker for PDF/JPEG, native save-to-chosen-folder for `workspace.zip` and
  `support-bundle.zip` (cancel silent, no overwrite, filename-only status), citation preview/Share of
  `citations.md`, keyboard/screen-reader/rotation/200% text/safe-area checks, and PWA install/offline/
  update behavior on Web (Chrome/Safari/Android as applicable).
- **H5 separately authorized live-provider checks:** only with your own credential entered
  session-only in Settings on the approved isolated origin or a native device; test OpenAI and
  Anthropic direct routes separately per platform (Test 200, streamed reply, model/thinking, failure/
  cancel/expired-key behavior) and the approved OpenAI Responses `Search web` path (explicit consent
  disclosure, ≤ 5 calls/turn, 60 s/Stop, byte limits, hard stop on rate/budget, live citation shape,
  safe URLs, two conflicting dated sources, no-sources, stale dates, malformed/unsafe citations,
  prompt-injection page text, truthful started/stopped/no-sources/unavailable status, minimal
  redacted audit, incognito disabled). If live search bounds cannot be enforced, keep that path
  disabled and record the block; do not substitute a proxy/other engine. Never claim verified
  support from offline tests alone.
- **H6 family-device home-server checks:** on a family device verify the custom OpenAI-compatible
  server setup/streaming/CORS over the approved HTTPS/loopback/LAN-consent policy, destination
  visibility, no automatic paid fallback/key crossover, and record only redacted results. A deployed
  HTTPS origin cannot promise access to an HTTP LAN server; keep browser/OS blocks honest.
- **Usefulness rubric:** score General vs Researcher on the scripted fixtures and later live path in
  `docs/usefulness-review.md` (0–3 per criterion; pass = 2/3 with no 0, no unsafe/fabricated link,
  no unsupported side-effect announcement). Fill reviewer fields/sign-off; leave rows pending until
  actually performed. Language-teacher/personal-assistant side effects remain later roadmap and must
  not be announced as available.
- Append redacted H4/H5/H6 and usefulness evidence as new entries; do not rewrite Entries 1–42.

## 7. Final C1–C10 / H1–H6 owner disposition and release decision

1. Review the per-criterion report in Entry 42 and the runbook/acceptance checklist. Record each
   criterion's actual platform status separately (Web pilot vs Android/iOS native vs complete
   release), provider route tested, tested features, failure behavior, outstanding risks and next
   owner action. Never include private endpoints/keys.
2. **Release rule:** only call the first end-to-end text flow a pilot. Mark the family release ready
   only after C1–C9, applicable human gates, the approved search subset, privacy review, usability
   walkthrough and rollback drill have evidence. A web-only result cannot establish cross-platform
   readiness. C8 keeps the owner literal-display disposition (Entry 20) and needs live allowed-origin
   proof; **C10 remains open** for encrypted two-device sync (`sync-bundle.enc`) and labeled
   preprocessing; **H4/H5/H6 remain pending** until performed; **H1–H3 remain pending** until signed.
   Later skills and the rest of M4 keep their own acceptance evidence.
3. If a bad deployment/incident occurs, follow `docs/publication-runbook.md` §4–§6: cancel the run,
   disable the workflow/redeploy only a compatible artifact or forward-fix, never roll back across
   incompatible schemas, revoke exposed Cloudflare/provider/GitHub credentials, notify family through
   your private channel (no addresses stored), and record a redacted timeline.

## 8. Changed/untracked product-path inventory (sorted, from `git status --porcelain -uall`)

This inventory excludes ignored/private roots (`.pi/`, `agent/`, `node_modules/`, `dist/`, etc.);
`.pi/` and `agent/` are untouched and untracked. `M` = modified tracked file, `??` = untracked new
file. `docs/owner-handoff.md` is added by this file itself. Review every path before explicit staging.

```text
 M apps/mobile/app/_layout.tsx
 M apps/mobile/app/index.tsx
 M apps/mobile/app/privacy.tsx
 M apps/mobile/app/session/[workspaceId]/[sessionId].tsx
 M apps/mobile/app/workspace/[workspaceId].tsx
 M apps/mobile/components/ChatTranscript.tsx
 M apps/mobile/components/ModelPicker.tsx
 M apps/mobile/components/ProviderForm.tsx
 M apps/mobile/components/SessionList.tsx
 M apps/mobile/components/StorageProvider.tsx
 M apps/mobile/components/ThinkingSettings.tsx
 M apps/mobile/components/VaultGate.tsx
 M apps/mobile/components/WorkspaceForm.tsx
 M apps/mobile/expo-env.d.ts
 M apps/mobile/lib/providers.ts
 M apps/mobile/lib/storage.ts
 M apps/mobile/lib/transport.ts
 M apps/mobile/package.json
 M apps/web/e2e/appearance.spec.ts
 M apps/web/e2e/app-origin.spec.ts
 M apps/web/e2e/chat-stream.spec.ts
 M apps/web/e2e/fixtures.ts
 M apps/web/e2e/incognito.spec.ts
 M apps/web/e2e/local-search.spec.ts
 M apps/web/e2e/memory.spec.ts
 M apps/web/e2e/model-selection.spec.ts
 M apps/web/e2e/privacy.spec.ts
 M apps/web/e2e/providers.spec.ts
 M apps/web/e2e/sessions.spec.ts
 M apps/web/e2e/shell.spec.ts
 M apps/web/index.html
 M apps/web/package.json
 M apps/web/src/App.tsx
 M apps/web/src/components/ModelPicker.tsx
 M apps/web/src/components/SessionList.tsx
 M apps/web/src/components/ThinkingSettings.tsx
 M apps/web/src/lib/chat.ts
 M apps/web/src/lib/labels.ts
 M apps/web/src/lib/providers.ts
 M apps/web/src/lib/storage.ts
 M apps/web/src/lib/transport.ts
 M apps/web/src/main.tsx
 M apps/web/src/screens/chat/Composer.tsx
 M apps/web/src/screens/chat/SessionControls.tsx
 M apps/web/src/screens/chat/TranscriptPanel.tsx
 M apps/web/src/screens/ChatScreen.tsx
 M apps/web/src/screens/ProvidersScreen.tsx
 M apps/web/src/screens/SupportScreen.tsx
 M apps/web/src/screens/VaultScreen.tsx
 M apps/web/src/styles.css
 M apps/web/vite.config.ts
 M CONTRIBUTING.md
 M docs/acceptance/family-chat.md
 M docs/adr/0005-transport-peer-policy.md
 M docs/adr/0006-web-key-custody.md
 M docs/adr/0007-project-identity.md
 M docs/adr/0008-provider-policy.md
 M docs/adr/0009-file-attachments.md
 M docs/adr/0010-web-search-scope.md
 M docs/adr/0011-hosting-and-credentials.md
 M docs/architecture.md
 M docs/dependency-review.md
 M docs/pi-compat.md
 M docs/testing.md
 M eslint.config.mjs
 M fixtures/contracts/catalog/valid/catalog.json
 M fixtures/contracts/config/valid/global.json
 M fixtures/contracts/config/valid/session.json
 M fixtures/contracts/config/valid/use-case.json
 M fixtures/contracts/config/valid/workspace.json
 M fixtures/contracts/workspace/invalid/bad-uuid.json
 M fixtures/contracts/workspace/invalid/forbidden-key.json
 M fixtures/contracts/workspace/invalid/unknown-field.json
 M fixtures/contracts/workspace/invalid/unsupported-version.json
 M fixtures/contracts/workspace/valid/workspace.json
 M fixtures/storage/manifest.json
 M fixtures/storage/PROVENANCE.md
 M fixtures/storage/v3-store.idb.json
 M fixtures/storage/v3-store.sqlite.b64
 M package.json
 M packages/core/package.json
 M packages/core/src/chat/readiness.test.ts
 M packages/core/src/chat/readiness.ts
 M packages/core/src/chat/stream.ts
 M packages/core/src/chat/transcript.test.ts
 M packages/core/src/chat/transcript.ts
 M packages/core/src/chat/turn-runner.ts
 M packages/core/src/config/export.test.ts
 M packages/core/src/config/export.ts
 M packages/core/src/contracts/config.test.ts
 M packages/core/src/contracts/config.ts
 M packages/core/src/contracts/documents.test.ts
 M packages/core/src/contracts/errors.ts
 M packages/core/src/contracts/index.ts
 M packages/core/src/contracts/parse.ts
 M packages/core/src/contracts/README.md
 M packages/core/src/contracts/schema.ts
 M packages/core/src/contracts/workspace-upgrade.ts
 M packages/core/src/i18n/messages.ts
 M packages/core/src/index.ts
 M packages/core/src/pi/index.ts
 M packages/core/src/pi/shapes.ts
 M packages/core/src/portable-globals.d.ts
 M packages/core/src/providers/index.ts
 M packages/core/src/providers/picker.test.ts
 M packages/core/src/providers/picker.ts
 M packages/core/src/providers/probe.ts
 M packages/core/src/providers/rules.test.ts
 M packages/core/src/providers/rules.ts
 M packages/core/src/providers/workspace-patch.ts
 M packages/core/src/session/index.ts
 M packages/core/src/session/payload.test.ts
 M packages/core/src/session/payload.ts
 M packages/core/src/transport/credentials.ts
 M packages/core/src/transport/errors.ts
 M packages/core/src/transport/events.ts
 M packages/core/src/transport/index.ts
 M packages/core/src/transport/port.test.ts
 M packages/core/src/transport/port.ts
 M packages/core/src/transport/protocols/anthropic-messages.test.ts
 M packages/core/src/transport/protocols/anthropic-messages.ts
 M packages/core/src/transport/protocols/openai-completions.ts
 M packages/core/src/transport/protocols/openai-responses.ts
 M packages/core/src/transport/turn.ts
 M packages/core/src/use-cases/catalog.ts
 M packages/core/src/use-cases/session.ts
 M packages/storage/package.json
 M packages/storage/README.md
 M packages/storage/src/config/export-service.ts
 M packages/storage/src/errors.ts
 M packages/storage/src/expo.ts
 M packages/storage/src/index.ts
 M packages/storage/src/node.ts
 M packages/storage/src/ports.ts
 M packages/storage/src/schema.test.ts
 M packages/storage/src/schema.ts
 M packages/storage/src/search/repository-corpus.ts
 M packages/storage/src/store/indexeddb.conformance.test.ts
 M packages/storage/src/store/indexeddb-store.test.ts
 M packages/storage/src/store/indexeddb-store.ts
 M packages/storage/src/store/node-sqlite.conformance.test.ts
 M packages/storage/src/store/sqlite-store.test.ts
 M packages/storage/src/store/sqlite-store.ts
 M packages/storage/src/test-support/store-conformance.ts
 M packages/storage/src/transport/provider-check.test.ts
 M packages/storage/src/transport/provider-check.ts
 M packages/storage/src/transport/transport-audit.test.ts
 M packages/storage/src/vault/envelope.ts
 M packages/storage/src/vault/raw-records.test.ts
 M packages/storage/src/vault/restart.test.ts
 M packages/storage/src/vault/vault.ts
 M packages/storage/src/web.ts
 M pnpm-lock.yaml
 M README.md
 M threat-model.md
 M tooling/check-dist.mjs
 M tooling/check-expo.mjs
 M tooling/corpus/manifest.json
 M tooling/fake-provider/README.md
 M tooling/fake-provider/server.mjs
 M tooling/storage-fixtures/generate.mjs
?? .github/workflows/publish.yml
?? apps/mobile/app/transfer.tsx
?? apps/mobile/components/AttachmentTray.tsx
?? apps/mobile/components/ProjectsPanel.tsx
?? apps/mobile/lib/attachments.ts
?? apps/mobile/lib/native-save.ts
?? apps/web/e2e/attachments.spec.ts
?? apps/web/e2e/family-journey-harness.ts
?? apps/web/e2e/first-family-journey.spec.ts
?? apps/web/e2e/first-run.spec.ts
?? apps/web/e2e/projects.spec.ts
?? apps/web/e2e/pwa.spec.ts
?? apps/web/e2e/thinking.spec.ts
?? apps/web/e2e/transfer.spec.ts
?? apps/web/e2e/web-search.spec.ts
?? apps/web/public/_headers
?? apps/web/public/icons/icon.svg
?? apps/web/public/icons/maskable.svg
?? apps/web/public/manifest.webmanifest
?? apps/web/pwa/sw-template.js
?? apps/web/src/components/AttachmentTray.tsx
?? apps/web/src/components/ProjectsPanel.tsx
?? apps/web/src/components/PwaUpdatePrompt.tsx
?? apps/web/src/lib/attachments.ts
?? apps/web/src/lib/pwa.ts
?? apps/web/src/lib/route.ts
?? apps/web/src/lib/streams.ts
?? apps/web/src/screens/TemporaryChat.tsx
?? apps/web/src/screens/TransferScreen.tsx
?? docs/owner-handoff.md
?? docs/publication-runbook.md
?? docs/pwa-assets.md
?? docs/pwa-shell.md
?? docs/review-packet-h1-h3.md
?? docs/usefulness-review.md
?? fixtures/contracts/session/invalid/session-metadata-newer.json
?? fixtures/contracts/session/valid/session-metadata.json
?? fixtures/contracts/workspace/invalid/duplicate-project-id.json
?? fixtures/contracts/workspace/invalid/unknown-default-project.json
?? fixtures/contracts/workspace/invalid/unknown-session-project.json
?? fixtures/contracts/workspace/valid/workspace-v1.json
?? fixtures/storage/v4-store.idb.json
?? fixtures/storage/v4-store.sqlite.b64
?? fixtures/storage/v5-store.idb.json
?? fixtures/storage/v5-store.sqlite.b64
?? fixtures/usefulness/PROVENANCE.md
?? fixtures/usefulness/schema.json
?? fixtures/usefulness/usefulness-fixtures.v1.json
?? LICENSE
?? packages/core/src/attachments/attachments.test.ts
?? packages/core/src/attachments/hash.ts
?? packages/core/src/attachments/index.ts
?? packages/core/src/attachments/lifecycle.ts
?? packages/core/src/attachments/manifest.ts
?? packages/core/src/attachments/parts.ts
?? packages/core/src/attachments/picker.ts
?? packages/core/src/attachments/route.test.ts
?? packages/core/src/attachments/route.ts
?? packages/core/src/attachments/tray.ts
?? packages/core/src/attachments/types.ts
?? packages/core/src/attachments/validate.ts
?? packages/core/src/bootstrap/bootstrap.test.ts
?? packages/core/src/bootstrap/index.ts
?? packages/core/src/chat/stream-search.test.ts
?? packages/core/src/chat/stream.test.ts
?? packages/core/src/contracts/wire-evidence.test.ts
?? packages/core/src/pi/assistant-citations.ts
?? packages/core/src/pi/attachment-content.ts
?? packages/core/src/portability/archive-paths.ts
?? packages/core/src/portability/config-projection.ts
?? packages/core/src/portability/import-formats.ts
?? packages/core/src/portability/index.ts
?? packages/core/src/portability/sanitize.ts
?? packages/core/src/portability/types.ts
?? packages/core/src/portability/utf8.ts
?? packages/core/src/portability/workspace-bundle.ts
?? packages/core/src/projects/index.ts
?? packages/core/src/projects/projects.test.ts
?? packages/core/src/providers/capabilities.test.ts
?? packages/core/src/providers/capabilities.ts
?? packages/core/src/providers/credential-save.ts
?? packages/core/src/providers/destination-binding.test.ts
?? packages/core/src/providers/discovery.test.ts
?? packages/core/src/providers/discovery.ts
?? packages/core/src/providers/model-identity.ts
?? packages/core/src/providers/setup.test.ts
?? packages/core/src/providers/setup.ts
?? packages/core/src/providers/thinking.ts
?? packages/core/src/release/publication.test.ts
?? packages/core/src/skills/audit.ts
?? packages/core/src/skills/citations.test.ts
?? packages/core/src/skills/citations.ts
?? packages/core/src/skills/citations-export.ts
?? packages/core/src/skills/index.ts
?? packages/core/src/skills/registry.ts
?? packages/core/src/skills/types.ts
?? packages/core/src/skills/web-search.test.ts
?? packages/core/src/skills/web-search.ts
?? packages/core/src/transport/base64.ts
?? packages/core/src/transport/parts.ts
?? packages/core/src/transport/protocols/openai-responses-search.test.ts
?? packages/core/src/transport/protocols/typed-parts.test.ts
?? packages/core/src/transport/protocols/wire-id.test.ts
?? packages/core/src/usefulness/usefulness.test.ts
?? packages/storage/src/adapters/web-history-key.ts
?? packages/storage/src/archive/archive.test.ts
?? packages/storage/src/archive/container.test.ts
?? packages/storage/src/archive/container.ts
?? packages/storage/src/archive/export-service.ts
?? packages/storage/src/archive/import-service.ts
?? packages/storage/src/archive/native-save.test.ts
?? packages/storage/src/archive/native-save.ts
?? packages/storage/src/archive/store.ts
?? packages/storage/src/attachments.ts
?? packages/storage/src/bootstrap.test.ts
?? packages/storage/src/bootstrap.ts
?? packages/storage/src/store/attachment-records.ts
?? packages/storage/src/store/search-audit-records.ts
?? packages/storage/src/transport/expo-composition.ts
?? packages/storage/src/transport/native-journey.test.ts
?? packages/storage/src/transport/protocol-bodies.test.ts
?? packages/storage/src/transport/web-search.test.ts
?? THIRD_PARTY_NOTICES.md
?? tooling/check-release-artifact.mjs
```

Also note pre-existing tracked files that were already modified before this row are included in the
inventory above (preserved worktree changes from rows 1–7 and earlier); do not discard them.

## 9. Migration, privacy and recovery summary

- **Schemas and versions (independent):** product `schemaVersion: 2` (projects list, default/last
  active project, exactly one per-session project membership; forward v1→v2 upgrade creates a
  renameable "My chats" project per existing workspace, preserves every field/session index entry
  and Pi JSONL payload byte-identically, never merges by display name; v0 is an upgrade test contract
  only). Pi session header `version: 3` is separate and unchanged. Storage database revision is `5`:
  1 baseline `meta/workspaces/sessions/vault`, 2 memory + workspace indexes, 3 encrypted provider
  catalog/secret rows, 4 encrypted attachment manifest/metadata/blob stores, 5 append-only encrypted
  `search_audits`. Fresh DB initializes all steps in one transaction; older DB migrates forward one
  step per exclusive transaction; newer/downgraded/corrupt revisions refuse with
  `UnsupportedSchemaVersion` and never partially read. **Forward-only:** never roll back across an
  incompatible schema; older clients refuse newer data. Rollback of a deployment is allowed only to
  a known-compatible artifact, otherwise forward-fix; moving origins requires explicit export/import.
- **Privacy:** local-first AES-256-GCM encrypted records with identity-bound AAD; no plaintext
  titles/timestamps, endpoints, secrets, filenames/MIME, queries or page content in storage metadata;
  session-only web history key and separate passphrase vault for durable credentials; secure
  governed provider secrets; explicit memory consent and incognito zero durable writes; explicit
  per-turn search consent with returned-source-bound citations and minimal redacted encrypted audit
  (incognito disabled); imported content sanitized as untrusted data and unable to grant
  trust/tools/LAN/endpoints/credentials; exports default to no secrets and scan before leaving
  encryption; redacted support bundle excludes keys/prompts/transcripts/attachment/memory bodies/raw
  errors/private paths; diagnostics/evidence are redacted and no personal contact data is stored.
- **Recovery:** wrong vault key/passphrase fails closed; explicit destructive reset requires
  confirmation and clears only the chosen vault/protected records; legacy passphrase vaults stay
  protected and unmixed with automatic history keys; temporary chat offers an explicitly ephemeral
  path when storage is unavailable/protected vault is locked, with reload-loss warning; existing
  data remains intact on crash/quota/unknown-version/cancelled reset; workspace archive export/import
  provides portable backup/restore; native save-to-chosen-folder refuses overwrite and verifies the
  write; service-worker updates never clear product data and wait for active streams; rollback and
  incident procedures preserve user data and avoid incompatible schema downgrades.

## 10. Explicit non-claims

No owner gate (H1–H6), C1–C10 acceptance, hosted-CI result, live-provider result, device result,
deployment, published origin, release readiness or legal completeness is claimed by this handoff.
Agents did not stage, commit, amend, reset, stash, revert, push, fetch, configure secrets/projects or
run the publication workflow.
