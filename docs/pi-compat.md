# Pi compatibility

Pi-Mobile is **Pi-compatible, not Pi-limited**: it keeps the Pi mental model and data contracts
where practical and adapts them to mobile and web constraints. This document records exactly what
was identified, how Pi material maps into portable workspace records, what is refused, and what is
still unknown.

**There is no universal compatibility claim.** Compatibility is claimed only for the matched
release and formats below, against the checked-in fixtures. A different Pi release, a private
profile, an extension-specific session shape or a future schema may behave differently; unknown
lines and fields are retained rather than interpreted, and a newer product document is refused
closed.

Related documents: [`docs/architecture.md`](architecture.md) (codec, versioning and migration),
[`threat-model.md`](../threat-model.md) (hostile-import and provenance risks), the ADRs under
[`docs/adr/`](adr/), [`fixtures/pi/PROVENANCE.md`](../fixtures/pi/PROVENANCE.md) and
[`packages/core/src/pi/README.md`](../packages/core/src/pi/README.md).

## 1. Identified Pi release and format

| Fact            | Value                                                                     |
| --------------- | ------------------------------------------------------------------------- |
| Product         | `@earendil-works/pi-coding-agent`                                         |
| Matched release | `1.8.0` (tag `v1.8.0`, commit `867444aa64f64a5dd69efe74a620530fa5fd37ea`) |
| Published       | `2026-12-03T12:40:45.354Z`                                                |
| License         | MIT, Copyright (c) 2026 Earendil Inc.                                     |
| Repository      | `https://github.com/earendil-works/pi`                                    |

The formats exercised in F0:

- **Session JSONL** (`session.jsonl`): a header line `{ type: "session", version: 3, id, timestamp, cwd }`
  followed by one record per line. The matched reference session has 17 lines (header + 16 entries)
  covering message, model-change, thinking-level-change, custom, custom-message, usage, label,
  context-edit, compaction and session-info records.
- **`models.json`**: the documented Ollama-compatible provider/model example, validated against
  `https://pi.dev/schemas/models.schema.json`.
- **`settings.json`**: the documented settings example, validated against
  `https://pi.dev/schemas/settings.schema.json`.
- **Prompt/profile Markdown**: system prompt, `AGENTS.md` context file and a prompt template with
  frontmatter.

No normal Pi profile, settings tree, credential file or session directory was read to obtain this.
The material came from published npm metadata and the `v1.8.0` source tag, and the session was
produced by Pi from synthetic input inside a disposable private sandbox. See
[`fixtures/pi/PROVENANCE.md`](../fixtures/pi/PROVENANCE.md) for the exact sources, transforms and
hashes.

## 2. Pi → workspace/portable mapping

`Workspace` is the portable primary unit (`workspace.json`), not a Pi folder. Pi material maps into
it as follows:

| Pi input             | Portable target                                  | Mapping rule                                                                                        |
| -------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Session JSONL        | Workspace session index and session records      | Header → session metadata; known entries → messages/changes/compaction; unknown entries kept opaque |
| `models.json`        | Provider/model catalog records                   | Provider and model fields mapped; credential values dropped (count-only warning)                    |
| `settings.json`      | Settings projection (`defaultTools` and similar) | Only documented, non-secret keys are projected                                                      |
| `prompt-system.md`   | Workspace system prompt                          | Opaque text leaf                                                                                    |
| `profile-agents.md`  | `instructions.agentsMd`                          | Opaque text leaf                                                                                    |
| `prompt-template.md` | Prompt snippet with Pi frontmatter               | Frontmatter retained as opaque text unless a later milestone parses it                              |
| Pi folder project    | Workspace `source` (`pi-folder`/`git`/`manual`)  | Optional linked source, never the primary unit on mobile/web                                        |

