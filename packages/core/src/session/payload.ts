import {
  decodePiSession,
  encodePiSession,
  PI_SESSION_VERSION,
  type PiKnownEntry,
  type PiMessage,
  type PiMessageEntry,
  type PiSessionCodecOptions,
  type PiSessionDocument,
  type PiSessionHeader,
  type PiSessionResult,
} from '../pi/index.js';

/**
 * F1 portable session payload wrapper over the single Pi v3 JSONL codec.
 *
 * A payload is an ordinary `PiSessionDocument`: one v3 header plus ordered
 * entries. This module only derives deterministic Pi identity fields and
 * delegates every byte of encoding/decoding to `../pi`; it never parses or
 * serializes JSONL itself. It reads no wall clock and performs no I/O.
 */

/** Stable cwd prefix for a session owned by one workspace. */
export const SESSION_WORKSPACE_CWD_PREFIX = 'pi-mobile://workspace/';

/** Maximum title length in UTF-16 code units, including any ellipsis. */
export const SESSION_TITLE_MAX_LENGTH = 80;

/** Title reported when the payload has no usable user message. */
export const SESSION_TITLE_FALLBACK = 'Untitled session';

/** Caller-supplied instant: an ISO string or a `Date`; never the wall clock. */
export type SessionTimestamp = Date | string;

/** The document shape produced and consumed by this module. */
export type SessionPayload = PiSessionDocument;

export interface CreateSessionPayloadInput {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly createdAt: SessionTimestamp;
}

export interface AppendMessageInput {
  readonly role: PiMessage['role'];
  readonly text: string;
  readonly now: SessionTimestamp;
}

/** Provider/model identity of an assistant entry; every field is caller-supplied. */
export interface AssistantMessageModel {
  readonly provider: string;
  readonly model: string;
  readonly api?: string;
}

/**
 * Usage carried by an assistant entry. Fields are copied only when the caller
 * supplied them; nothing is derived and `totalTokens` is never invented.
 */
export interface AssistantMessageUsage {
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
  readonly totalTokens?: number;
  readonly cost?: Readonly<Record<string, number>>;
}

export interface AppendAssistantMessageInput {
  readonly text: string;
  readonly thinking?: string;
  readonly usage?: AssistantMessageUsage;
  /** `'stop'`, `'aborted'`, `'error'` or a normalized protocol reason. */
  readonly stopReason?: string;
  readonly model?: AssistantMessageModel;
  readonly responseModel?: string;
  readonly now: SessionTimestamp;
}

function toIsoTimestamp(value: SessionTimestamp): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError('session timestamp is not a valid instant');
  }
  return date.toISOString();
}

function messageEntries(document: PiSessionDocument): readonly PiKnownEntry[] {
  return document.entries.filter(
    (entry): entry is PiKnownEntry => entry.kind === 'known' && entry.type === 'message',
  );
}

/**
 * Start an empty payload. The header id is the session record id and the cwd
 * is the workspace-scoped Pi cwd; the timestamp comes only from `createdAt`.
 */
export function createSessionPayload(input: CreateSessionPayloadInput): SessionPayload {
  const header: PiSessionHeader = {
    type: 'session',
    version: PI_SESSION_VERSION,
    id: input.sessionId,
    timestamp: toIsoTimestamp(input.createdAt),
    cwd: `${SESSION_WORKSPACE_CWD_PREFIX}${input.workspaceId}`,
  };
  return { header, entries: [] };
}

/**
 * Append one known message entry with deterministic identity.
 *
 * The ordinal is 1-based over the known message entries already present, so
 * the id is `<header id>#<ordinal>` and the parent is the previous known
 * message id (or `null`). Both timestamps derive from `now`; no clock is read.
 * The input document is never mutated.
 */
export function appendMessage(document: SessionPayload, input: AppendMessageInput): SessionPayload {
  const previousMessages = messageEntries(document);
  const ordinal = previousMessages.length + 1;
  const id = `${document.header.id}#${ordinal}`;
  const previous = previousMessages.at(-1);
  const parentId = previous === undefined ? null : previous.value.id;
  const timestamp = toIsoTimestamp(input.now);

  const entry: PiKnownEntry = {
    kind: 'known',
    type: 'message',
    value: {
      type: 'message',
      id,
      parentId,
      timestamp,
      message: {
        role: input.role,
        content: input.text,
        timestamp: Date.parse(timestamp),
      },
    },
  };

  return { header: document.header, entries: [...document.entries, entry] };
}

