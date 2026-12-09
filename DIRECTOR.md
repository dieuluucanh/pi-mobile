<!-- pi-director-foundation:2 -->

# Pi-Mobile — DIRECTOR

## Mission
Build **Pi-Mobile**, a Pi-compatible mobile (Android/iOS) and web LLM client that helps users interact with LLMs across personal and work use cases (general chat, deep research, personal assistant, etc.) with user-centric memory, portable data, and provider choice.

## Values and Principles
- **Pi-compatible, not Pi-limited:** Preserve the Pi mental model and data contracts where practical (providers/models/sessions/projects/workspaces, JSONL portability), adapted to mobile/web constraints.
- **Local-first:** User data (sessions, memory, attachments, config) lives locally by default; sync/export is explicit and portable.
- **User control & trust:** Explicit memory/attachment consent, inspect/edit/delete memory, no silent cross-context memory, and clear data destination.
- **Honest capability UX:** Model capabilities (text/image/audio/video/file, context limits) are declared/probed; UI gates features to what the selected model supports; preprocessing is labeled.
- **Security by default:** Secrets are never exported in plaintext; least-privilege/network clarity; redacted diagnostics.
- **Portability:** No proprietary-only lock-in; workspace/session export/import compatible with the Pi ecosystem.

## Goal
Deliver a trustworthy, Pi-compatible personal LLM app on Android/iOS/Web that users can use daily for multiple use cases, with their own providers/models (cloud or local), organized workspaces/sessions, and controllable personal memory.

## Vision
A user-owned AI companion that travels across devices: start a conversation on mobile/web, keep context in structured memory and portable workspaces, connect any compatible provider/local endpoint, and continue seamlessly within the Pi ecosystem without sacrificing privacy or control.

## Architecture
Confirmed decisions and recommended direction, folded into one section. Stack: TypeScript monorepo, Expo mobile app, Vite PWA web app, one pure-TS core.
- **Confirmed decision — data/storage:** Local-first + Pi-compatible.
- **Confirmed decision — memory:** Hybrid/structured memory (structured domain objects + retrievable context), user-inspectable.
- **Confirmed decision — model input:** Native model input first; on-device preprocessing on plan (may integrate with local model later). Preprocessing must be explicit/labeled.
- **Confirmed decision — secrets:** Input once or encrypted persistence (user choice).
- **Project identity — primary unit:** `Workspace` is the portable primary unit; a folder/project root is an optional linked source (not primary on mobile/web).
- **Project identity — workspace fields:** stable `workspace_id` (UUID), name/icon, optional `source_link` (pi-folder/git/manual), defaults (provider/model/profile/thinking/use-case assistant), instruction bundle (system prompt + optional AGENTS.md/notes), memory scope, session index, trust/policy.
- **Pi compatibility:** Map Desktop/Terminal folder project <-> Workspace via manifest/source link; export/import workspace bundle (`workspace.json` manifest, `sessions/*.jsonl`, `memory/` structured+notes, `prompts/`, `config/model-profile.json`); import Pi session JSONL and `models.json`/prompt/profile snippets.
- **Provider config — model:** Pi-compatible layered config; config portable, secrets not.
- **Provider config — provider defs:** id/name/baseUrl/api (`openai-completions` | `openai-responses` | `anthropic-messages` initially)/headers/options/local-LAN flag.
- **Provider config — model defs:** id/provider/input capabilities (text/image/audio/video/file)/context/max tokens/thinking map/cost optional/capability source (declared|probed|user).
- **Provider config — profiles/use-case bindings:** default+fallback model, system prompt, memory policy, tool/preprocessing policy.
- **Provider config — secrets:** Store as `secretRef`; mobile uses OS keystore (iOS Keychain/Android Keystore); web uses encrypted local vault (AES-GCM, passphrase-derived key) with session-only option; exports default to no-secrets (options: refs-only or explicit encrypted-secrets bundle).
- **Provider config — UX:** Connection test, capability probe, manual model entry, clear data-destination label.
- **Security — baseline:** Local-first, zero-secret-export-by-default, workspace isolation.
- **Security — app protection:** App lock optional (biometric/PIN), auto-lock; secrets redacted in logs/diagnostics/exports.
- **Security — data at rest:** Encrypted (mobile encrypted DB/OS-backed key; web encrypted sensitive records in IndexedDB).
- **Security — memory controls:** Per-workspace scope, explicit remember, memory viewer/edit/delete/export, incognito chats, retention.
- **Security — attachments:** Local-first; optional metadata stripping; labeled preprocessing; raw media stays local unless sent to selected model.
- **Security — network:** HTTPS for remote; LAN HTTP only by explicit local-endpoint opt-in with warning; endpoint visible.
- **Security — diagnostics:** Redacted support bundle, user-reviewed before export.
- **Security — web caveat:** Convenience-grade vs native; sensitive workflows prefer mobile local-only/locked mode.
- **Platform stack:** TypeScript monorepo + Expo (React Native) mobile app (Android/iOS) + React Vite PWA web app, sharing one pure-TS core.
- **Platform stack — proposed structure:** `apps/mobile` (Expo Router), `apps/web` (Vite+React PWA), `packages/core` (schemas, Pi-compatible session JSONL, provider adapters, capability matrix, memory engine, export/import, sync logic), `packages/storage` (SQLite/IndexedDB/secure vault/file adapters), optional shared UI tokens.
- **Platform stack — key tech:** SQLite mobile/IndexedDB (web) storage, JSONL export/import in core, secure-store on mobile + WebCrypto vault on web, fetch/SSE streaming abstraction, OpenAI-compatible + Anthropic-compatible provider adapters.
- **Platform stack — rule:** All product behavior in `core`; UI shells render and call platform adapters.