The workspace manifest is **not** an archive manifest. `workspace.json` carries the workspace
fields; archive roles, counts, hashes and materialization are derived separately by F5. Read-only
projections such as `prompts/` and `config/model-profile.json` are projections of the same
contracts, not additional authorities.

In F1 storage, each stored session payload is exactly a Pi JSONL document (header plus entries)
produced and consumed only through this codec, and it lives in a separate encrypted record. The
workspace document holds only the session index entry (id, title, archive flag, timestamps), so
listing decrypts the small index and never a payload. The mobile and Web shells never write a Pi
session file; session bytes reach storage only through the codec.

Version mapping is explicit and one-way: Pi's session header `version` is a Pi format version, not
the product `schemaVersion`. The product schema is `1`; the Pi header is `3`. They are independent,
and no Pi tag is encoded inside a product contract. A Pi upgrade never silently changes the product
schema. See [`docs/architecture.md`](architecture.md) §10.

## 3. Precedence translation

Pi-Mobile resolves configuration in one order: `built-in → global → workspace → use case → session`
(see [`docs/architecture.md`](architecture.md) §2). Pi's layered configuration is translated into
that order rather than copied:

- Pi global configuration maps to the **global** layer.
- A Pi project/folder configuration maps to the **workspace** layer, because the workspace is the
  portable unit.
- Per-conversation or per-session overrides map to the **session** layer.
- Use-case profiles (assistant, researcher, …) are a Pi-Mobile layer with no Pi counterpart; they
  sit between workspace and session.

Translation preserves semantics: an omitted value inherits, an explicit value replaces as a unit,
and a fallback list replaces rather than concatenates. Fields outside the closed merge allowlist
(whole provider records, URL, LAN consent, credential refs, trust, scope grants, execution
permission) are refused in a translated layer even if Pi carries them there. A translation that
cannot be expressed in the allowlist is dropped with a recorded, count-only warning; it is never
smuggled through a free-form field.

## 4. Typed refusals

Import and decode failures are typed, never stringly matched and never partial:

- **Codec** (`PiSessionError`): `code`, 1-based `line`, safe `path`, fixed `detail`, optional
  sanitized `cause`. Codes cover malformed JSON, duplicate keys, unsafe object keys, depth/node/
  string/collection/byte/entry limits, empty input/line and unrepresentable numbers. Decode never
  returns a partial document and never demotes a malformed header or known record to an opaque line.
- **Contracts** (`ContractError`): a stable code, a sanitized path and an optional fixed detail
  token. Unknown object keys are masked as `*`. A newer document version is
  `UnsupportedSchemaVersion` (`newer-version`), a missing version is `missing-version`, and a
  negative/non-integer version is `invalid-version`.
- **Rendering**: `formatPiSessionError` and the contract diagnostics render only fixed codes, line
  numbers, sanitized paths and rule IDs. They never echo a raw Pi value, URL, parser message or
  arbitrary key.

## 5. Safe unknown line and field retention

Pi is an evolving format, so the codec is lossless where it cannot be authoritative:

- The header keeps unknown fields.
- Known entry records keep unknown fields.
- Any record whose top-level `type` is not `session` and not a known entry type is an **opaque
  raw line**: the exact original line, without its terminator, re-emitted after the same grammar,
  key-safety and budget checks at the same position.
- Opaque lines keep numeric tokens as source text; no JavaScript number conversion happens.
- An opaque line is **data, not trusted content**. It is scanned on export by F5 and never executed,
  interpreted or rendered as markup.

Retention is not endorsement: an unknown line survives a round trip, but it grants no capability
and is never treated as a known record.

## 6. Drift log and upgrade policy

Compatibility is pinned to one matched release. The drift log records every re-check:

| Date       | Pi release | Change observed | Action                                                               |
| ---------- | ---------- | --------------- | -------------------------------------------------------------------- |
| 2026-12-10 | `1.8.0`    | Initial match   | Fixtures captured, hashes recorded, codec written against header `3` |

Policy:

