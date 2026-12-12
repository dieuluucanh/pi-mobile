/**
 * The single exhaustive capability table for the provider protocols Pi-Mobile
 * supports (F0 Step 7).
 *
 * The table has exactly one cell for every protocol x modality pair. Both the
 * protocol list and the modality list are closed `as const` tuples, and each
 * row is typed as a `Record` over the modality tuple, so a missing or renamed
 * cell is a compile error rather than a silent default. There is no fallback,
 * no second table and no runtime capability evaluator or probe: consumers read
 * this data directly.
 *
 * ## Two independent axes
 *
 * - `affordance` describes what the *protocol* defines per direction:
 *   `supported`, `conditional` (only with another option or a specific
 *   parameter), `unsupported` (the pinned protocol artifact defines no such
 *   shape) or `unknown` (the pinned artifact exists but does not establish the
 *   cell either way). `unknown` is not permission; it never implies support.
 * - `model` describes what a *selected model* may do with an affordance:
 *   `model-dependent`, `unknown` or `not-applicable`. A protocol affordance is
 *   not a model support claim.
 *
 * ## Provenance
 *
 * Every cell cites one or more entries from `PROTOCOL_SOURCES`. Sources are
 * pinned artifacts: an OpenAPI document pinned by commit, the Anthropic
 * `anthropic-version` header that pins the Messages wire contract, and a
 * byte-pinned Anthropic SDK type snapshot. A cell that cannot be established
 * from those artifacts must say `unknown`; it must not be guessed.
 *
 * ## Budgets
 *
 * Each protocol row carries positive fallback context/output budgets. They are
 * deliberate application limits for request shaping, never claims about a
 * model's real window. `maxOutputTokens <= contextTokens` always holds.
 */

/** Provider protocol IDs, in canonical documentation order. */
export const CAPABILITY_PROTOCOLS = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
] as const;

export type CapabilityProtocol = (typeof CAPABILITY_PROTOCOLS)[number];

/** Input/output modalities tracked by the table, in canonical order. */
export const CAPABILITY_MODALITIES = ['text', 'image', 'audio', 'video', 'file'] as const;

export type CapabilityModality = (typeof CAPABILITY_MODALITIES)[number];

/** What the protocol itself defines for one direction of one modality. */
export const PROTOCOL_AFFORDANCES = ['supported', 'conditional', 'unsupported', 'unknown'] as const;

export type ProtocolAffordance = (typeof PROTOCOL_AFFORDANCES)[number];

/** What a selected model may actually do; independent of protocol affordance. */
export const MODEL_SUPPORT_LEVELS = ['model-dependent', 'unknown', 'not-applicable'] as const;

export type ModelSupportLevel = (typeof MODEL_SUPPORT_LEVELS)[number];

/**
 * A pinned, versioned protocol source. `versioned: false` is reserved for a
 * living document that cannot be pinned; cells that depend only on such a
 * source must report `unknown`.
 */
export interface ProtocolSource {
  readonly id: string;
  readonly title: string;
  readonly version: string;
  readonly url: string;
  /** ISO date the pinned artifact was read. Stable, not generated at run time. */
  readonly retrieved: string;
  readonly versioned: boolean;
  /** Protocols whose wire contract this artifact documents. */
  readonly protocols: readonly CapabilityProtocol[];
}

/**
 * OpenAI publishes the protocol as an OpenAPI document. `2.3.0` is pinned to
 * the commit below so later edits to `main` cannot silently change provenance.
 */
export const OPENAI_OPENAPI_SOURCE = {
  id: 'openai-openapi',
  title: 'OpenAI OpenAPI specification',
  version: '2.3.0',
  url: 'https://github.com/openai/openai-openapi/blob/05379f5cbe83431fea1321e587f3e37b40ca9d2d/openapi.yaml',
  retrieved: '2026-12-10',
  versioned: true,
  protocols: ['openai-completions', 'openai-responses'],
} as const satisfies ProtocolSource;

/**
 * Anthropic versions the Messages wire contract with the `anthropic-version`
 * request header (currently `2023-06-01`). The reference URL is a living page,
 * but the header is the versioned contract. Negative cells are additionally
 * checked against the pinned SDK type snapshot below.
 */
export const ANTHROPIC_MESSAGES_SOURCE = {
  id: 'anthropic-messages',
  title: 'Anthropic Messages API reference',
  version: 'anthropic-version: 2023-06-01',
  url: 'https://docs.claude.com/en/api/messages',
  retrieved: '2026-12-10',
  versioned: true,
  protocols: ['anthropic-messages'],
} as const satisfies ProtocolSource;

/**
 * Byte-pinned type surface generated from Anthropic's own protocol definition.
 * Exact package version, so the content-block union cited here cannot drift.
 */
export const ANTHROPIC_SDK_SOURCE = {
  id: 'anthropic-sdk',
  title: 'Anthropic TypeScript SDK, Messages API types',
  version: '@anthropic-ai/sdk@1.19.0',
  url: 'https://unpkg.com/@anthropic-ai/sdk@1.19.0/resources/messages/messages.d.ts',
  retrieved: '2026-12-10',
  versioned: true,
  protocols: ['anthropic-messages'],
} as const satisfies ProtocolSource;

export const PROTOCOL_SOURCES = [
  OPENAI_OPENAPI_SOURCE,
  ANTHROPIC_MESSAGES_SOURCE,
  ANTHROPIC_SDK_SOURCE,
] as const satisfies readonly ProtocolSource[];

export type ProtocolSourceId = (typeof PROTOCOL_SOURCES)[number]['id'];

