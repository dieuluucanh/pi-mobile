# Third-party notices (draft — owner/legal H3 review pending)

Status: **redacted draft prepared for plan step 30 / owner gate H3. Not legally reviewed and not a
complete legal inventory.** No license text is fabricated or reproduced here; every SPDX identifier
below was observed in the installed package's own `package.json` metadata (`node_modules/<name>/package.json`)
on the pinned frozen install. Exact copyright/license texts and attribution obligations remain in
each package's distribution and must be reviewed and finalized by the owner (and legal reviewer if
desired) before any distribution. **Do not publish or distribute before the owner records H3
disposition (plan step 31).**

## Repository license and upstream material

- **Pi-Mobile:** MIT License, `Copyright (c) 2026 dieuluucanh` — see [`LICENSE`](LICENSE). Root and
  workspace package manifests declare `"license": "MIT"` (owner-delegated decision, family-chat
  Entry 35).
- **Retained upstream Pi reference material:** sanitized documentation/example text and JSON from
  `@earendil-works/pi-coding-agent` `1.8.0` (tag `v1.8.0`, commit
  `867444aa64f64a5dd69efe74a620530fa5fd37ea`), MIT, `Copyright (c) 2026 Earendil Inc.`. Provenance,
  exact hashes and the reproduced MIT notice are in
  [`fixtures/pi/PROVENANCE.md`](fixtures/pi/PROVENANCE.md). No upstream Pi source code is copied
  into the fixtures.
- **Original PWA assets:** `apps/web/public/manifest.webmanifest`, `apps/web/public/icons/icon.svg`,
  `apps/web/public/icons/maskable.svg`, `apps/web/public/_headers` and
  `apps/web/pwa/sw-template.js` are original project content (no third-party icon/font/worker code);
  provenance and rights are recorded in [`docs/pwa-assets.md`](docs/pwa-assets.md). No remote
  scripts, fonts, images or CDN assets are used.
- **Workspace packages:** `@pi-mobile/core`, `@pi-mobile/storage`, `@pi-mobile/web` and
  `@pi-mobile/mobile` are private, original repository code under the repository MIT license.

## Declared runtime packages (shipped in the Web bundle and/or native app)

Versions are exact pins from the workspace manifests and match the installed metadata. License
identifiers are the SPDX strings observed in package metadata; `MIT` and `Apache-2.0` both require
retaining the applicable copyright and permission notices from the distributed packages.

### Web app (`apps/web`, shipped bundle) and shared packages

| Package             | Pinned version | Declared in                     | Observed license |
| ------------------- | -------------- | ------------------------------- | ---------------- |
| `react`             | `19.1.0`       | `apps/web`                      | `MIT`            |
| `react-dom`         | `19.1.0`       | `apps/web`                      | `MIT`            |
| `zod`               | `4.6.7`        | `packages/core`                 | `MIT`            |
| `@noble/ciphers`    | `2.5.0`        | `packages/storage` (native/web) | `MIT`            |
| `expo-crypto`       | `15.0.9`       | `packages/storage`              | `MIT`            |
| `expo-secure-store` | `15.0.8`       | `packages/storage`              | `MIT`            |
| `expo-sqlite`       | `16.0.10`      | `packages/storage`              | `MIT`            |
| `fflate`            | `0.8.4`        | `packages/storage`              | `MIT`            |

### Mobile app (`apps/mobile`, native Android/iOS)

