# Publication, rollback and incident runbook (plan step 29)

Status: **authored and statically/offline verified only.** The protected
publication workflow (`.github/workflows/publish.yml`) and this runbook have
**not** been run on hosted GitHub Actions, no Cloudflare Pages project or
secret has been configured by an agent, and no deployment or publication has
occurred. Owner release review (plan step 31) and owner publication (plan step 32) remain **pending**. Agents never deploy, publish, push, enable secrets or
run the workflow.

Authority and related records:

- Product authority: `DIRECTOR.md` (never edited by a contributor or agent).
- Hosting and credential mechanism: `docs/adr/0011-hosting-and-credentials.md`
  (accepted), owner decision E in `docs/acceptance/family-chat.md` Entry 20 and
  the Entry 35 owner-delegated checklist.
- Provider policy and owner route approval: `docs/adr/0008-provider-policy.md`
  and Entry 35; live platform verification remains H5-pending.
- Schema forward-only rule: `docs/adr/0002-schema-versioning.md`.
- PWA shell, headers and service worker: `docs/pwa-shell.md`.
- Owner reproduction/usefulness checklist and pending H4/H5 gates:
  `docs/usefulness-review.md`.
- Acceptance gates H1–H6: `docs/plans/family-chat-production.md` §Acceptance
  checklist and `docs/acceptance/family-chat.md`.

## 1. Approved target, ownership and rights

The only approved publication target is:

| Item                  | Approved value                                                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Hosting               | Cloudflare Pages, **Direct Upload** (static artifact)                                                                                   |
| Zero-cost plan        | Owner-controlled account handle `dieuluucanh` on the **zero-cost** plan; no paid domain or hosting plan                                 |
| Project name          | `pi-mobile`                                                                                                                             |
| Final origin          | `https://pi-mobile.pages.dev` (free `pages.dev` domain, no custom domain)                                                               |
| Deployment base       | `/`                                                                                                                                     |
| Isolated origin       | New origin with no same-origin sibling content or service workers expected; verify on deployment                                        |
| GitHub repository     | `https://github.com/dieuluucanh/pi-mobile`, owned by `dieuluucanh`, **public**, default branch `master`, owner holds publication rights |
| Credential policy     | Convenience-grade user-owned keys; no shared/embedded key, no relay/proxy; keys never in artifact, logs or repository                   |
| Approved paid routes  | OpenAI and Anthropic direct client routes per Entry 35, pending live H5 verification and, for native, H4 device verification            |
| Other vendors         | Not approved or advertised                                                                                                              |
| Personal contact data | None stored in the repository (identify the owner by handle only)                                                                       |

Cloudflare accounts and a separate root GitHub Pages user site or the Desktop
`/pi-desktop/` site are never replaced or reused. The credential-free GitHub
Pages entry page was not selected for this release.

## 2. Owner pre-setup (manual, owner-only)

Complete these GitHub and Cloudflare steps yourself; an agent must not perform
them or record secret values anywhere in the repository.

### 2.1 GitHub repository and branch

1. Review and commit the worktree through the H1–H3 process, then push the
   reviewed repository to the public repository
   `https://github.com/dieuluucanh/pi-mobile` (owner action).
2. Confirm repository ownership, public visibility, publication rights and that
   the default branch is exactly `master`. The workflow and the `production`
   environment branch rule both require `refs/heads/master`. If the owner
   intentionally renames the default branch, update the workflow ref guard,
   environment deployment branch rule and this runbook together before running.
3. Confirm the repository does not contain `.pi/`, `agent/`, `.env*` or
   credential files, and that the frozen install is clean on the pinned
   toolchain.
4. In **Settings → Environments**, create the environment named `production`.
   Add the owner as a **required reviewer** and require approval before
   deployment. A workflow cannot declare reviewers or protection rules; these
   are repository settings only the owner configures.
5. Restrict environment **deployment branches and tags** to the protected branch
   `master` (for example a branch rule matching `master`), so a manual run from
   any other ref cannot reach the environment or deploy.
6. Add environment secrets only for that environment:
   - `CLOUDFLARE_ACCOUNT_ID` — the owner's Cloudflare account identifier.
   - `CLOUDFLARE_API_TOKEN` — a least-privilege Cloudflare API token scoped to
     the account and the `pi-mobile` Pages project (Pages deploy/edit only; no
     account-wide or unrelated zone permissions, no token in repository files,
     issues, logs or screenshots). Rotate or revoke it from the Cloudflare
     dashboard if exposure is suspected.

### 2.2 Cloudflare Pages

1. Sign in to the owner Cloudflare account `dieuluucanh` and confirm the
   **zero-cost** plan and current terms/limits before publication.
2. Create (or verify) a **Direct Upload** Pages project named `pi-mobile`.
   Direct Upload creates the `https://pi-mobile.pages.dev` origin without a
   paid domain and without connecting a build service that could deploy
   untrusted branches.
