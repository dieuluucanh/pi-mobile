/**
 * Streaming chat logic shared by both shells (F2 Step 27).
 *
 * Everything here is pure: the transcript reducer owns the visible state
 * (message list, streaming text, partial/stop state, retry availability and
 * whether Send is disabled) and the message helpers turn a Pi payload into
 * transport messages. The one target/readiness decision lives in
 * `readiness.ts` and is re-exported here so every consumer (creation,
 * incognito, picker, destination, memory preview, Retry and Send) consults the
 * same resolver. The shells only render this state, call the transport and
 * persist the one assistant entry the step-9 accumulator produced.
 *
 * No clock, no I/O and no host global is read. `TransportError` is already
 * secret-free by construction; this module only maps its stable code to a
 * catalog key, never to the provider's text.
 */

import {
  attachmentKindForFormat,
  parsePiMessageContent,
  verifyAttachmentBytes,
  type ParsedAttachmentIssue,
  type TypedMessagePart,
} from '../attachments/parts.js';
import type { AttachmentRejectionCode, PortableAttachmentReference } from '../attachments/types.js';
import type { MessageKey } from '../i18n/messages.js';
import type { PiMessage, PiMessageEntry } from '../pi/shapes.js';
import type { SessionPayload } from '../session/payload.js';
import type { TransportError } from '../transport/errors.js';
import type { StreamEvent, StreamStopReason } from '../transport/events.js';
import {
  readAssistantCitations,
  type WebSearchSourceAnnotation,
  type WebSearchStreamStatus,
} from '../skills/index.js';
import type {
  TransportContentPart,
  TransportMessage,
  TransportMessageContent,
} from '../transport/port.js';
import type { TurnResult } from '../transport/turn.js';

// The shared target/readiness resolver (family-chat task 1.1). Re-exported so
// the long-standing `./transcript.js` import surface keeps working while the
// decision itself exists exactly once.
export {
  chatReadinessNoticeKey,
  resolveChatReadiness,
  resolveChatTarget,
  type ChatCredentialState,
  type ChatReadiness,
  type ChatReadinessBlocked,
  type ChatReadinessNeedsProvider,
  type ChatReadinessReady,
  type ChatReadinessReconnect,
  type ChatSecretProbe,
  type ChatSelectionProvenance,
  type ChatTarget,
  type ChatTargetRefusal,
  type ChatTargetResult,
  type ResolveChatReadinessInput,
  type ResolveChatTargetInput,
} from './readiness.js';

/** One rendered transcript entry. */
export interface TranscriptMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'tool';
  readonly text: string;
  /** Ordered text/attachment parts from the payload (unknown blocks inert). */
  readonly parts: readonly TypedMessagePart[];
  /** Validated metadata-only attachment references carried by this message. */
  readonly attachments: readonly PortableAttachmentReference[];
  /** Invalid/newer attachment blocks that were refused closed. */
  readonly attachmentIssues: readonly ParsedAttachmentIssue[];
  /** Validated persisted source citations for this assistant message. */
  readonly citations: readonly WebSearchSourceAnnotation[];
  /** True for an assistant entry the accumulator saved as a partial reply. */
  readonly partial: boolean;
}

/** What the transcript is doing right now. */
export type TranscriptPhase = 'idle' | 'streaming' | 'completed' | 'stopped' | 'error';

/** Visible, immutable transcript state. */
export interface TranscriptState {
  readonly messages: readonly TranscriptMessage[];
  /** Assistant text received in this turn; empty before the first delta. */
  readonly streamingText: string;
  /** Assistant reasoning received in this turn. */
  readonly streamingThinking: string;
  readonly phase: TranscriptPhase;
  /** Typed, secret-free failure of this turn, or `null`. */
  readonly error: TransportError | null;
  readonly stopReason: StreamStopReason | null;
  /** True when the saved assistant entry is a partial reply. */
  readonly partial: boolean;
  /** Offered only when the finished turn persisted no assistant bytes. */
  readonly retryAvailable: boolean;
  /** Current composer text; the reducer decides whether Send is enabled. */
  readonly draft: string;
  /** True when an effective provider/model/thinking target is resolved. */
  readonly targetReady: boolean;
  /** Truthful web-search state for the current/previous turn, or `null`. */
  readonly searchStatus: WebSearchStreamStatus | null;
  /** Distinct provider web-search/tool calls observed in this turn (0..5). */
  readonly searchToolCalls: number;
  /** Validated source annotations returned in this turn (ephemeral). */
  readonly sourceAnnotations: readonly WebSearchSourceAnnotation[];
}

