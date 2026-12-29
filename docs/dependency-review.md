# Dependency review packet (plan step 3 / checklist 0.2)

Status: **owner disposition recorded 2026-12-28 and single reviewed install executed 2026-12-28**
(see `docs/acceptance/family-chat.md` Entry 20 and Entry 31): `fflate` and
`expo-document-picker` approved with exact pins resolved at the single reviewed install,
`expo-file-system` `19.0.24` approved as a direct declaration, and the `expo-image-picker` /
`expo-local-authentication` deferrals confirmed; no new Markdown/PWA dependency. The reviewed
install has now run as one command; resolved pins are `fflate` **0.8.4** (MIT, no runtime
dependencies) and `expo-document-picker` **14.0.8** (MIT, SDK 54 module, zero runtime
dependencies), and `expo-file-system` **19.0.24** is declared directly with no new locked version.
The original packet (before Entry 31) changed no manifest, no lockfile, no `pnpm-workspace.yaml`, no
`.npmrc`, and ran no `pnpm add`/`install`/`fetch`/`view`; the install recorded in Entry 31 changed
only the two manifests, the lockfile and this packet, and made registry metadata/install contact
only for these approved packages. `onlyBuiltDependencies` remains `[]`, no `.npmrc` exists or was
created, and every resolved version/integrity/license/script fact is recorded below.

Governance: `AGENTS.md` §"Network, dependencies and lifecycle scripts" and
ADR 0001 (exact pins, `saveExact`, `engineStrict`, `onlyBuiltDependencies: []`,
no project `.npmrc`, lockfile change = reviewed change). Plan execution rule:
"No new dependency or lifecycle grant without prior review of exact version,
license, alternatives, native/browser impact and scripts. Keep the lockfile
frozen until approved."

## Evidence base (all offline, repository-local)

- `package.json` (root): dev-only deps — `@eslint/js` 10.0.1, `@types/node`
  24.19.5, `eslint` 10.16.0, `prettier` 3.10.2, `typescript` 6.0.3,
  `typescript-eslint` 8.75.0, `vite` 7.3.8, `vitest` 5.1.2.
- `pnpm-workspace.yaml`: `nodeLinker: hoisted`, `engineStrict: true`,
  `saveExact: true`, `onlyBuiltDependencies: []`.
- `packages/core/package.json`: one runtime dep, `zod` 4.6.7.
- `packages/storage/package.json`: `@noble/ciphers` 2.5.0, `expo-crypto`
  15.0.9, `expo-secure-store` 15.0.8, `expo-sqlite` 16.0.10 (+ workspace core);
  dev `fake-indexeddb` 6.2.9.
- `apps/web/package.json`: `react`/`react-dom` 19.1.0 (+ workspace packages);
  dev `@playwright/test` 1.66.0, `@vitejs/plugin-react` 5.2.0, `vite` 7.3.8.
  No markdown, sanitizer, zip, PWA or icon package.
- `apps/mobile/package.json`: `expo` 54.0.38 and SDK 54 modules
  (`expo-constants` 18.0.14, `expo-crypto` 15.0.9, `expo-secure-store` 15.0.8,
  `expo-sqlite` 16.0.10, `expo-linking` 8.0.12, `expo-router` 6.0.24,
  `expo-status-bar` 3.0.9) with React 19.1.0 / React Native 0.81.5. No picker,
  auth, zip, markdown, webview or PWA package.
- `pnpm-lock.yaml` searched for every candidate name. Results: **no** entry for
  `expo-document-picker`, `expo-image-picker`, `expo-local-authentication`, any
  markdown/sanitizer library (`marked`, `markdown-it`, `dompurify`,
  `sanitize-html`, `react-markdown`), any zip/archive library (`fflate`,
  `jszip`, `archiver`, `adm-zip`, `zip-lib`, `yazl`, `yauzl`, `unzipper`,
  `node-stream-zip`, `compressing`), or any PWA tooling (`vite-plugin-pwa`,
  `workbox`, `@vite-pwa/*`). `expo-file-system@19.0.24` exists **only as a
  transitive dependency of `expo@54.0.38`** (lock entry recorded with its
  peer-resolved key); it is not a declared dependency of any workspace package.
  `react-native-webview` appears only as an optional peer of
  `react-native-safe-area-context`, not as an installed runtime dependency of
  this app.