3. Verify the account has no same-origin sibling content or existing service
   workers on `pi-mobile.pages.dev`. The origin must be dedicated to this app
   because browser storage and service workers are scoped to the origin, not
   the path.
4. Confirm the Cloudflare token has only the scoped Pages permission needed for
   project `pi-mobile`; do not add `pages: write` or `id-token: write` GitHub
   permissions — Direct Upload authenticates with the environment secrets in the
   final deploy step only.

### 2.3 Workflow pin and owner review

`.github/workflows/publish.yml` is manual-only (`workflow_dispatch`), restricted
to `refs/heads/master`, has `permissions: contents: read`, no Pages/OIDC
permission, non-cancelling `concurrency` and a job timeout. It reuses the
reviewed full-SHA action pins from `.github/workflows/ci.yml`, exact Node
`24.22.2`, exact Corepack pnpm `10.34.9`, a frozen install, the full offline
check suite, Chromium e2e, a final read-only build, `check:dist` and
`tooling/check-release-artifact.mjs`. Before the deploy step, a separate
secret-free step installs the reviewed CI-only pin `wrangler@4.128.0` into an
isolated runner temp prefix (`npm install --prefix "$RUNNER_TEMP/pi-wrangler"
--no-save --no-audit --no-fund wrangler@4.128.0`), verifies the binary's
`wrangler --version` output is exactly `4.128.0`, and confirms no repository
manifest or lockfile change. The final deploy step — the only step referencing
environment secrets — invokes
`"$RUNNER_TEMP/pi-wrangler/node_modules/.bin/wrangler" pages deploy apps/web/dist`
directly with `WRANGLER_SEND_METRICS=false` and `CI=true`, with no
npm/npx/tool installation or network package resolution while secrets are
present. The CLI package is not a repository dependency or lockfile entry. The
two secrets are referenced only in the final deploy step and asserted non-empty
without echoing them.

The owner must review the workflow, runbook, release artifact scan and pinned
`wrangler@4.128.0` provenance (plan step 31) before running it. Hosted CI has
not been verified for this repository; the workflow has only been statically
and locally/offline checked.

## 3. Manual publication run and evidence

1. In GitHub **Actions**, select the `publish` workflow and choose **Run
   workflow** on the `master` branch. Do not run it from a pull request, fork,
   tag or other branch. There are no user-controlled workflow inputs.
2. Approve the `production` environment deployment as the required reviewer when
   prompted. If the environment is not configured with the reviewer and branch
   restriction, stop and finish section 2 first.
3. Wait for every step to exit on its own: toolchain verification, frozen
   install, offline checks, Playwright Chromium and Web e2e, final build,
   `check:dist`, release artifact scan, the secret-free pinned CLI install into
   `$RUNNER_TEMP/pi-wrangler` with exact `4.128.0` version check, then the sole
   secret-bearing deploy step. Do not bypass a failing or canceled step.
4. Record only redacted evidence (no secrets, keys, private paths, user content
   or personal contact data):
   - workflow run URL and approver handle;
   - commit SHA from `GITHUB_SHA` and branch `refs/heads/master`;
   - `tooling/check-release-artifact.mjs` release digest, per-file manifest
     summary (file count, total bytes, hashes) and `check:dist` result;
   - Cloudflare Pages deployment id, project `pi-mobile` and origin
     `https://pi-mobile.pages.dev`;
   - timestamp, result and any incident/rollback disposition.
5. Do not paste API tokens, account ids in secret form, provider keys or full
   private diagnostics into the evidence. Keep evidence in the acceptance packet
   or owner records with redaction.

### 3.1 Isolated-origin and service-worker verification checklist

After the owner deploys, verify from a clean browser profile on the real origin:

- [ ] `https://pi-mobile.pages.dev/` opens the app with no paid domain/certificate
      error and base `/` assets/manifest/icons resolve.
- [ ] Only this app is served on the origin; no same-origin sibling path or
      pre-existing service worker exists. Confirm in the browser Application
      panel and by opening the root and known sibling paths.
- [ ] Delivered response headers include the `_headers` policy: CSP (no
      `unsafe-inline`/`unsafe-eval`, no plain HTTP `connect-src`), `no-referrer`,
      `nosniff`, `X-Frame-Options: DENY`, COOP/CORP, `Permissions-Policy`, HSTS,
      and `Cache-Control: no-cache` for `/sw.js` and `/` / manifest. Meta CSP
      cannot supply `frame-ancestors`, `X-Frame-Options` or HSTS.
- [ ] Service worker scope is `/`; precache contains only the versioned static
      allowlist (`pi-mobile-static-<hash>`). API/provider requests,
      authorization, uploads, exports and transcripts are never intercepted or
      cached; there is no background sync, push, notification or telemetry.
- [ ] Reload, offline shell boot, stale-tab/update prompt after streams settle
      and installability work; updating does not clear product data.