/** Actions the shells dispatch. All transitions are pure. */
export type TranscriptAction =
  | { readonly type: 'seed'; readonly messages: readonly TranscriptMessage[] }
  | { readonly type: 'target'; readonly ready: boolean }
  | { readonly type: 'draft'; readonly text: string }
  | { readonly type: 'begin' }
  | { readonly type: 'event'; readonly event: StreamEvent }
  | { readonly type: 'finish'; readonly result: TurnResult }
  | { readonly type: 'fail'; readonly error: TransportError; readonly retryAvailable?: boolean }
  | { readonly type: 'reset' };

export interface TranscriptInit {
  readonly messages?: readonly TranscriptMessage[];
  readonly draft?: string;
  readonly targetReady?: boolean;
}

/** The initial state: nothing sent, nothing streaming. */
export function createTranscriptState(init: TranscriptInit = {}): TranscriptState {
  return Object.freeze({
    messages: Object.freeze([...(init.messages ?? [])]),
    streamingText: '',
    streamingThinking: '',
    phase: 'idle' as const,
    error: null,
    stopReason: null,
    partial: false,
    retryAvailable: false,
    draft: init.draft ?? '',
    targetReady: init.targetReady ?? false,
    searchStatus: null,
    searchToolCalls: 0,
    sourceAnnotations: Object.freeze([]),
  });
}

/** Send is enabled only with a target, a non-blank draft and no active turn. */
export function canSend(state: TranscriptState): boolean {
  return state.phase !== 'streaming' && state.targetReady && state.draft.trim().length > 0;
}

/** Stop is offered only while a turn is active. */
export function canStop(state: TranscriptState): boolean {
  return state.phase === 'streaming';
}

function appendDelta(previous: string, delta: string): string {
  return delta.length === 0 ? previous : previous + delta;
}

/** Apply one action without mutating the previous state. */
export function transcriptReducer(
  state: TranscriptState,
  action: TranscriptAction,
): TranscriptState {
  switch (action.type) {
    case 'seed':
      return Object.freeze({ ...state, messages: Object.freeze([...action.messages]) });
    case 'target':
      return Object.freeze({ ...state, targetReady: action.ready });
    case 'draft':
      return Object.freeze({ ...state, draft: action.text });
    case 'begin':
      return Object.freeze({
        ...state,
        streamingText: '',
        streamingThinking: '',
        phase: 'streaming' as const,
        error: null,
        stopReason: null,
        partial: false,
        retryAvailable: false,
        searchStatus: null,
        searchToolCalls: 0,
        sourceAnnotations: Object.freeze([]),
      });
    case 'event': {
      if (state.phase !== 'streaming') {
        return state;
      }
      const event = action.event;
      if (event.type === 'text-delta') {
        return Object.freeze({
          ...state,
          streamingText: appendDelta(state.streamingText, event.text),
        });
      }
      if (event.type === 'thinking-delta') {
        return Object.freeze({
          ...state,
          streamingThinking: appendDelta(state.streamingThinking, event.thinking),
        });
      }
      if (event.type === 'search-call') {
        return Object.freeze({
          ...state,
          searchToolCalls: Math.min(5, state.searchToolCalls + 1),
        });
      }
      if (event.type === 'search-status') {
        return Object.freeze({ ...state, searchStatus: event.status });
      }
      if (event.type === 'source-annotation') {
        const key = (annotation: WebSearchSourceAnnotation): string =>
          `${annotation.url}\u0000${annotation.title}\u0000${String(annotation.startIndex)}\u0000${String(annotation.endIndex)}`;
        if (
          state.sourceAnnotations.length >= 64 ||
          state.sourceAnnotations.some((item) => key(item) === key(event.annotation))
        ) {
          return state;
        }
        return Object.freeze({
          ...state,
          sourceAnnotations: Object.freeze([...state.sourceAnnotations, event.annotation]),
        });
      }
      if (event.type === 'stop') {
        return Object.freeze({ ...state, stopReason: event.reason });
      }
      if (event.type === 'error') {
        return Object.freeze({ ...state, error: event.error, stopReason: 'error' as const });
      }
      return state;
    }
    case 'finish': {
      const { result } = action;
      const phase: TranscriptPhase =
        result.stopReason === 'aborted'
          ? 'stopped'
          : result.stopReason === 'error' || result.error !== null
            ? 'error'
            : 'completed';
      const searchStatus =
        state.searchStatus !== 'searching'
          ? state.searchStatus
          : phase === 'stopped'
            ? 'stopped'
            : phase === 'error'
              ? 'unavailable'
              : state.sourceAnnotations.length > 0
                ? null
                : state.searchToolCalls > 0
                  ? 'no-sources'
                  : null;
      return Object.freeze({
        ...state,
        phase,
        error: result.error,
        stopReason: result.stopReason,
        partial: result.persistence === 'partial',
        retryAvailable: result.retryEligible,
        searchStatus,
      });
    }
    case 'fail':
      return Object.freeze({
        ...state,
        phase: 'error' as const,
        error: action.error,
        stopReason: 'error' as const,
        partial: false,
        retryAvailable: action.retryAvailable ?? state.targetReady,
        searchStatus: state.searchStatus === 'searching' ? 'unavailable' : state.searchStatus,
      });
    case 'reset':
      return createTranscriptState({ targetReady: state.targetReady });
    default: {
      const unreachable: never = action;
      throw new Error(`Unknown transcript action: ${String(unreachable)}`);
    }
  }
}