Transitive-use rule applied throughout: consuming `expo-file-system` (or any
other lockfile-present transitive) directly from app code would itself be an
**unreviewed dependency change** under the hoisted-linker policy (ADR 0001
residual-risk note: phantom dependencies are guarded by lint/`check:purity`,
not the linker). Where a transitive is the right answer, it is proposed below
as a **declared** dependency with its version basis in the lockfile.

## Summary table

| #   | Capability (plan step)                          | Candidate                                                        | Verdict                      | Owner action needed                                                                                                  |
| --- | ----------------------------------------------- | ---------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 1   | Safe Markdown transcripts (step 13)             | In-repo restricted renderer, zero new deps                       | ELIMINATED-NO-DEP            | None — approve the no-dependency design implicitly by leaving it unvetoed                                            |
| 2   | Safe Markdown transcripts (step 13)             | `marked` / `dompurify` / `react-markdown`                        | REJECTED-USE-EXISTING        | None — plan steps 7/13 forbid a new UI dependency; React text rendering is the existing safe substrate               |
| 3   | `workspace.zip` read/write (step 21)            | `fflate` (deflate + CRC, pure JS)                                | APPROVED-INSTALLED           | installed at exactly **0.8.4** (MIT, zero deps, no install scripts); Entry 31 records evidence                       |
| 4   | `workspace.zip` read/write (step 21)            | In-repo store-only ZIP container                                 | ELIMINATED-NO-DEP (fallback) | Needed only if #3 is rejected; accept reduced interop/robustness instead                                             |
| 5   | Native document picking (steps 19–20)           | `expo-document-picker`                                           | APPROVED-INSTALLED           | installed at exactly **14.0.8** (MIT, SDK 54 `~14.0.8`, no install scripts); Entry 31 records native/guard evidence  |
| 6   | Native media picking (steps 19–20)              | `expo-image-picker`                                              | DEFERRED                     | None now — C6 keeps `clip.mp4`/`voice.m4a` blocked; revisit only if D-files (ADR 0009) approves media in-app picking |
| 7   | Native file save/read for exports (steps 19/21) | Declare `expo-file-system` as a direct dependency at **19.0.24** | APPROVED-DECLARED            | declared directly at **19.0.24**; declaration-only lockfile delta, no new locked version or transitive change        |
| 8   | PWA icons/manifest/SW (step 26)                 | `vite-plugin-pwa` / `workbox`                                    | REJECTED-USE-EXISTING        | None — plain static files + hand-written service worker + existing `vite` 7.3.8 suffice                              |
| 9   | PWA icons/manifest/SW (step 26)                 | Plain files, no tooling                                          | ELIMINATED-NO-DEP            | Asset rights/licensing per file remains a step-26 content review, not a dependency review                            |
| 10  | Lock/biometric (step 22)                        | `expo-local-authentication`                                      | DEFERRED                     | None now — commission the lock key-model ADR first (ADR 0006 Decision 7 records that none is proposed)               |

## Detailed sections

### 1–2 · Safe Markdown for transcripts (plan step 13)

**Need.** Step 13 requires "a reviewed safe Markdown approach: no raw HTML,
active uploads, external embeds, remote images, link previews or automatic URL
fetches; long code scrolls in-block and copy controls work." Step 7 forbids
adding a UI dependency, and step 13 builds directly on step 7's foundation.

**Today.** There is no Markdown library anywhere in the workspace or lockfile.
Web renders transcript text as plain React children
(`apps/web/src/screens/ChatScreen.tsx` renders `{entry.text}`), and mobile
renders `BodyText` children. React escapes text automatically, so the current
rendering is already XSS-inert — the work is formatting, not sanitization.

**Recommended: implement in-repo, zero dependencies (verdict
ELIMINATED-NO-DEP).** A small restricted-subset parser (headings, emphasis,
lists, blockquotes, fenced/inline code, links with a fixed safe-scheme filter,
hard line breaks) emitting an AST in `packages/core` (pure TS, testable with
the existing vitest suite), rendered to React elements on web and to
`Text`/`RichText` trees on native. Raw HTML is **never parsed**, so no
sanitizer is needed and `dangerouslySetInnerHTML` stays banned (the existing
`check:dist`/lint boundaries keep it that way). Images/embeds are rendered as
inert link labels or refused; no network fetch is ever implied by rendering.