- [ ] No provider keys or test markers appear in bundles, source maps (none
      emitted), URL, cookies, console logs or caches.
- [ ] Leave device/route verification claims pending until the relevant owner
      gates below are actually recorded.

## 4. Rollback and forward-fix procedure

A bad deployment is handled by the owner; never by an agent.

1. **Stop the bad run first.** Cancel any queued or in-progress `publish`
   workflow run in GitHub Actions. Disable the workflow or tighten environment
   deployment restrictions if another run must be prevented. Do not delete or
   rewrite evidence or history.
2. **Assess data/schema compatibility before rolling back.** Older clients
   refuse newer schema versions (ADR 0002); rolling back the site does not roll
   back data already stored in a family member's browser or device. Never roll
   back across an incompatible schema version, and never clear user data to
   force a rollback.
3. **Roll back only to a known-compatible deployment.** In the Cloudflare Pages
   dashboard (or the owner-run Cloudflare API), open project `pi-mobile` →
   Deployments, select the previous known-good deployment that matches the
   current compatible schema and choose **Rollback to this deployment**. Verify
   the origin and deployment id. If no compatible previous deployment exists,
   use a forward fix instead.
4. **Forward fix or redeploy known-compatible artifact.** Revert the offending
   source in a reviewed worktree, run the full offline checks and artifact scan,
   and publish through the same protected manual workflow. If an emergency
   redeploy of a known-good artifact is needed, use the owner's reviewed
   artifact/deployment path and record its digest; never use an unreviewed
   local bundle.
5. **Moving origins is a data move, not a rollback.** Browser storage is
   origin-scoped. Changing origin or base requires explicit user
   export/import; never strand or silently copy local records.
6. **Verify after rollback/forward fix.** Re-run the section 3.1 checks, verify
   the expected release digest/deployment/origin, confirm data opens without
   loss and no incompatible-schema refusal occurs, and record the timeline and
   redacted result.

## 5. Incident response

Use this checklist for a bad build, accidental exposure or unexpected origin
behavior.

1. **Disable the bad build.** Cancel the workflow run, disable the workflow or
   remove/rotate the environment secret if further runs are unsafe, and roll
   back or forward-fix per section 4. Do not redeploy the bad artifact.
2. **Revoke exposed keys immediately.**
   - Cloudflare: revoke/roll the API token and, if needed, any Pages deployment
     token in the Cloudflare dashboard; never print or paste the token.
   - Providers: revoke the affected OpenAI/Anthropic API keys in the provider's
     console and have affected family members replace them in Settings; keys
     are user-owned, so the owner does not store or copy them.
   - GitHub: rotate/remove the `production` environment secret and review
     repository/action access. Never seek or store the plaintext value in the
     repository, logs, issues or chat evidence.
3. **Notify the family through the owner's private channel.** Explain what
   happened, what to stop using, which key to revoke and when the origin is
   safe again. Do not store family contact addresses, phone numbers or private
   messages in the repository or the acceptance packet.
4. **Record the timeline and safe facts.** Record detection time, affected
   deployment id/origin, commit SHA, release artifact digest and version,
   actions taken, revocation status (without values) and the owner's decision.
   Keep any evidence redacted and append it to the acceptance log only when the
   owner approves.
5. **Do not improvise a bypass.** If the root cause needs a product, schema,
   security or hosting decision not recorded in `DIRECTOR.md`, the ADRs or an
   owner disposition, stop and escalate to the owner instead of weakening a
   guard, policy or test.

## 6. Post-incident verification and owner-only boundary

After the incident is contained:

- Confirm the origin serves only the intended compatible deployment, all
  response headers/service-worker checks pass, and the release digest matches
  evidence.
- Confirm exposed credentials were revoked/rotated and no secret value exists
  in repository files, artifacts, logs or commits.
- Confirm product data still opens and exports/imports cleanly; document any
  unavoidable data move.
- Update the acceptance packet with redacted findings and the owner's
  disposition. Re-run the full offline check suite and release artifact scan on
  any fix before republishing.

Boundary and remaining gates:

- The agent authored and offline-verified the workflow, runbook and release
  artifact scan only. It does not deploy, publish, push, run the workflow,
  create/enable secrets or configure GitHub/Cloudflare.
- **Pending owner gates:** H1–H3 hygiene/fixture/security review and plan step
  31 release authorization; H2 fresh security review; H4 physical Android/iOS/Web
  PWA device verification; H5 separately authorized live-provider verification
  (route labels remain honest that support is not verified); H6 family-device
  home-server verification; plan step 32 owner publication and live smoke
  evidence; and C1–C10 acceptance.
- See `docs/usefulness-review.md` for the owner reproduction/usefulness
  checklist, `docs/pwa-shell.md` for PWA headers/worker verification, and
  `docs/acceptance/family-chat.md` for the redacted evidence log.