/** The text of one Pi content value, ignoring non-text blocks. */
export function piContentText(content: PiMessage['content']): string {
  if (typeof content === 'string') {
    return content;
  }
  const parts: string[] = [];
  for (const block of content) {
    const text: unknown = (block as { readonly text?: unknown }).text;
    if (typeof text === 'string') {
      parts.push(text);
    }
  }
  return parts.join('\n');
}

interface DecodedEntry {
  readonly id: string;
  readonly role: PiMessage['role'];
  readonly text: string;
  readonly parts: readonly TypedMessagePart[];
  readonly references: readonly PortableAttachmentReference[];
  readonly issues: readonly ParsedAttachmentIssue[];
  readonly citations: readonly WebSearchSourceAnnotation[];
  readonly stopReason: string | undefined;
}

function decodedEntries(payload: SessionPayload): readonly DecodedEntry[] {
  const entries: DecodedEntry[] = [];
  for (const entry of payload.entries) {
    if (entry.kind !== 'known' || entry.type !== 'message') {
      continue;
    }
    // SAFETY: the codec guarantees a known entry's `value` matches its `type`
    // discriminator; the public entry union does not encode that correlation.
    const value = entry.value as PiMessageEntry;
    const rawStopReason: unknown = value.message['stopReason'];
    const parsed = parsePiMessageContent(value.message.content);
    entries.push({
      id: value.id,
      role: value.message.role,
      text: parsed.text,
      parts: parsed.parts,
      references: parsed.references,
      issues: parsed.issues,
      citations:
        value.message.role === 'assistant'
          ? readAssistantCitations(
              value.message as unknown as Record<string, unknown>,
              parsed.text.length,
            )
          : Object.freeze([]),
      stopReason: typeof rawStopReason === 'string' ? rawStopReason : undefined,
    });
  }
  return entries;
}

function transportRole(role: PiMessage['role']): 'user' | 'assistant' | 'tool' | null {
  switch (role) {
    case 'user':
      return 'user';
    case 'assistant':
      return 'assistant';
    case 'toolResult':
      return 'tool';
    default:
      return null;
  }
}

/** Non-system entries for the transcript, in payload order. */
export function transcriptMessages(payload: SessionPayload): readonly TranscriptMessage[] {
  const messages: TranscriptMessage[] = [];
  for (const entry of decodedEntries(payload)) {
    const role = transportRole(entry.role);
    if (role === null) {
      continue;
    }
    messages.push({
      id: entry.id,
      role,
      text: entry.text,
      parts: entry.parts,
      attachments: entry.references,
      attachmentIssues: entry.issues,
      citations: entry.citations,
      partial:
        role === 'assistant' && (entry.stopReason === 'aborted' || entry.stopReason === 'error'),
    });
  }
  return messages;
}

/** The stored system prompt snapshot, or `undefined` when the payload has none. */
export function payloadSystemPrompt(payload: SessionPayload): string | undefined {
  for (const entry of decodedEntries(payload)) {
    if (entry.role === 'system') {
      return entry.text;
    }
  }
  return undefined;
}

/** One historical attachment reference and the payload entry that carries it. */
export interface PayloadAttachmentReference {
  readonly messageId: string;
  readonly role: 'user' | 'assistant' | 'tool';
  readonly reference: PortableAttachmentReference;
}

/** All validated attachment references in payload order. */
export function payloadAttachmentReferences(
  payload: SessionPayload,
): readonly PayloadAttachmentReference[] {
  const references: PayloadAttachmentReference[] = [];
  for (const entry of decodedEntries(payload)) {
    const role = transportRole(entry.role);
    if (role === null) {
      continue;
    }
    for (const reference of entry.references) {
      references.push({ messageId: entry.id, role, reference });
    }
  }
  return references;
}

/** How Send resolved one payload attachment reference. */
export type TransportAttachmentResolution =
  | { readonly kind: 'resolved'; readonly bytes: Uint8Array }
  | { readonly kind: 'skip' }
  | { readonly kind: 'blocked'; readonly code: AttachmentRejectionCode };

