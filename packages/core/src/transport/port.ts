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

import type { ModelDocument, ProviderDocument, ThinkingLevel } from '../contracts/index.js';
import type { StreamEvent } from './events.js';

/** Ordered conversation messages. The system prompt is carried separately. */
export type TransportMessageRole = 'user' | 'assistant' | 'tool';

export interface TransportMessage {
  readonly role: TransportMessageRole;
  readonly content: string;
}

/** Resolved thinking request. Protocol-specific budgets stay in the adapter. */
export interface TransportThinking {
  readonly enabled: boolean;
  readonly level?: ThinkingLevel;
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
}

export interface StreamHandlers {
  /** Receives every normalized event in order, including the terminal one. */
  readonly onEvent: (event: StreamEvent) => void;
}

export interface StreamTransport {
  send(request: TransportRequest, handlers: StreamHandlers): Promise<void>;
}