1. A Pi upgrade is a reviewed change, never automatic. The exact release, tag, commit, npm shasum
   and integrity are resolved and verified before anything is installed.
2. New reference material is captured in the disposable sandbox, sanitized and scanned, and its
   provenance is recorded before it enters the repository.
3. The codec's known-entry shapes are evidence-based. A new Pi release that adds required fields is
   a compatibility finding: unknown fields still round-trip, but a known record that no longer
   validates is reported rather than coerced.
4. Fixtures of a new release do not silently replace old ones; the drift entry names what changed
   and the old hashes remain in the log.
5. A newer **product** document is refused closed with `UnsupportedSchemaVersion`; a newer **Pi**
   session header is retained as data if its line grammar is compatible, and its version is recorded
   rather than assumed to mean `3`. A future header that changes the meaning of known entries is a
   compatibility break to be reported, not patched around.

## 7. Fixture reproduction and provenance

Every retained Pi fixture is reproducible from its recorded source:

- `fixtures/pi/PROVENANCE.md` records the release, tag, commit, npm shasum/integrity, the exact
  source path and line range for each input-only fixture, the upstream blob ID, the source-file
  SHA-256, the sanitization transforms, the omitted credential fields, and the final per-file
  SHA-256 over the worktree bytes.
- The session was produced by Pi's `SessionManager` from synthetic input in a private-root,
  private-filesystem, allowlisted-environment, closed-fd, user/mount/pid/net-namespace sandbox whose
  boundary was proven by a 40/40 preflight before capture. Raw captures stayed outside the checkout
  and were deleted after sanitization.
- The retained documentation/example text is MIT-licensed Pi material; the notice is reproduced in
  the provenance file. No Pi source code is copied into fixtures.
- `fixtures/pi/models.json`, `profile-agents.md` and `prompt-template.md` are retained verbatim and
  are the only three Prettier exemptions, because formatting would change their recorded hashes.
- The complete fixture corpus scans clean with the Step 2 scanner; a clean result is not proof that
  no secret exists.

## 8. Credential and secret mapping limits

- **Credential values are never imported.** `models.json` had its documented `apiKey` line omitted;
  F5 must drop any credential value it encounters with a count-only warning, never copy it into a
  workspace or log.
- A Pi API key is **not** a `SecretRef`. `SecretRef` (`sref_…`) is a Pi-Mobile opaque reference to a
  vault entry, not a credential, URI or nested record. Import cannot create a vault entry; F1 owns
  issuance and ownership.
- A session-only provider secret is held in memory for the process and never persisted. It is not
  written to `workspace.json`, an archive or a diagnostic.
- Exports default to no secrets: refs-only or an explicitly chosen encrypted bundle. Redaction is
  best-effort and not proof of absence; the export scanner is the gate.
- Mapping is limited by what Pi exposes. Pi settings or profile files may contain fields with no
  Pi-Mobile counterpart; these are dropped or retained as opaque input, never reinterpreted as
  authority.

See [ADR 0003](adr/0003-secret-ref.md).

## 9. What F5 owns

F5 owns the real import/export flow, and this document does not claim it:

- Reading files and archives with byte caps, strict UTF-8 and archive confinement.
- Projecting Pi sessions, `models.json`, settings and prompt material into workspace bundles.
- Scanning opaque content on export, previewing the result, and obtaining consent.
- Dropping credential values with count-only warnings.
- Deciding archive roles, counts and hashes, and materializing `workspace.zip`.
- Round-trip tests over the reference corpus and the as-shipped fixtures.

F0 delivers the contracts, the bounded codec and the security primitives those flows will use.
F1 persists Pi JSONL session payloads through the same codec; that is local storage, not
import/export, and it does not claim any F5 flow.

## 10. No universal compatibility claim

Pi-Mobile is compatible with the material described above and nothing more. It does not claim:

