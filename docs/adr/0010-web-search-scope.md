# ADR 0010: Bounded provider-hosted web search and citations (M4 scope)

- **Status:** Accepted — scope/bounds/consent/audit disposition approved 2026-12-28 and first provider/protocol recorded 2026-12-28 (`docs/acceptance/family-chat.md` Entry 20 and Entry 35); live/provider-platform proof remains owner H5 and search stays disabled if bounds cannot be enforced
- **Date:** 2026-12-26
- **Owners:** F0 core (`packages/core/src/contracts/config.ts`, `packages/core/src/transport`,
  `packages/core/src/use-cases`), F2 transport (`packages/storage/src/transport`), memory/audit
  surfaces in core, shell compositions for the **Search web** control
- **Related:** `docs/plans/family-chat-production.md` §"7. Make assistants useful with evidence and
  permission", `docs/acceptance/R1.md` (H2 dispositions it preserves), `docs/adr/0005-transport-peer-policy.md`,
  `docs/adr/0008-provider-policy.md`, `packages/core/src/contracts/config.ts` (tool and
  preprocessing execution fixed to `false` today), `DIRECTOR.md` (C10, non-goals: no autonomous
  tools without visible audit), `docs/acceptance/family-chat.md` (Entry 2)

## Context

The family release asks for "ask a current question with **Search web** enabled and inspect the
cited sources", which is an M4 capability. R1's H2 review already rejected plaintext list metadata
and accepted export and a _bounded_ search in principle; the concrete scope — which provider and
protocol, what bounds are enforceable, what consent and audit they carry — is **decision D-search
and is not recorded**. Today `packages/core/src/contracts/config.ts` fixes tool and preprocessing
execution to `false`, and that default-deny stays until this ADR is adopted. Search results are also
the product's first intake of hostile remote text at scale, so prompt-injection posture is part of
the decision, not an implementation detail.

## Decision (accepted — owner disposition recorded)

1. **Separate M4 scope, enabled per turn by explicit consent.** Web search is a distinct capability
   from local chat-search (step 14, local-only, zero network). It ships **disabled by default** at
   the existing config deny, becomes selectable per turn (**Search web** in the composer, plus a
   Researcher offer), and a turn without explicit consent makes **zero** tool calls — an executable
   assertion, not a guideline.
2. **One approved provider-hosted path at a time.** The first implementation is a **provider-hosted
   web-search tool** on a paid route the person already configured — i.e. the vendor's own search
   tool inside the Responses or Messages protocol the connection already speaks. The owner named
   **OpenAI Responses provider-hosted web search** (`openai-responses` protocol, OpenAI built-in
   `web_search` tool) as the first and only approved provider-hosted search path (Entry 35). All
   other search engines and providers remain disabled rather than falling back to another engine.
   **No self-operated scraping proxy, no second hidden engine, no silent retry, no Desktop extension
   runtime, no arbitrary code or shell.** All traffic stays inside
   `packages/storage/src/transport/**` under the full ADR 0005 peer/redirect/byte policy.
3. **Explicit consent with cost and destination disclosure.** Before enabling a turn the UI shows:
   the provider and its downstream search service as disclosed by that provider, the approximate
   query text that leaves the device, that conversation context may accompany the query per the
   provider's protocol, the expected cost basis and per-turn bounds, and the data-retention note the
   vendor publishes. Denial must be a one-tap, zero-side-effect choice.
4. **Enforceable per-turn bounds — the capability stays disabled where a bound cannot be enforced.**
   Accepted bounds: **≤ 5 search/tool calls per turn** with a client guard and a provider request cap
   (`max_tool_calls` where supported), a **60 s wall-clock bound** per turn with user-visible Stop,
   response bytes inside the existing transport byte limits, and a **hard stop on provider-reported
   rate limit or budget exhaustion**. If live verification shows the chosen provider cannot enforce
   the call-count, time or budget bounds from the client side (server-side loops the client cannot
   see or cancel), **that provider's search stays disabled** — "best effort" is not an accepted
   mode.
5. **Skill/permission registry, execution policy separate from data.** A versioned core registry of
   allowed tools with input/output schemas, permission scopes, limits, cancellation and audit events.
   Imported profiles, model output, web pages and files **never grant execution**; only the registry
   plus the person's per-turn consent does. Registry additions are reviewed code changes.