| Package                          | Pinned version | Observed license |
| -------------------------------- | -------------- | ---------------- |
| `@expo/metro-runtime`            | `6.1.2`        | `MIT`            |
| `expo`                           | `54.0.38`      | `MIT`            |
| `expo-constants`                 | `18.0.14`      | `MIT`            |
| `expo-crypto`                    | `15.0.9`       | `MIT`            |
| `expo-document-picker`           | `14.0.8`       | `MIT`            |
| `expo-file-system`               | `19.0.24`      | `MIT`            |
| `expo-secure-store`              | `15.0.8`       | `MIT`            |
| `expo-sqlite`                    | `16.0.10`      | `MIT`            |
| `expo-linking`                   | `8.0.12`       | `MIT`            |
| `expo-router`                    | `6.0.24`       | `MIT`            |
| `expo-status-bar`                | `3.0.9`        | `MIT`            |
| `react`                          | `19.1.0`       | `MIT`            |
| `react-dom`                      | `19.1.0`       | `MIT`            |
| `react-native`                   | `0.81.5`       | `MIT`            |
| `react-native-gesture-handler`   | `2.28.0`       | `MIT`            |
| `react-native-reanimated`        | `4.1.7`        | `MIT`            |
| `react-native-safe-area-context` | `5.6.2`        | `MIT`            |
| `react-native-screens`           | `4.16.0`       | `MIT`            |
| `react-native-web`               | `0.21.4`       | `MIT`            |
| `react-native-worklets`          | `0.5.1`        | `MIT`            |

The mobile and storage manifests also declare the workspace packages above and `expo-crypto`/
`expo-sqlite`/`expo-secure-store` versions duplicated across package boundaries. Transitive
dependencies pulled in by these packages (for example the Expo/React Native/Metro module graph,
Hermes runtime artifacts and web bundler output) are present in the lockfile/install tree but are
not individually enumerated in this concise draft; a complete transitive notice bundle for the
distributed artifact remains part of H3/legal review.

## Reviewed build, test and tooling packages (not shipped in the app bundle)

These exact pins are used locally/CI for development, verification and release tooling and are not
part of the Web/native product bundle; they are listed because their licenses are observed in the
same frozen install and reviewed by `docs/dependency-review.md`.

| Package                | Pinned version | Observed license |
| ---------------------- | -------------- | ---------------- |
| `typescript`           | `6.0.3`        | `Apache-2.0`     |
| `vite`                 | `7.3.8`        | `MIT`            |
| `@vitejs/plugin-react` | `5.2.0`        | `MIT`            |
| `vitest`               | `5.1.2`        | `MIT`            |
| `eslint`               | `10.16.0`      | `MIT`            |
| `@eslint/js`           | `10.0.1`       | `MIT`            |
| `typescript-eslint`    | `8.75.0`       | `MIT`            |
| `prettier`             | `3.10.2`       | `MIT`            |
| `@types/node`          | `24.19.5`      | `MIT`            |
| `@types/react`         | `19.1.17`      | `MIT`            |
| `@types/react-dom`     | `19.1.11`      | `MIT`            |
| `fake-indexeddb`       | `6.2.9`        | `Apache-2.0`     |
| `@playwright/test`     | `1.66.0`       | `Apache-2.0`     |
| `@babel/core`          | `7.29.17`      | `MIT`            |
| `babel-preset-expo`    | `54.0.12`      | `MIT`            |

## Release-only CLI (CI runner, not a repository dependency)

- `wrangler@4.128.0` is installed only in a secret-free isolated GitHub Actions runner temp prefix
  by `.github/workflows/publish.yml` for Cloudflare Pages Direct Upload; it is **not** a repository
  dependency or lockfile entry, and the workflow has not been run. Its own license/notice terms
  should be reviewed with the owner's Cloudflare/hosted tooling under H3.

## Attribution and open H3 checklist

- Preserve the MIT notice (`Copyright (c) 2026 dieuluucanh`) with the repository and the upstream Pi
  MIT notice (`Copyright (c) 2026 Earendil Inc.`) with retained fixture material.
- MIT/Apache-2.0 dependencies require retaining their copyright and permission notices when
  redistributed; exact notices for transitive packages and any native/Expo artifacts must be bundled
  or documented after legal review.
- Confirm original PWA SVG/manifest asset rights and the **Pi-Mobile** display name (no third-party
  wordmark/logo used; see `docs/pwa-assets.md`).
- Confirm remote hosting terms, Cloudflare zero-cost plan, GitHub public repository publication
  rights and hosted-CI/wrangler terms before publication (`docs/publication-runbook.md`).
- **Owner/legal H3 review is pending.** This file makes no claim of legal completeness, does not
  create rights beyond the repository `LICENSE` and upstream/license terms, and must be reconciled
  with any full third-party notice bundle before distribution.