function compactUsage(usage: AssistantMessageUsage): Record<string, unknown> {
  const compact: Record<string, unknown> = {};
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'] as const) {
    const value = usage[key];
    if (value !== undefined) {
      compact[key] = value;
    }
  }
  if (usage.cost !== undefined) {
    compact['cost'] = { ...usage.cost };
  }
  return compact;
}

/**
 * Append exactly one known assistant message entry.
 *
 * Identity follows `appendMessage`: the ordinal is 1-based over the known
 * message entries already present, the id is `<header id>#<ordinal>`, the
 * parent is the previous known message id (or `null`) and both timestamps
 * derive from `now`. The content is ordered thinking (only when non-empty)
 * then text, matching the assistant entries in `fixtures/pi/session.jsonl`.
 * Optional fields are written only when supplied, so no provider, usage or
 * stop reason is fabricated. The input document is never mutated.
 */
export function appendAssistantMessage(
  document: SessionPayload,
  input: AppendAssistantMessageInput,
): SessionPayload {
  const previousMessages = messageEntries(document);
  const ordinal = previousMessages.length + 1;
  const id = `${document.header.id}#${ordinal}`;
  const previous = previousMessages.at(-1);
  const parentId = previous === undefined ? null : previous.value.id;
  const timestamp = toIsoTimestamp(input.now);

  const content: Array<{ type: string } & Record<string, unknown>> = [];
  if (input.thinking !== undefined && input.thinking.length > 0) {
    content.push({ type: 'thinking', thinking: input.thinking });
  }
  content.push({ type: 'text', text: input.text });

  const modelFields =
    input.model === undefined
      ? {}
      : {
          ...(input.model.api === undefined ? {} : { api: input.model.api }),
          provider: input.model.provider,
          model: input.model.model,
        };

  const message: PiMessage = {
    role: 'assistant',
    content,
    ...modelFields,
    ...(input.responseModel === undefined ? {} : { responseModel: input.responseModel }),
    ...(input.usage === undefined ? {} : { usage: compactUsage(input.usage) }),
    ...(input.stopReason === undefined ? {} : { stopReason: input.stopReason }),
    timestamp: Date.parse(timestamp),
  };

  const entry: PiKnownEntry = {
    kind: 'known',
    type: 'message',
    value: {
      type: 'message',
      id,
      parentId,
      timestamp,
      message,
    },
  };

  return { header: document.header, entries: [...document.entries, entry] };
}

/** Encode through the one Pi codec; there is no second JSONL writer. */
export function encodeSessionPayload(
  document: SessionPayload,
  options: PiSessionCodecOptions = {},
): PiSessionResult<string> {
  return encodePiSession(document, options);
}

/** Decode through the one Pi codec; there is no second JSONL parser. */
export function decodeSessionPayload(
  input: unknown,
  options: PiSessionCodecOptions = {},
): PiSessionResult<SessionPayload> {
  return decodePiSession(input, options);
}

function messageText(message: PiMessage): string {
  if (typeof message.content === 'string') {
    return message.content;
  }
  const parts: string[] = [];
  for (const block of message.content) {
    if (block.type !== 'text') {
      continue;
    }
    const text = (block as { readonly text?: unknown }).text;
    if (typeof text === 'string') {
      parts.push(text);
    }
  }
  return parts.join(' ');
}

function boundTitle(text: string): string {
  const normalized = text.replace(/\s+/gu, ' ').trim();
  if (normalized.length === 0) {
    return SESSION_TITLE_FALLBACK;
  }
  if (normalized.length <= SESSION_TITLE_MAX_LENGTH) {
    return normalized;
  }
  let end = SESSION_TITLE_MAX_LENGTH - 1;
  // Never split a surrogate pair at the bound.
  const last = normalized.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  return `${normalized.slice(0, end)}…`;
}

/**
 * Bounded title from the first user message, or the documented fallback when
 * there is no user message or its text is empty.
 */
export function sessionTitle(document: Pick<SessionPayload, 'entries'>): string {
  for (const entry of document.entries) {
    if (entry.kind !== 'known' || entry.type !== 'message') {
      continue;
    }
    const message = (entry.value as PiMessageEntry).message;
    if (message.role !== 'user') {
      continue;
    }
    return boundTitle(messageText(message));
  }
  return SESSION_TITLE_FALLBACK;
}