**What a library would buy and what it costs.** `marked` (~140 KB unminified
family, MIT) plus `dompurify` (~45 KB gz, Apache-2.0/MPL dual) would give
near-full CommonMark and HTML sanitization, but: it is a two-package DOM-based
chain that cannot run under Hermes/react-native, it forces `dangerouslyInnerHTML`

- sanitize as the rendering contract (a security pattern this repo would rather
  not own), and it is functionally a UI dependency the plan forbids for this
  step. `react-markdown` (MIT) is React-only, pulls a dozen `micromark`/`mdast`
  transitive packages, and still cannot render inside React Native primitives.
  Alternatives considered and set aside: bundling a hand-written vendored copy of
  a library (license-obscuring, unpatchable — rejected on supply-chain grounds).

**Verdict.** No dependency. Steps 13 proceed on the in-repo design regardless
of the owner's answer on anything else in this packet.

### 3–4 · `workspace.zip` import/export (plan step 21) and `support-bundle.zip` (step 22)

**Need.** Export a bounded, previewed `workspace.zip`
(`workspace.json`, `sessions/*.jsonl`, `memory/`, `prompts/`,
`config/model-profile.json`) and import archives, refusing traversal, duplicate
paths, unsupported versions and damaged/excessive archives. `support-bundle.zip`
(step 22) reuses the same container.

**Already available offline.** `@noble/ciphers` 2.5.0 (native AES-GCM, ADR 0004)
and WebCrypto AES-GCM (web, ADR 0004) cover encryption of archive **payloads**
— they do not provide a ZIP container. No zip/archive library exists in the
lockfile (verified above). `CompressionStream`/`DecompressionStream` are
standard on browsers and Node ≥ 18 (so web builds and Node-side tooling/tests
have real `deflate-raw`), but **no repository-local evidence establishes
whether Hermes (React Native 0.81.5) exposes them**; the design must not assume
them natively.

**Option A (recommended, PROPOSED): `fflate`.** Purpose: real DEFLATE
compression, CRC-32 integrity, and a maintained, spec-shaped reader for
archives we did not write. Why it fits the constraints: pure JS with **zero
runtime dependencies**, MIT license, no install scripts (verified requirement,
not assumption — see install conditions), no native code, no platform APIs, so
it runs identically on Hermes, browsers and Node. What the dependency buys over
Option B: (1) genuine compression — a multi-project workspace with hundreds of
JSONL sessions is highly compressible text, and store-only archives inflate
mobile storage and every share/export size roughly by the compression ratio;
(2) CRC-32 verification of every entry, so a damaged archive is detected at
read rather than silently importing corrupt JSON; (3) a mature ZIP reader for
**import**, which is the real risk surface: Pi-ecosystem and third-party
archives may be deflated, span data descriptors, use zip64 or be actively
hostile (zip-slip, zip-bomb, duplicate names). A narrow in-repo reader must be
written defensively anyway; standing on a maintained parser shrinks the
attack surface we own. Costs: one more runtime package in
`packages/storage` (bundled into both shells; `fflate`'s core unzip/deflate
build is on the order of tens of KB minified), its transitive tree (declared
zero) and maintenance watch. Alternatives rejected: `jszip` (MIT, larger,
maintained variably, Node-stream shims), `archiver`/`unzipper`/`yauzl`
(Node-only stream stacks — wrong fit for browser/Hermes), `adm-zip` (no
streaming, weaker bomb posture).

**Exact pin: RESOLVED AND INSTALLED — `fflate` 0.8.4** (MIT; registry
`dist.integrity` `sha512-31zLjOeUJqsPvFbeH42HtJbWsD1yuoqmx8qkBr34rC7FbWbN8R8wdFydoXLcT2zM+LjOdXZxUQ6e7lcub5vuoQ==`).
The package declares **zero runtime dependencies, zero peer dependencies and no
preinstall/install/postinstall lifecycle script** (only metadata `prepack`/build/test scripts that do
not run on a registry tarball install). Declared in `packages/storage/package.json` at exact
`0.8.4` (`saveExact: true`); the lockfile adds only the importer entry, the
`packages` entry and the `snapshots` entry `fflate@0.8.4: {}`. Entry 31 records the single reviewed
install and lockfile delta.

