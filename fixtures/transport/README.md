# Transport SSE fixture provenance

Hand-written synthetic Server-Sent Events scripts for the F2 cross-protocol
adapter suite (`packages/core/src/transport/protocols/suite.test.ts`). They are
plain UTF-8 text and are read as raw bytes by the suite; no product code reads
them at runtime.

## Source

- **Origin:** authored in this repository by hand. No upstream file is copied
  and no real provider response is captured.
- **Format:** the event-stream framing described by the WHATWG SSE format,
  carrying the documented event shapes of the three protocols Pi-Mobile speaks
  (`openai-completions`, `anthropic-messages`, `openai-responses`).
- **Ids and text:** every identifier is obviously synthetic (`msg_fixture`,
  `resp_fixture`) and every assistant string is fixture prose.

## Version

- **Fixture format:** v1 (the file naming scheme below).
- **Protocol mappings:** the three adapters in
  `packages/core/src/transport/protocols/` as delivered by F2 steps 6-8. A
  changed adapter mapping may require the matching fixture to change in the
  same reviewed change.

## Redistribution basis

Original work of this repository, distributed under the same terms as the
repository. There is no third-party content, so no third-party license applies.

## Sanitization

- No real provider payload, model name, endpoint, header, credential or user
  content is present. No `Authorization`, cookie or key value appears.
- The in-stream error frames carry the marker `fixture-provider-error-marker`
  as a provider message only so the suite can assert that the message never
  reaches a normalized event.
- The successful streams contain multi-byte UTF-8 text (`é`, `→`, `😀`) so a
  chunk boundary can split a 2-, 3- and 4-byte code point.
- All files are UTF-8, LF-terminated and small, so the shared export scanner
  can read them. None is expected to be scanner-positive; there is no
  exception entry for this directory.

## Entries

Each protocol has four scripts. `ok` ends with a terminal event, `malformed`
contains an invalid JSON frame after a valid delta, `error` contains an
in-stream provider error object, and `cancel` contains a partial delta plus
frames that must be ignored after an external abort.

| Path                               | Scenario  | Notes                                                       |
| ---------------------------------- | --------- | ----------------------------------------------------------- |
| `openai-completions-ok.sse`        | normal    | reasoning + two text deltas + usage + `[DONE]`              |
| `openai-completions-malformed.sse` | malformed | invalid JSON frame after a text delta                       |
| `openai-completions-error.sse`     | error     | in-stream `error` object after a text delta                 |
| `openai-completions-cancel.sse`    | cancel    | partial text delta then ignorable frames                    |
| `anthropic-messages-ok.sse`        | normal    | `message_start`/block deltas/`message_delta`/`message_stop` |
| `anthropic-messages-malformed.sse` | malformed | invalid JSON frame after a text delta                       |
| `anthropic-messages-error.sse`     | error     | `error` event after a text delta                            |
| `anthropic-messages-cancel.sse`    | cancel    | partial text delta then ignorable frames                    |
| `openai-responses-ok.sse`          | normal    | created/reasoning/text deltas/completed                     |
| `openai-responses-malformed.sse`   | malformed | invalid JSON frame after a text delta                       |
| `openai-responses-error.sse`       | error     | `error` event after a text delta                            |
| `openai-responses-cancel.sse`      | cancel    | partial text delta then ignorable frames                    |