## Scope
1. **Multi-use-case chat/assistant:** General chat, deep researcher, personal assistant; per-use-case tailored system prompt/assistant profile (prompt + model + memory policy).
2. **Memory:** Store interaction memory for user-centric services (e.g., personal language teacher, personal note management, personal finance helper) using hybrid/structured, inspectable memory scoped by workspace (global opt-in only).
3. **Providers/models:** Connect/manage LLM providers like Pi Terminal/Desktop; support OpenAI-compatible and Anthropic-compatible API endpoints; local LLM endpoints supported; model selection with capability-aware UX.
4. **Sessions/projects (workspaces):** Create/manage/search/rename/archive/delete sessions; workspace management per recommended Workspace model; export/import portable artifacts.
5. **Attachments:** Attach image/video/audio (and files where supported) for agent work; gated by selected model capability; native model input first; labeled on-device preprocessing planned.
6. **Security/privacy:** Local-first storage, secret input-once or encrypted persistence, no plaintext secret export, memory/attachment controls, redacted diagnostics.
7. **Platforms:** Android, iOS, and web-app version.

## Non-goals
- No on-device LLM inference in v1 (local endpoint integration is in scope; on-device runtime is later).
- No silent memory capture or hidden cross-workspace/profile memory sharing.
- No claiming unsupported modality support; no unlabeled preprocessing.
- No proprietary-only data format as the only storage/export path.
- No full Pi Desktop extension runtime/TUI parity in v1; design core for future convergence.
- No mandatory cloud account/sync for core use.
- No autonomous tool actions without visible audit/permission model (future capability).

## Milestones
- [M0] Foundation (repo/product spec): confirm DIRECTOR.md; define Pi-compatible schemas (`workspace.json`, session JSONL, provider/model/profile, memory objects); monorepo scaffold; `threat-model.md`; capability matrix. criteria: C7, C8
- [M1] Usable chat MVP (mobile+web): workspace/session CRUD, OpenAI-compatible + Anthropic-compatible + local endpoint config, streaming chat, model picker, use-case prompts, keystore/web vault secrets, local-first persistence, export/import. criteria: C1, C2, C3, C4
- [M2] Memory + multimodal: hybrid/structured memory (inspect/edit/delete/remember), workspace-scoped memory in prompts, image/audio/file attachments with capability gating, labeled preprocessing pipeline hooks, incognito mode. criteria: C5, C6
- [M3] Pi portability + polish: workspace bundle import/export, Pi config/profile import, search/archive, redacted diagnostics, biometric/PIN lock, accessibility/i18n baseline, web PWA polish. criteria: C7, C8, C9
- [M4] Advanced (plan-gated): encrypted sync, research workflows/citations, on-device preprocessing/local-model integration, tool/MCP-like audited actions. criteria: C10

## Observable Acceptance Criteria
- [C1] Create/select a workspace and create/rename/archive/delete sessions; 2 sessions persist in `workspace.json` across restart on Android, iOS, and Web.
- [C2] Add `openai-completions` and `anthropic-messages` endpoints including local `http://192.168.1.10:1234`; `Test` returns 200 OK; 1+ streaming reply received.
- [C3] Secret is entered session-only or saved encrypted as `secretRef`; exported `config.json` contains 0 plaintext secrets by default.
- [C4] Use case with `"system":"researcher"` prompt applies to 1+ new chat and shows a visible label naming the active use case.
- [C5] "remember" saves 1 item under `memory/*.md`; view/edit/delete work; incognito chat produces 0 memory writes.
- [C6] `photo.jpg`/`clip.mp4`/`voice.m4a` gated by declared capability; unsupported input is blocked or clearly redirected; preprocessing is labeled.
- [C7] Import `session.jsonl` + `models.json`; export `workspace.zip` containing workspace.json, sessions, memory, prompts, with 0 secrets.
- [C8] Data-destination indicator shows `https://api.example.com`; remote requires https://; LAN HTTP needs explicit opt-in warning; `support-bundle.zip` is redacted.
- [C9] Same 5 flows (workspace, provider setup, chat, memory controls, export) pass on Android, iOS, and Web PWA.
- [C10] `sync-bundle.enc` opens on 2 devices; `citations.md` is produced; preprocessing is labeled; 1 audited action log entry exists.