**Option B (fallback, ELIMINATED-NO-DEP if chosen): in-repo store-only ZIP.**
ZIP "stored" entries need only a byte-layout writer plus CRC-32 (a ~40-line
table implementation) — fully implementable under the guards, with
`CompressionStream('deflate-raw')` layered on **only on web/Node** where it
provably exists. What this costs versus Option A: exported archives are
uncompressed on native (and on web unless the stream path is wired); the
import path can honestly accept **only archives this app produced** (store
method, our own entry layout) — importing a third-party deflated Pi archive
then either needs the web decompression stream or a native inflate, which is
exactly the code Option A avoids writing; and every robustness claim against
hostile archives rests on our own parser and its tests. This remains a
legitimate owner choice, clearly labeled as reduced-capability, if they prefer
zero new packages.

**Verdict.** Owner decision between #3 (approve `fflate` with an
install-time-resolved pin) and #4 (in-repo store-only, accept the limits).
Either way step 21's design work (bounded preview-first import, secret scanning
of artifacts, refusal cases) proceeds on no-dependency groundwork now.

### 5–6 · Native document/media picking (plan steps 19–20, gate D-files)

**Need.** Step 19 requires "a reviewed native picker (subject to dependency
approval)" alongside the web chooser (which needs nothing: `<input
type="file">`/paste/drop are platform built-ins). D-files (ADR 0009, Proposed)
approves **PDF + JPEG first**; C6 keeps `clip.mp4` and `voice.m4a` blocked or
clearly redirected today, and step 20 enforces that refusal at the transport.

**No picker module exists in the lockfile** (`expo-document-picker`,
`expo-image-picker` absent — verified).

**`expo-document-picker` — PROPOSED.** Purpose: on Android (Storage Access
Framework) and iOS (document browser) let the user choose PDF/JPEG **files** for
the attachment lifecycle. Why it fits: part of the Expo SDK 54 first-party
module family already in use; the user action is explicit, so no standing
permission is granted — SAF hands a one-time URI (on-demand by construction);
it requires no Info.plist usage description on iOS and no Android media
permission for the document flow. It hands back bytes/metadata we then run
through the ADR 0009 validation pipeline (signature/MIME/extension/size), so
nothing pre-trusted enters the vault. Alternatives: `expo-image-picker` (see
below; its photo-library path **does** require the scoped media permission and
an iOS usage description, a worse least-privilege story for PDF+JPEG-first);
Expo File System "directory download" (no pickers); a native module in-repo
(rejected: unreviewed native code, far higher audit cost than a first-party
Expo module). Exact pin: **RESOLVED AND INSTALLED — `expo-document-picker` 14.0.8** (MIT;
registry `dist.integrity`
`sha512-3tyQKpPqWWFlI8p9RiMX1+T1Zge5mEKeBuXWp1h8PEItFMUDSiOJbQ112sfdC6Hxt8wSxreV9bCRl/NgBdt+fA==`),
matching the installed `expo@54.0.38` `bundledNativeModules.json` SDK 54 range `~14.0.8`. It
declares **zero runtime dependencies**, one peer (`expo: "*"` already satisfied by
`expo@54.0.38`), and no preinstall/install/postinstall lifecycle script; its package metadata
`prepare` script is the same `expo-module prepare` pattern as the already-installed SDK modules and
is not executed for registry tarballs by pnpm (`onlyBuiltDependencies` stays `[]`). Declared in
`apps/mobile/package.json` at exact `14.0.8`; the lockfile adds only the importer/packages/snapshot
entry keyed `14.0.8(expo@54.0.38)` with no new transitive package. Native impact: it adds the
first-party Expo document-picker Android/iOS module to the Expo config and Android export; it grants
no standing storage/media permission (SAF/document-browser one-shot selection) and adds no
package-specific config. `check:expo` and the full serial offline verification block were re-run in
Entry 31.

**`expo-image-picker` — DEFERRED.** Purpose would be camera/photo-library
media. Today's approved file set (PDF+JPEG) is covered by the document picker;
video/audio remain blocked or redirected per C6, so a media permission prompt
would ask for access the app cannot honestly use. Re-propose only if the owner
records a D-files amendment that admits in-app media capture, or when a media
capability gate (model-declared video/audio) actually lands.

**Web:** no dependency (input/paste/drop are built-ins). **Native file I/O for
attachment bytes and exports:** see #7 — that is where a declaration is needed.

### 7 · Declare `expo-file-system` as a direct dependency (steps 19/21 native paths)

**Need.** Writing imported/attachment bytes and reading exported archives on
native runs through Expo's file-system module. It is already physically
installed — as a **transitive dependency of `expo@54.0.38` only**. Importing it
from app code without declaring it would be a phantom-dependency change hidden
inside a future diff.

**Disposition: DECLARED DIRECTLY at exactly `19.0.24` (approved and installed).**
Exact pin: **RESOLVED AND INSTALLED** — basis: `pnpm-lock.yaml` already pins
`expo-file-system@19.0.24` as the SDK 54 resolution (full peer-resolved entry and integrity
`sha512-hZs0Ng+coNjx7YJ8MPwfJpoU1SRul6OZ9LZycFzozUeoR+denbyr944YrMP9NVn+Zf1tdC7p0K0zgah3ZySOYg==`),
and declaring that exact version in `apps/mobile/package.json` added only the importer entry with
**no new locked version, no new package entry and no new transitive package** (declaration-only
delta). License/impact: MIT, same first-party Expo module already shipped in today's bundles — zero
new bundle weight, zero new native code, zero new permissions (app-scoped document/cache files
only; no storage permission on modern Android). Lifecycle scripts: none executed for registry
installs; its metadata `prepare` is the standard `expo-module prepare` pattern and
`onlyBuiltDependencies` stays empty. Supply chain: nothing new enters the tree.

**Verdict.** Approve as a declaration hygiene change (lowest-risk item in this
packet); if rejected, steps 19/21 must find an owner-approved alternative
native byte path.

### 8–9 · PWA icons, manifest and service worker (plan step 26)

**Need.** Explicit deploy base, hash-router static entries, a local
`manifest.webmanifest` with start URL/scope/icons, and a **versioned
allowlist-only** service worker that never intercepts API/auth/upload/export
traffic, has no background sync or telemetry, and updates only after streams
settle.

**Finding: no tooling is needed (ELIMINATED-NO-DEP).** `vite.config.ts` plus
plain files cover all of it: static icons and the manifest in a public
directory (created when step 26 lands — none exists yet), a hand-written
`sw.js` with an explicit asset allowlist, and registration from `main.tsx`.
`vite-plugin-pwa`/Workbox (MIT) would buy build-time manifest injection and
precache-manifest generation at the cost of a dev-dependency chain
(`workbox-*`, a dozen transitive packages), a generated service worker this
repo's reviewers did not write, and caching behaviors that must then be audited
against the plan's strict "allowlist only, never intercept API" rules — the
plan's semantics are _simpler_ than what Workbox does by default, so the plugin
would be subtracted from, not used. Hand-writing the worker keeps every cached
URL and fetch decision in a single reviewable file, which is exactly what step
26's "review service-worker placement within repository policy" asks for.
`apps/web/vite.config.ts` currently uses relative assets and carries no PWA
plugin — confirmed by reading it and its lockfile entries.

**Verdict.** No dependency. The remaining review for step 26 is **asset
rights**: source, license and notices for any reused icon or font (a content
review with no package involved).

### 10 · Lock / biometric or PIN (plan step 22)

**Need.** Step 22 ships optional manual lock/auto-lock unconditionally and
platform biometric/PIN "only under a recorded key-model/permission decision."
ADR 0006 Decision 7 records explicitly that **no lock key model is proposed
yet** and step 22 delivers manual lock plus the existing vault `lock()` until
its own ADR exists.

**Finding (DEFERRED).** `expo-local-authentication` (the first-party
BIOMETRIC/PIN-gating module) is absent from the lockfile. An authentication
library without an approved key model would be premature and misleading:
biometric success grants nothing until a platform-key model decides what it
unlocks (SecureStore-backed key vs vault passphrase — the unresolved question
ADR 0006 defers). No dependency is proposed now; the gate is the key-model ADR,
not a package. When that ADR is recorded, `expo-local-authentication` returns
as its own reviewable proposal (pin UNRESOLVED-OFFLINE at that time; SDK 54
version is not in the lockfile; it would add Android `USE_BIOMETRIC` and iOS
`NSFaceIDUsageDescription` — both on-demand, prompt-only, no standing data
access).

## Install-time conditions (apply to every approved line above)

1. **One single reviewed install step**, run by the owner (or an approved
   change), containing only the approved candidates; each candidate's exact pin
   is resolved and recorded there — `saveExact: true` guarantees no ranges — and
   UNRESOLVED-OFFLINE pins from this packet are resolved then, never earlier.
2. The **lockfile delta is reviewed as its own change**: exact versions,
   integrity hashes and the complete resulting transitive tree, compared against
   this packet's scope. A delta that adds anything not in this table is refused.
3. **`onlyBuiltDependencies` stays `[]`.** No approved candidate is known to
   need a lifecycle script; if the install output shows any package demanding
   one, that package is dropped or escalated, never silently allowed.
4. **No project `.npmrc`** is created or used; registry/auth policy stays as in
   ADR 0001 (developer environment only).
5. After install, the approving change re-runs the affected guards — at minimum
   `check:expo`, `check:dist`, `check:purity`, `lint`, `typecheck`, `test` —
   offline, and the Expo Android export rehearsal for any native-module change.

### Install execution record (row 11, 2026-12-28)

- **Single command:** `corepack pnpm install --no-frozen-lockfile --reporter=append-only` run from
  the repository root after declaring the approved exact pins in the two manifests; exit **0**, 7.8 s
  (pnpm 10.34.9, Node 24.22.2).
- **Lockfile delta (`pnpm-lock.yaml`, +23/-0):** importer `apps/mobile` adds
  `expo-document-picker` `14.0.8` → `14.0.8(expo@54.0.38)` and `expo-file-system` `19.0.24` →
  `19.0.24(expo@54.0.38)(react-native@0.81.5(...))`; importer `packages/storage` adds `fflate`
  `0.8.4` → `0.8.4`; packages/snapshots add only `expo-document-picker@14.0.8` and `fflate@0.8.4`.
  `expo-file-system@19.0.24` package/snapshot entries are byte-unchanged; no other version, integrity,
  peer or transitive entry was added or altered.
- **Transitive delta:** none beyond the two added direct packages (fflate zero deps;
  expo-document-picker peer `expo` only, already present). No deferred package (`expo-image-picker`,
  `expo-local-authentication`, Markdown/PWA/workbox) appears in the delta.
- **Scripts:** neither added package executed an install script. pnpm reported its existing
  ignored-build notice for the pre-existing vite/vitest transitive `esbuild@0.28.2
