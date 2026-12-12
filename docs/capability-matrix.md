# Capability matrix

<!-- Generated from the single table in `packages/core/src/capability/matrix.ts` by `tooling/capability-matrix/generate.mjs`. Do not edit by hand. -->

This document reports what each provider protocol allows, separately from what
a selected model may support. It is rendered from the clean built core table
(`packages/core/dist/index.js`) and contains no timestamps or host-specific data.

Regenerate with `corepack pnpm build` and
`node tooling/capability-matrix/generate.mjs`. Verify the checked-in bytes
without writing with `corepack pnpm check:docs`.

## How to read this

- **Protocol affordance** is what the pinned protocol artifact defines:
  `supported`, `conditional` (only with another option or a specific
  parameter), `unsupported` (no such shape is defined) or `unknown` (the
  artifact does not establish the cell). `unknown` is not permission.
- **Model support** is independent of the protocol: `model-dependent` means
  the selected model decides, `unknown` means not established, and
  `not-applicable` means the protocol affords nothing to evaluate.
- **Budgets** are positive application fallback limits, not model claims.
  Every row keeps `maxOutputTokens <= contextTokens`.

## Protocol sources

- `openai-openapi`: OpenAI OpenAPI specification, version 2.3.0, retrieved 2026-12-10. <https://github.com/openai/openai-openapi/blob/05379f5cbe83431fea1321e587f3e37b40ca9d2d/openapi.yaml>
- `anthropic-messages`: Anthropic Messages API reference, version anthropic-version: 2023-06-01, retrieved 2026-12-10. <https://docs.claude.com/en/api/messages>
- `anthropic-sdk`: Anthropic TypeScript SDK, Messages API types, version @anthropic-ai/sdk@1.19.0, retrieved 2026-12-10. <https://unpkg.com/@anthropic-ai/sdk@1.19.0/resources/messages/messages.d.ts>

## openai-completions

Application fallback limits: 131072 context tokens and 16384 maximum output tokens. These are app limits, not a model support claim.

| Modality | Input       | Output      | Model support (in / out)          | Sources        |
| -------- | ----------- | ----------- | --------------------------------- | -------------- |
| text     | supported   | supported   | model-dependent / model-dependent | openai-openapi |
| image    | supported   | unsupported | model-dependent / not-applicable  | openai-openapi |
| audio    | supported   | conditional | model-dependent / model-dependent | openai-openapi |
| video    | unsupported | unsupported | not-applicable / not-applicable   | openai-openapi |
| file     | supported   | unsupported | model-dependent / not-applicable  | openai-openapi |

- **text**: Text content parts in, assistant text out.
- **image**: `image_url` input parts (URL or base64); replies carry no image content part.
- **audio**: `input_audio` (wav/mp3) in; audio output only with `modalities: ["text","audio"]` on an audio-capable model.
- **video**: No video content part is defined for chat completions.
- **file**: `file` part via `file_id` or `file_data`; document support stays model-dependent.

## openai-responses

Application fallback limits: 131072 context tokens and 16384 maximum output tokens. These are app limits, not a model support claim.

| Modality | Input       | Output      | Model support (in / out)          | Sources        |
| -------- | ----------- | ----------- | --------------------------------- | -------------- |
| text     | supported   | supported   | model-dependent / model-dependent | openai-openapi |
| image    | supported   | unsupported | model-dependent / not-applicable  | openai-openapi |
| audio    | unsupported | unknown     | not-applicable / unknown          | openai-openapi |
| video    | unsupported | unsupported | not-applicable / not-applicable   | openai-openapi |
| file     | supported   | unsupported | model-dependent / not-applicable  | openai-openapi |

- **text**: `input_text` items in, `output_text` content out.
- **image**: `InputImageContent` in; generated images are tool-call outputs, not message content.
- **audio**: The `/responses` content union is text/image/file; `InputAudio` appears only in eval items, and the defined `OutputAudio` schema is referenced by no response output union. Audio output is therefore unknown, not supported.
- **video**: No video content item or output type is defined.
- **file**: `InputFileContent` via `file_id`, `file_data` or `file_url`; document support stays model-dependent.

## anthropic-messages

Application fallback limits: 200000 context tokens and 16384 maximum output tokens. These are app limits, not a model support claim.

| Modality | Input       | Output      | Model support (in / out)          | Sources                           |
| -------- | ----------- | ----------- | --------------------------------- | --------------------------------- |
| text     | supported   | supported   | model-dependent / model-dependent | anthropic-messages, anthropic-sdk |
| image    | supported   | unsupported | model-dependent / not-applicable  | anthropic-messages, anthropic-sdk |
| audio    | unsupported | unsupported | not-applicable / not-applicable   | anthropic-messages, anthropic-sdk |
| video    | unsupported | unsupported | not-applicable / not-applicable   | anthropic-messages, anthropic-sdk |
| file     | supported   | unsupported | model-dependent / not-applicable  | anthropic-messages, anthropic-sdk |

- **text**: `text` content blocks in, `text` blocks out.
- **image**: `image` block (base64, URL or file id); vision stays model-dependent.
- **audio**: The versioned content-block union defines no audio block in either direction.
- **video**: The versioned content-block union defines no video block in either direction.
- **file**: `document` block (base64 PDF, URL PDF, plain text or file id); PDF support stays model-dependent.
