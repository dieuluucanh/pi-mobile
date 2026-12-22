/**
 * The `Test` use case (F2 Step 17).
 *
 * `Test` is exactly one explicit, user-triggered request through the selected
 * protocol with the selected model and the user-supplied secret. It composes:
 *
 * 1. the offline endpoint preflight (deny sends nothing);
 * 2. credential resolution from the injected secret source;
 * 3. one bounded streaming request through an injected check transport;
 * 4. the success rule: HTTP 200 plus either one valid SSE event or a clean
 *    stream end.
 *
 * It never persists a chat turn, never retries and never creates an abort
 * controller: the caller owns the `AbortSignal` (including cancellation) and
 * the injected transport owns the deadline, byte cap and event cap. Failures
 * are the secret-free `TransportError` codes from the transport port.
 */

import type { ModelDocument, ResolvedConfig } from '../contracts/index.js';
import { preflightProviderEndpoint } from '../endpoints/preflight.js';
import {
  resolveProviderCredentials,
  type ProviderCredentials,
  type SecretSource,
} from '../transport/credentials.js';
import { createTransportError, type TransportError } from '../transport/errors.js';
import type { TransportRequest } from '../transport/port.js';

/** Fixed, minimal prompt. It is not a user message and is never persisted. */
export const PROVIDER_TEST_PROMPT = 'ping' as const;

/** One output token is enough to prove the endpoint can stream an answer. */
export const PROVIDER_TEST_MAX_OUTPUT_TOKENS = 1 as const;

/** Stable correlation id; no randomness is read in core. */
export const PROVIDER_TEST_CORRELATION_ID = 'provider-test' as const;

/** One check request: the transport description plus resolved credentials. */
export interface ProviderCheckRequest {
  readonly request: TransportRequest;
  /** Header values are non-enumerable and only the transport reads them. */
  readonly credentials: ProviderCredentials;
}

/**
 * Bounded check outcome.
 *
 * `sseEvents` counts dispatched SSE events (an event without data does not
 * count). `cleanEnd` is true only when the stream ended without a transport
 * failure, abort or timeout. `terminalError` is a normalized stream error.
 */
export interface ProviderCheckSuccess {
  readonly ok: true;
  readonly status: number;
  readonly origin: string;
  readonly sseEvents: number;
  readonly terminalError: TransportError | null;
  readonly cleanEnd: boolean;
}

export type ProviderCheckOutcome =
  ProviderCheckSuccess | { readonly ok: false; readonly error: TransportError };

/**
 * The bounded transport used by Test and Probe.
 *
 * The storage implementation owns the HTTP request, deadline, byte/event caps
 * and streaming parse; core owns only this contract and the success rule.
 */
export interface ProviderCheckTransport {
  check(request: ProviderCheckRequest): Promise<ProviderCheckOutcome>;
}

export interface ProviderTestDependencies {
  /** Effective configuration; its provider record is the only endpoint source. */
  readonly config: ResolvedConfig;
  /** Selected model for the request. */
  readonly model: ModelDocument;
  readonly secretSource: SecretSource;
  readonly transport: ProviderCheckTransport;
  /** Caller-owned cancellation signal. */
  readonly signal: AbortSignal;
  /** Injected clock; core never reads a host clock. */
  readonly now: () => number;
}

export interface ProviderTestSuccess {
  readonly ok: true;
  readonly status: number;
  readonly origin: string;
  readonly latencyMs: number;
}

export interface ProviderTestFailure {
  readonly ok: false;
  readonly error: TransportError;
  readonly origin: string | null;
  readonly latencyMs: number;
}

export type ProviderTestResult = ProviderTestSuccess | ProviderTestFailure;

function failure(
  error: TransportError,
  origin: string | null,
  latencyMs: number,
): ProviderTestFailure {
  return { ok: false, error, origin, latencyMs };
}

/**
 * Run one explicit Test request.
 *
 * Exactly one request reaches the transport on every path that passes
 * preflight and credential resolution; a denied endpoint or a missing secret
 * sends nothing. There is no retry and no background request.
 */
export async function testProvider(
  dependencies: ProviderTestDependencies,
): Promise<ProviderTestResult> {
  const { config, model, secretSource, transport, signal, now } = dependencies;

  const preflight = preflightProviderEndpoint(config);
  if (!preflight.ok) {
    return failure(createTransportError('EndpointDenied'), null, 0);
  }
  const { endpoint } = preflight.value;
  if (endpoint.decision !== 'allow' || endpoint.origin === null) {
    return failure(createTransportError('EndpointDenied'), null, 0);
  }
  const origin = endpoint.origin;

  const provider = config.provider;
  if (provider === null) {
    return failure(createTransportError('EndpointDenied'), origin, 0);
  }

  const resolved = await resolveProviderCredentials(provider, secretSource);
  if (!resolved.ok) {
    return failure(resolved.error, origin, 0);
  }

  const request: TransportRequest = {
    provider,
    model,
    messages: [{ role: 'user', content: PROVIDER_TEST_PROMPT }],
    thinking: { enabled: false },
    maxOutputTokens: PROVIDER_TEST_MAX_OUTPUT_TOKENS,
    signal,
    correlationId: PROVIDER_TEST_CORRELATION_ID,
  };

  const started = now();
  let outcome: ProviderCheckOutcome;
  try {
    outcome = await transport.check({ request, credentials: resolved.credentials });
  } catch {
    // The transport contract reports failures as values; a thrown value is a
    // caller bug, and its message is never echoed.
    return failure(createTransportError('Network'), origin, Math.max(0, now() - started));
  }
  const latencyMs = Math.max(0, now() - started);

  if (!outcome.ok) {
    return failure(outcome.error, origin, latencyMs);
  }
  if (outcome.status !== 200) {
    return failure(createTransportError('HttpStatus', outcome.status), origin, latencyMs);
  }
  if (outcome.terminalError !== null) {
    return failure(outcome.terminalError, origin, latencyMs);
  }
  if (outcome.sseEvents === 0 && !outcome.cleanEnd) {
    return failure(createTransportError('MalformedStream'), origin, latencyMs);
  }

  return { ok: true, status: outcome.status, origin, latencyMs };
}