(node install.js)`; `onlyBuiltDependencies` remains `[]`, so no script was granted or run. No
  approved package demanded a lifecycle grant.
- **Hygiene:** `pnpm-workspace.yaml` unchanged (`nodeLinker: hoisted`, `engineStrict: true`,
  `saveExact: true`, `onlyBuiltDependencies: []`); no project `.npmrc` was created or changed; no
  other manifest or package was added. `docs/acceptance/family-chat.md` Entry 31 records the
  verification commands, exit codes, timings and next eligible task.

## What must NOT happen meanwhile

- Steps 19–20 may build the web chooser and the entire encrypted attachment
  lifecycle, but the **native picker stays blocked** (web-only attachment
  paths + honest "not yet on this platform" states) until #5 is dispositioned.
- Step 26 uses **no icon/PWA tooling** — plain files only, as above; it is not
  blocked by anything in this packet.
- Step 22 delivers **manual lock/auto-lock only**; no biometric UI, no
  authentication package, until a key-model ADR exists.
- Steps 13 and 21 are **not blocked**: 13 proceeds on the in-repo Markdown
  design; 21 proceeds on bounded preview-first import/export design work,
  keeping container read/write isolated behind one internal module boundary so
  the Option A (`fflate`) vs Option B (store-only) choice can be made at that
  seam without rework.
- No code may `import 'expo-file-system'` (or any other transitive-only
  package) before #7 is approved as a declaration.
- The approved single reviewed install has now run (Entry 31). From this point the
  lockfile is frozen again for every other row and step; running
  `pnpm add`/`install`/`fetch` or editing any manifest remains forbidden until a
  new reviewed dependency change is approved.