/** Protocol affordance and model support for one direction (input or output). */
export interface DirectionCapability {
  readonly affordance: ProtocolAffordance;
  readonly model: ModelSupportLevel;
}

/** Both directions of a single modality. */
export interface ModalityCapability {
  readonly input: DirectionCapability;
  readonly output: DirectionCapability;
}

/** One protocol x modality cell. `sources` documents the whole cell. */
export interface CapabilityCell extends ModalityCapability {
  readonly sources: readonly ProtocolSourceId[];
  readonly note: string;
}

/**
 * Application fallback limits. `basis: 'app-limit'` states plainly that these
 * numbers shape requests and are not model capability data.
 */
export interface CapabilityBudget {
  readonly basis: 'app-limit';
  readonly contextTokens: number;
  readonly maxOutputTokens: number;
}

export interface ProtocolCapability {
  readonly budget: CapabilityBudget;
  readonly modalities: Readonly<Record<CapabilityModality, CapabilityCell>>;
}

const UNSUPPORTED = { affordance: 'unsupported', model: 'not-applicable' } as const;
const SUPPORTED = { affordance: 'supported', model: 'model-dependent' } as const;
const CONDITIONAL = { affordance: 'conditional', model: 'model-dependent' } as const;
const UNKNOWN = { affordance: 'unknown', model: 'unknown' } as const;

/**
 * The table. `Record<CapabilityProtocol, ProtocolCapability>` and the nested
 * `Record<CapabilityModality, CapabilityCell>` make the shape exhaustive at
 * compile time; there is no index signature or partial row.
 */
export const CAPABILITY_MATRIX: Readonly<Record<CapabilityProtocol, ProtocolCapability>> = {
  'openai-completions': {
    // Conservative app fallback for chat-completions requests.
    budget: { basis: 'app-limit', contextTokens: 131_072, maxOutputTokens: 16_384 },
    modalities: {
      text: {
        input: SUPPORTED,
        output: SUPPORTED,
        sources: ['openai-openapi'],
        note: 'Text content parts in, assistant text out.',
      },
      image: {
        input: SUPPORTED,
        output: UNSUPPORTED,
        sources: ['openai-openapi'],
        note: '`image_url` input parts (URL or base64); replies carry no image content part.',
      },
      audio: {
        input: SUPPORTED,
        output: CONDITIONAL,
        sources: ['openai-openapi'],
        note: '`input_audio` (wav/mp3) in; audio output only with `modalities: ["text","audio"]` on an audio-capable model.',
      },
      video: {
        input: UNSUPPORTED,
        output: UNSUPPORTED,
        sources: ['openai-openapi'],
        note: 'No video content part is defined for chat completions.',
      },
      file: {
        input: SUPPORTED,
        output: UNSUPPORTED,
        sources: ['openai-openapi'],
        note: '`file` part via `file_id` or `file_data`; document support stays model-dependent.',
      },
    },
  },
  'openai-responses': {
    // Conservative app fallback for Responses requests.
    budget: { basis: 'app-limit', contextTokens: 131_072, maxOutputTokens: 16_384 },
    modalities: {
      text: {
        input: SUPPORTED,
        output: SUPPORTED,
        sources: ['openai-openapi'],
        note: '`input_text` items in, `output_text` content out.',
      },
      image: {
        input: SUPPORTED,
        output: UNSUPPORTED,
        sources: ['openai-openapi'],
        note: '`InputImageContent` in; generated images are tool-call outputs, not message content.',
      },
      audio: {
        input: UNSUPPORTED,
        output: UNKNOWN,
        sources: ['openai-openapi'],
        note: 'The `/responses` content union is text/image/file; `InputAudio` appears only in eval items, and the defined `OutputAudio` schema is referenced by no response output union. Audio output is therefore unknown, not supported.',
      },
      video: {
        input: UNSUPPORTED,
        output: UNSUPPORTED,
        sources: ['openai-openapi'],
        note: 'No video content item or output type is defined.',
      },
      file: {
        input: SUPPORTED,
        output: UNSUPPORTED,
        sources: ['openai-openapi'],
        note: '`InputFileContent` via `file_id`, `file_data` or `file_url`; document support stays model-dependent.',
      },
    },
  },
  'anthropic-messages': {
    // Conservative app fallback for Messages requests.
    budget: { basis: 'app-limit', contextTokens: 200_000, maxOutputTokens: 16_384 },
    modalities: {
      text: {
        input: SUPPORTED,
        output: SUPPORTED,
        sources: ['anthropic-messages', 'anthropic-sdk'],
        note: '`text` content blocks in, `text` blocks out.',
      },
      image: {
        input: SUPPORTED,
        output: UNSUPPORTED,
        sources: ['anthropic-messages', 'anthropic-sdk'],
        note: '`image` block (base64, URL or file id); vision stays model-dependent.',
      },
      audio: {
        input: UNSUPPORTED,
        output: UNSUPPORTED,
        sources: ['anthropic-messages', 'anthropic-sdk'],
        note: 'The versioned content-block union defines no audio block in either direction.',
      },
      video: {
        input: UNSUPPORTED,
        output: UNSUPPORTED,
        sources: ['anthropic-messages', 'anthropic-sdk'],
        note: 'The versioned content-block union defines no video block in either direction.',
      },
      file: {
        input: SUPPORTED,
        output: UNSUPPORTED,
        sources: ['anthropic-messages', 'anthropic-sdk'],
        note: '`document` block (base64 PDF, URL PDF, plain text or file id); PDF support stays model-dependent.',
      },
    },
  },
};