6. **Citations bind only to returned sources.** Typed source annotations (title, safe URL, span,
   retrieval time, attribution) are validated: unsafe links, invalid spans, injected commands and
   fabricated sources are rejected; a citation is never fetched until the user acts on it; the
   exported `citations.md` matches the transcript after reload. A "searched" badge appears only when
   a search actually ran; **No sources**, **Stopped** and **Unavailable** are truthful states.
7. **Minimal redacted audit retention.** Durable audit records contain at most: turn/session
   reference, provider ID, tool/version, timestamp, outcome, bounded counts and a cost bucket —
   **no raw queries, keys, page content or private content**. The redacted support bundle may carry
   these aggregates only. Incognito: either a transient in-memory audit view only (lost on reload)
   or the tool is disabled — recommended: **disabled in incognito**, since provider-side retention
   cannot be undone locally.
8. **Prompt-injection posture.** Returned pages are untrusted data: they cannot authorize tools,
   change destinations, alter memory policy or reframe the system prompt beyond the provider's own
   protocol envelope; file/page text remains data (same rule as ADR 0009).

## Migration behavior

None for existing data: the config default stays `false`, so every existing workspace is unaffected
until a person opts in per turn. Enabling the capability is a config-layer change of the ordinary
ADR 0002 kind; audit records are a new append-only kind inside the existing encrypted storage. C10
stays explicitly **open** (two-device sync and labeled preprocessing remain unproven), and plan step
25 records that this subset does not close C10.

## Security and privacy impact

- Turns a hidden-network risk into an explicit, disclosed, bounded, auditable action — and keeps the
  deny-by-default posture everywhere it is not approved.
- Cost exposure is bounded and disclosed before consent; unbounded server-side search loops are
  refused at the policy level.
- Audit minimization keeps the redaction story intact (`threat-model.md` gains the search row at
  step 30).

## Affected plan steps

From the plan's Owner decision gates table: **plan steps 23, 24 and 25** (policy + adapter;
persisted citations; usefulness review with scope honesty).

## Implementation state

- **Enabled by recorded decision:** the bounded OpenAI Responses `web_search` path may now be
  implemented for plan steps 23–25 under the accepted bounds, consent, citation, audit and
  incognito-disabled rules.
- **Still denied by default:** tool execution remains off at the existing config deny until a turn
  carries explicit consent; unapproved providers/engines stay disabled; prompt-only Researcher
  behavior stays labeled honestly; no real search call is made in offline tests (scriptable
  fake-provider results only).
- **Gate:** live/provider-platform proof is owner H5 and is not claimed; if live verification shows
  any bound cannot be enforced, that path stays disabled.

## Approval

**Accepted (owner-delegated):** On 2026-12-28 the repository owner approved the scope, bounds,
consent, audit and incognito-disabled recommendation (`docs/acceptance/family-chat.md` Entry 20),
and through the delegated instruction recorded in Entry 35 approved **OpenAI Responses
provider-hosted web search** (`openai-responses` protocol, built-in `web_search` tool) as the
first and only approved provider-hosted path, with ≤ 5 search/tool calls per turn (client guard
plus `max_tool_calls` where supported), a 60 s wall-clock bound with visible Stop, existing
response byte limits, a hard stop on rate/budget exhaustion, minimal redacted durable audit with
no raw queries/keys/content, incognito disabled, and no scraping proxy/second engine/silent retry/
arbitrary code/shell/Desktop runtime. Live/provider-platform proof remains owner H5; if live
verification shows bounds cannot be enforced, the path stays disabled. No personal contact address
is stored in the repository; the owner handle `dieuluucanh` identifies the authority.

## Alternatives not taken

- **A self-hosted search/scraping proxy.** Refused: creates a second destination, a retention story
  the project cannot honor, and an availability burden; zero-cost targets only.
- **Client-side "estimated cost only" bounds on an uncooperative provider.** Refused: an estimate is
  not an enforceable bound; Decision 4 disables that provider instead.
- **Enabling search by default for the Researcher use case.** Refused: consent is per turn and the
  default stays deny; a prompt may _offer_, never enable.
- **Full-query durable audit for debuggability.** Refused: the queries are the user's private
  questions; aggregates suffice, and R1 already rejected plaintext list metadata on the same logic.
- **Keeping search live in incognito with in-memory audit only.** Refused as the default: the
  provider retains what it received and local ephemerality cannot promise otherwise; disabled is
  honest.
- **Shipping a generic plugin/tool runtime for "future skills".** Refused: registry-only now; a
  runtime is a larger attack surface with no approved use yet (Director non-goal).