export type BuildTransportMessagesResult =
  | { readonly ok: true; readonly messages: readonly TransportMessage[] }
  | {
      readonly ok: false;
      readonly code: AttachmentRejectionCode;
      readonly attachmentId?: string;
      readonly filename?: string;
    };

/**
 * Build ordered transport messages from a payload and Send-time attachment
 * resolutions. Text-only messages remain strings (byte-compatible history);
 * messages with attachments become ordered validated typed parts. Any
 * unresolved, blocked, malformed or non-user attachment fails closed before a
 * request can be prepared.
 */
export function buildTransportMessages(
  payload: SessionPayload,
  resolutions: ReadonlyMap<string, TransportAttachmentResolution> = new Map(),
): BuildTransportMessagesResult {
  const messages: TransportMessage[] = [];
  for (const entry of decodedEntries(payload)) {
    const role = transportRole(entry.role);
    if (role === null) {
      continue;
    }
    if (entry.issues.length > 0) {
      return { ok: false, code: 'invalid-reference' };
    }
    const hasAttachments = entry.references.length > 0;
    if (!hasAttachments) {
      messages.push({ role, content: entry.text });
      continue;
    }
    if (role !== 'user') {
      return { ok: false, code: 'invalid-reference' };
    }
    const parts: TransportContentPart[] = [];
    let included = 0;
    for (const part of entry.parts) {
      if (part.type === 'text') {
        if (part.text.length > 0) {
          parts.push({ type: 'text', text: part.text });
        }
        continue;
      }
      const reference = part.reference;
      const resolution = resolutions.get(reference.attachmentId);
      if (resolution === undefined) {
        return {
          ok: false,
          code: 'missing-file',
          attachmentId: reference.attachmentId,
          filename: reference.filename,
        };
      }
      if (resolution.kind === 'skip') {
        continue;
      }
      if (resolution.kind === 'blocked') {
        return {
          ok: false,
          code: resolution.code,
          attachmentId: reference.attachmentId,
          filename: reference.filename,
        };
      }
      const failure = verifyAttachmentBytes(reference, resolution.bytes);
      if (failure !== null) {
        return {
          ok: false,
          code: failure,
          attachmentId: reference.attachmentId,
          filename: reference.filename,
        };
      }
      const kind = attachmentKindForFormat(reference.format);
      parts.push({
        type: kind,
        attachment: { reference, bytes: resolution.bytes },
      });
      included += 1;
    }
    const content: TransportMessageContent = included === 0 ? entry.text : parts;
    messages.push({ role, content });
  }
  return { ok: true, messages };
}

/**
 * Ordered conversation messages for the transport (system is separate).
 *
 * Kept for text-only callers and compatibility: an attachment-carrying
 * payload must go through `buildTransportMessages` with resolved bytes so an
 * attachment is never silently flattened away.
 */
export function transportMessages(payload: SessionPayload): readonly TransportMessage[] {
  const built = buildTransportMessages(payload);
  if (!built.ok) {
    throw new RangeError('Attachment-carrying payload needs Send-time resolution.');
  }
  return built.messages;
}

/** Catalog key for one typed transport failure. */
export function transportErrorKey(error: TransportError): MessageKey {
  switch (error.code) {
    case 'EndpointDenied':
      return 'chat.errorEndpointDenied';
    case 'PeerUnverifiable':
      return 'chat.errorPeerUnverifiable';
    case 'RedirectRefused':
      return 'chat.errorRedirectRefused';
    case 'MixedContent':
      return 'chat.errorMixedContent';
    case 'PlatformBlocked':
      return 'chat.errorPlatformBlocked';
    case 'Timeout':
      return 'chat.errorTimeout';
    case 'Aborted':
      return 'chat.stopped';
    case 'HttpStatus':
      return 'chat.errorHttpStatus';
    case 'MalformedStream':
      return 'chat.errorMalformedStream';
    case 'ResponseTooLarge':
      return 'chat.errorResponseTooLarge';
    case 'RequestTooLarge':
      return 'chat.errorRequestTooLarge';
    case 'InvalidRequest':
      return 'chat.errorInvalidRequest';
    case 'Network':
      return 'chat.errorNetwork';
    case 'MissingSecret':
      return 'chat.errorMissingSecret';
    case 'UnsupportedProtocol':
      return 'chat.errorUnsupportedProtocol';
    case 'StreamingUnsupported':
      return 'chat.errorStreamingUnsupported';
    default: {
      const exhaustive: never = error;
      throw new Error(`unknown transport error: ${String(exhaustive)}`);
    }
  }
}