- compatibility with every Pi release, extension or private profile;
- Pi Desktop extension/TUI parity;
- that an unknown Pi line is understood rather than preserved;
- that a clean scan proves an import contains no secret;
- that an import grants any capability, consent or execution permission.

Unknown data is preserved safely, newer product data is refused closed, and a compatibility
question that the matched evidence cannot answer is reported instead of guessed.

## 11. Provider wire protocols and shared SSE handling

This is the outbound side of compatibility: how a provider request is shaped and how a streamed
response is read. It records what the F2 transport implements; it does not claim every provider
behaves identically.

### The three wire protocols

The protocol path is joined onto the configured provider base URL: the origin is preserved, `..`
segments are resolved without escaping the base path, and a query or fragment on the base is
dropped. A base URL that already ends in the joined path is not appended twice.

| Protocol             | Joined path                                                | Request shape                                                                                                                                                                                                                                                                                        | Stream decoding                                                                                                                                                                                                            |
| -------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openai-completions` | `chat/completions`                                         | `{ model, messages, stream: true, max_tokens, stream_options }`; the system prompt is a leading `system` message; `reasoning_effort` only when thinking is enabled, a level resolves and the model declares that level                                                                               | `choices[0].delta.content` → text, `delta.reasoning` or `reasoning_content` → thinking, `finish_reason` → stop reason, chunk `usage`; `[DONE]` terminates                                                                  |
| `anthropic-messages` | `v1/messages` (a base ending in `v1` gets only `messages`) | `{ model, max_tokens, stream: true, messages }`; the system prompt is the top-level `system` field, never a message; `thinking: { type: 'enabled', budget_tokens }` only when the declared budget is a positive integer below `max_tokens`; `anthropic-version` only when the provider configures it | `message_start` → start (plus usage), `content_block_delta` `text_delta`/`thinking_delta`, `message_delta` → stop reason and usage, `message_stop` terminates; `ping`, `content_block_stop` and unknown events are ignored |
| `openai-responses`   | `responses` (a base ending in `v1` becomes `v1/responses`) | `{ model, input, stream: true, max_output_tokens }`; the system prompt is the top-level `instructions` field; `reasoning: { effort, summary: 'auto' }` only when thinking is enabled and the model declares the level                                                                                | `response.output_text.delta` → text, `response.reasoning_summary_text.delta` → thinking, `response.completed`/`response.incomplete` → usage then stop, `response.failed`/`error` → error                                   |

Every failure is a fixed, secret-free transport code. Provider ids, headers and provider error
messages never survive into a normalized event.

### Shared SSE handling

All three adapters read the same byte stream through one bounded parser; none re-implements
framing.

- Bytes pass through the repo-local incremental, **fatal** UTF-8 decoder: a multi-byte code point
  may split across chunks, and an invalid sequence is a typed `MalformedStream` failure, never
  U+FFFD.
- Line endings are CRLF, LF or a lone CR (a CRLF split across chunks is one terminator).
- `data` lines append (joined with LF), `event` names the event, `id` sets the last event id, `:` is
  a comment, and `retry` or an unknown field is ignored.
- A blank line dispatches; an event with no `data` line is not dispatched.
- The end of the stream never dispatches a pending event or a partial line: an incomplete tail is
  dropped, not guessed.
- Three budgets bound the work (`maxEventBytes`, `maxBufferedBytes`, `maxEvents`). Exceeding one is
  `ResponseTooLarge`, malformed framing is `MalformedStream`, and both keep the events that were
  already complete so the caller can deliver them and then terminate.
- One terminal event ends a stream: a stop, or an error.

### No raw frames are persisted

The parser's output is the normalized event vocabulary and nothing else. No raw SSE frame or
provider payload is written to storage by these modules; the app persists its own message records.
A provider that deviates from the documented shapes is refused (`MalformedStream`) or maps to an
ignored event, and that is a compatibility finding to report, not a behavior to patch around. No
universal compatibility is claimed.
