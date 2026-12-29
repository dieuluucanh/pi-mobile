/**
 * The portable streaming transport port.
 *
 * Core owns the contract only: request shape, normalized events and typed
 * failures. A platform adapter (storage's confined transport) implements
 * `StreamTransport`; core never opens a connection, reads a clock or
 * constructs an abort controller.
 *
 * `send` resolves once a terminal `stop` or `error` event has been delivered.
 * Transport failures are reported as an `error` event rather than a rejected
 * promise, so every caller handles them the same way. Rejection is reserved
 * for a caller bug (for example a handler that throws).
 */

import type { PortableAttachmentReference } from '../attachments/types.js';
import type { ModelDocument, ProviderDocument, ThinkingLevel } from '../contracts/index.js';
import type { WebSearchTransportConfig } from '../skills/web-search.js';
import type { StreamEvent } from './events.js';

/** Ordered conversation messages. The system prompt is carried separately. */
export type TransportMessageRole = 'user' | 'assistant' | 'tool';

/** Validated attachment bytes resolved at Send for one portable reference. */
export interface TransportAttachment {
  readonly reference: PortableAttachmentReference;
  readonly bytes: Uint8Array;
}

/** One ordered, validated typed content part. */
export type TransportContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly attachment: TransportAttachment }
  | { readonly type: 'file'; readonly attachment: TransportAttachment };

/**
 * Text-only messages keep their string form for byte-compatible request
 * bodies and old payloads; messages carrying files use ordered typed parts.
 */
export type TransportMessageContent = string | readonly TransportContentPart[];

export interface TransportMessage {
  readonly role: TransportMessageRole;
  readonly content: TransportMessageContent;
}

/** Resolved thinking request. Protocol-specific budgets stay in the adapter. */
export interface TransportThinking {
  readonly enabled: boolean;
  readonly level?: ThinkingLevel;
  /** Explicit provider-native Off/Default distinction when needed by an encoder. */
  readonly mode?: 'provider-default' | 'off' | 'enabled';
  readonly native?: string;
  /** True when a saved selection was not offered by the selected model. */
  readonly invalid?: boolean;
}

export interface TransportRequest {
  /** Effective provider document: endpoint, protocol and reference slots. */
  readonly provider: ProviderDocument;
  /** Effective model document for this turn. */
  readonly model: ModelDocument;
  /** Ordered conversation messages, oldest first. */
  readonly messages: readonly TransportMessage[];
  /** Optional system prompt, kept out of `messages`. */
  readonly systemPrompt?: string;
  /** Resolved thinking request; `{ enabled: false }` when off. */
  readonly thinking: TransportThinking;
  /** Upper bound for generated tokens. */
  readonly maxOutputTokens: number;
  /** Caller-owned abort signal; the transport never creates one. */
  readonly signal: AbortSignal;
  /** Opaque caller-assigned id used to correlate logs and events. */
  readonly correlationId: string;
  /**
   * Present only after the dedicated per-turn resolver approved the one
   * reviewed provider-hosted web-search skill for this turn. Absent keeps
   * the request body byte-compatible and emits no search tool.
   */
  readonly search?: WebSearchTransportConfig;
}

export interface StreamHandlers {
  /** Receives every normalized event in order, including the terminal one. */
  readonly onEvent: (event: StreamEvent) => void;
}

export interface StreamTransport {
  send(request: TransportRequest, handlers: StreamHandlers): Promise<void>;
}
