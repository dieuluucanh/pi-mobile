import {
  parseSessionMetadataDocument,
  SESSION_METADATA_VERSION,
  type ContractResult,
  type SessionAssistantIdentity,
  type SessionMetadata,
  type ThinkingConfig,
} from '../contracts/index.js';

import {
  decodePiSession,
  encodeAssistantCitationsMetadata,
  encodePiMessageContent,
  encodePiSession,
  PI_ASSISTANT_CITATIONS_KEY,
  PI_SESSION_VERSION,
  type PiKnownEntry,
  type PiMessage,
  type PiMessageEntry,
  type PiModelChangeEntry,
  type PiSessionCodecOptions,
  type PiSessionDocument,
  type PiSessionHeader,
  type PiSessionResult,
  type PiThinkingLevelChangeEntry,
  type PortableAttachmentReference,
  type WebSearchSourceAnnotation,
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

/** Reserved Pi-header field carrying product-owned session metadata. */
export const SESSION_METADATA_HEADER_KEY = 'piMobile' as const;

/** Identity stored when the active prompt is a custom or edited prompt. */
export const SESSION_ASSISTANT_CUSTOM_ID = 'custom' as const;

const SESSION_ASSISTANT_CUSTOM_VERSION = 1 as const;

const CUSTOM_ASSISTANT_IDENTITY: SessionAssistantIdentity = Object.freeze({
  id: SESSION_ASSISTANT_CUSTOM_ID,
  version: SESSION_ASSISTANT_CUSTOM_VERSION,
});

/** Frozen v1 identity labels; prompt edits or translations cannot relabel them. */
const ASSISTANT_LABELS: Readonly<Record<string, Readonly<Record<number, string>>>> = Object.freeze({
  general: Object.freeze({ 1: 'General' }),
  researcher: Object.freeze({ 1: 'Researcher' }),
  'personal-assistant': Object.freeze({ 1: 'Personal assistant' }),
});

interface LegacyAssistantPrompt {
  readonly prompt: string;
  readonly identity: SessionAssistantIdentity;
}

/**
 * Frozen exact-match mapping for pre-existing payloads that carry no
 * `piMobile` metadata. The prompt literals are pinned here on purpose: they
 * do not follow later catalog edits or translations. Anything not an exact
 * match stays `Custom`.
 */
const FROZEN_LEGACY_ASSISTANT_PROMPTS: readonly LegacyAssistantPrompt[] = Object.freeze([
  {
    prompt:
      'You are a helpful, direct assistant. Answer the question that was asked, ' +
      'state uncertainty plainly, and do not invent facts, sources or capabilities.',
    identity: Object.freeze({ id: 'general', version: 1 }),
  },
  {
    prompt:
      'You are a careful research assistant. Separate what is established from what is ' +
      'inferred, cite the evidence you were given, and say explicitly when a claim is ' +
      'unverified instead of guessing.',
    identity: Object.freeze({ id: 'researcher', version: 1 }),
  },
  {
    prompt:
      'You are a practical personal assistant. Help with everyday planning, writing and ' +
      'organization, keep answers concise, and ask only for details you genuinely need ' +
      'before acting.',
    identity: Object.freeze({ id: 'personal-assistant', version: 1 }),
  },
]);

/** Caller-supplied instant: an ISO string or a `Date`; never the wall clock. */
export type SessionTimestamp = Date | string;

/** The document shape produced and consumed by this module. */
export type SessionPayload = PiSessionDocument;

export interface CreateSessionPayloadInput {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly createdAt: SessionTimestamp;
  /** When supplied, records product session metadata for the active assistant. */
  readonly assistant?: SessionAssistantIdentity;
}

export interface AppendMessageInput {
  readonly role: PiMessage['role'];
  readonly text: string;
  readonly now: SessionTimestamp;
  /** Marks the entry as trusted local injected context (not authored by the user). */
  readonly context?: boolean;
  /**
   * Versioned metadata-only attachment references for this message. They are
   * encoded as portable Pi content blocks; blobs never enter JSONL.
   */
  readonly attachments?: readonly PortableAttachmentReference[];
}

export type SessionTitleSource = Pick<SessionPayload, 'entries'> & {
  readonly header?: PiSessionHeader;
};

export type SessionDocumentSource = Pick<SessionPayload, 'entries'> & {
  readonly header?: PiSessionHeader;
};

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
  /**
   * Validated source annotations bound to the assistant text. Stored only as
   * strict versioned metadata when non-empty and valid; omitted otherwise so
   * uncited messages stay byte-identical.
   */
  readonly citations?: readonly WebSearchSourceAnnotation[];
}

export interface AppendModelChangeInput {
  readonly provider: string;
  readonly modelId: string;
  readonly now: SessionTimestamp;
}

export interface AppendThinkingLevelChangeInput {
  /** Pi `thinkingLevel` token: a native choice id, `off`/`none`, or `default`. */
  readonly thinkingLevel: string;
  readonly now: SessionTimestamp;
}

/** Latest session-level model/thinking entries recovered from one payload. */
export interface SessionModelSelection {
  readonly model: { readonly provider: string; readonly model: string } | null;
  readonly thinking: ThinkingConfig | null;
  readonly modelChanged: boolean;
  readonly thinkingChanged: boolean;
}

function toIsoTimestamp(value: SessionTimestamp): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError('session timestamp is not a valid instant');
  }
  return date.toISOString();
}

function attachSessionMetadata(
  header: PiSessionHeader,
  metadata: SessionMetadata,
): PiSessionHeader {
  return { ...header, [SESSION_METADATA_HEADER_KEY]: metadata };
}

/**
 * Read the product session metadata from a Pi header.
 *
 * Absent metadata is a valid legacy payload (`ok: true, value: null`). A
 * present field is parsed by the closed contract parser, so a newer schema
 * version or unknown field is refused instead of guessed at.
 */
export function readSessionMetadata(
  document: Pick<SessionPayload, 'header'>,
): ContractResult<SessionMetadata | null> {
  const header = document.header as unknown as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(header, SESSION_METADATA_HEADER_KEY)) {
    return { ok: true, value: null };
  }
  const descriptor = Object.getOwnPropertyDescriptor(header, SESSION_METADATA_HEADER_KEY);
  const raw = descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined;
  return parseSessionMetadataDocument(raw);
}

/** Trusted local context entry ids recorded with this payload, if any. */
export function sessionContextEntryIds(document: SessionDocumentSource): readonly string[] {
  if (document.header === undefined) {
    return [];
  }
  const metadata = readSessionMetadata({ header: document.header });
  if (!metadata.ok || metadata.value === null) {
    return [];
  }
  return metadata.value.contextEntryIds;
}

function contextEntryIdSet(document: SessionDocumentSource): ReadonlySet<string> {
  return new Set(sessionContextEntryIds(document));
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
  let header: PiSessionHeader = {
    type: 'session',
    version: PI_SESSION_VERSION,
    id: input.sessionId,
    timestamp: toIsoTimestamp(input.createdAt),
    cwd: `${SESSION_WORKSPACE_CWD_PREFIX}${input.workspaceId}`,
  };
  if (input.assistant !== undefined) {
    const metadata = parseSessionMetadataDocument({
      schemaVersion: SESSION_METADATA_VERSION,
      contextEntryIds: [],
      assistant: input.assistant,
    });
    if (!metadata.ok) {
      throw new RangeError('session assistant identity is not valid');
    }
    header = attachSessionMetadata(header, metadata.value);
  }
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

  const encodedContent = encodePiMessageContent(input.text, input.attachments ?? []);
  // SAFETY: encodePiMessageContent validated every block; the loose Pi block
  // schema accepts exactly these closed `type`/`reference`/`text` objects.
  const content = encodedContent as PiMessage['content'];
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
        content,
        timestamp: Date.parse(timestamp),
      },
    },
  };

  let header = document.header;
  if (input.context === true) {
    const current = readSessionMetadata(document);
    if (!current.ok) {
      throw new RangeError('session metadata is not valid');
    }
    const base: SessionMetadata =
      current.value === null
        ? {
            schemaVersion: SESSION_METADATA_VERSION,
            contextEntryIds: [],
            assistant: CUSTOM_ASSISTANT_IDENTITY,
          }
        : current.value;
    const metadata = parseSessionMetadataDocument({
      schemaVersion: SESSION_METADATA_VERSION,
      contextEntryIds: [...base.contextEntryIds, id],
      assistant: base.assistant,
    });
    if (!metadata.ok) {
      throw new RangeError('session context provenance is not valid');
    }
    header = attachSessionMetadata(header, metadata.value);
  }

  return { header, entries: [...document.entries, entry] };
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

  const citationsMetadata =
    input.citations === undefined || input.citations.length === 0
      ? null
      : encodeAssistantCitationsMetadata(input.citations, input.text.length);

  const message: PiMessage = {
    role: 'assistant',
    content,
    ...modelFields,
    ...(input.responseModel === undefined ? {} : { responseModel: input.responseModel }),
    ...(input.usage === undefined ? {} : { usage: compactUsage(input.usage) }),
    ...(input.stopReason === undefined ? {} : { stopReason: input.stopReason }),
    ...(citationsMetadata === null ? {} : { [PI_ASSISTANT_CITATIONS_KEY]: citationsMetadata }),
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

function lastKnownEntryId(document: SessionPayload): string | null {
  for (let index = document.entries.length - 1; index >= 0; index -= 1) {
    const entry = document.entries[index];
    if (entry !== undefined && entry.kind === 'known') {
      return entry.value.id;
    }
  }
  return null;
}

function knownEntryCount(
  document: SessionPayload,
  type: 'model_change' | 'thinking_level_change',
): number {
  let count = 0;
  for (const entry of document.entries) {
    if (entry.kind === 'known' && entry.type === type) {
      count += 1;
    }
  }
  return count;
}

/**
 * Append one Pi `model_change` entry with deterministic identity (`#model-n`).
 * The parent chains from the previous known entry (any known type); message
 * ordinals stay untouched so existing message ids never shift.
 */
export function appendModelChange(
  document: SessionPayload,
  input: AppendModelChangeInput,
): SessionPayload {
  const provider = input.provider.trim();
  const modelId = input.modelId.trim();
  if (
    provider.length === 0 ||
    provider.length > 256 ||
    modelId.length === 0 ||
    modelId.length > 256
  ) {
    throw new RangeError('model change identity is not valid');
  }
  const ordinal = knownEntryCount(document, 'model_change') + 1;
  const id = `${document.header.id}#model-${String(ordinal)}`;
  const timestamp = toIsoTimestamp(input.now);
  const entry: PiKnownEntry = {
    kind: 'known',
    type: 'model_change',
    value: {
      type: 'model_change',
      id,
      parentId: lastKnownEntryId(document),
      timestamp,
      provider,
      modelId,
    },
  };
  return { header: document.header, entries: [...document.entries, entry] };
}

/**
 * Append one Pi `thinking_level_change` entry with deterministic identity
 * (`#thinking-n`). Native provider choice ids beyond the four canonical levels
 * are preserved verbatim; Provider default is stored as the reserved
 * `default` token.
 */
export function appendThinkingLevelChange(
  document: SessionPayload,
  input: AppendThinkingLevelChangeInput,
): SessionPayload {
  const level = input.thinkingLevel;
  if (
    level.length === 0 ||
    level.length > 64 ||
    (level !== 'default' && !isPiThinkingToken(level))
  ) {
    throw new RangeError('thinking level change is not valid');
  }
  const ordinal = knownEntryCount(document, 'thinking_level_change') + 1;
  const id = `${document.header.id}#thinking-${String(ordinal)}`;
  const timestamp = toIsoTimestamp(input.now);
  const entry: PiKnownEntry = {
    kind: 'known',
    type: 'thinking_level_change',
    value: {
      type: 'thinking_level_change',
      id,
      parentId: lastKnownEntryId(document),
      timestamp,
      thinkingLevel: level,
    },
  };
  return { header: document.header, entries: [...document.entries, entry] };
}

const PI_THINKING_DEFAULT = 'default' as const;
const PI_THINKING_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

function isPiThinkingToken(value: string): boolean {
  return PI_THINKING_TOKEN.test(value);
}

function thinkingToPiLevel(thinking: ThinkingConfig | undefined): string {
  if (thinking === undefined || thinking.enabled !== true || thinking.level === undefined) {
    return PI_THINKING_DEFAULT;
  }
  return isPiThinkingToken(thinking.level) ? thinking.level : PI_THINKING_DEFAULT;
}

function thinkingFromPiLevel(level: string): ThinkingConfig {
  if (level === PI_THINKING_DEFAULT || level === 'provider-default') {
    return { enabled: false };
  }
  if (level === 'off' || level === 'none') {
    return { enabled: true, level };
  }
  return { enabled: true, level };
}

/** Persist one thinking config as the Pi thinking-level token. */
export function piThinkingLevelFor(thinking: ThinkingConfig | undefined): string {
  return thinkingToPiLevel(thinking);
}

/**
 * Apply a persisted model/thinking change to one payload. Used by both shells
 * so a restart restores the exact session-level selection.
 */
export function appendModelChoiceChanges(
  document: SessionPayload,
  input: {
    readonly provider: string;
    readonly model: string;
    readonly thinking?: ThinkingConfig;
    readonly now: SessionTimestamp;
  },
): SessionPayload {
  let next = appendModelChange(document, {
    provider: input.provider,
    modelId: input.model,
    now: input.now,
  });
  if (input.thinking !== undefined) {
    next = appendThinkingLevelChange(next, {
      thinkingLevel: piThinkingLevelFor(input.thinking),
      now: input.now,
    });
  }
  return next;
}

/** Recover the latest session-level model/thinking selection from a payload. */
export function sessionModelSelection(
  document: Pick<SessionPayload, 'entries'>,
): SessionModelSelection {
  let model: { readonly provider: string; readonly model: string } | null = null;
  let thinking: ThinkingConfig | null = null;
  let modelChanged = false;
  let thinkingChanged = false;
  for (const entry of document.entries) {
    if (entry.kind !== 'known') {
      continue;
    }
    if (entry.type === 'model_change') {
      const value = entry.value as PiModelChangeEntry;
      model = { provider: value.provider, model: value.modelId };
      modelChanged = true;
    } else if (entry.type === 'thinking_level_change') {
      const value = entry.value as PiThinkingLevelChangeEntry;
      thinking = thinkingFromPiLevel(value.thinkingLevel);
      thinkingChanged = true;
    }
  }
  return { model, thinking, modelChanged, thinkingChanged };
}

/**
 * Build a persisted config-layer-shaped session choice when one applies.
 * Returns `null` when no model change exists; a thinking-only change is
 * reported separately by `sessionModelSelection`.
 */
export function sessionChoiceFromPayload(document: Pick<SessionPayload, 'entries'>): {
  readonly provider: string;
  readonly model: string;
  readonly thinking?: ThinkingConfig;
} | null {
  const selection = sessionModelSelection(document);
  if (selection.model === null) {
    return null;
  }
  return selection.thinking === null
    ? { provider: selection.model.provider, model: selection.model.model }
    : {
        provider: selection.model.provider,
        model: selection.model.model,
        thinking: selection.thinking,
      };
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

/** First stored system prompt text, or `null` when the payload has none. */
export function sessionSystemPrompt(document: Pick<SessionPayload, 'entries'>): string | null {
  for (const entry of document.entries) {
    if (entry.kind !== 'known' || entry.type !== 'message') {
      continue;
    }
    const message = (entry.value as PiMessageEntry).message;
    if (message.role === 'system') {
      return messageText(message);
    }
  }
  return null;
}

/**
 * Active assistant/profile identity for a payload.
 *
 * Stored `piMobile.assistant` wins. Pre-existing payloads without metadata
 * resolve through the frozen exact-match legacy prompt mapping, and anything
 * edited, translated or unknown remains `Custom`.
 */
export function sessionAssistantIdentity(
  document: SessionDocumentSource,
): SessionAssistantIdentity {
  if (document.header === undefined) {
    const legacyPrompt = sessionSystemPrompt(document);
    const legacyMatch =
      legacyPrompt === null
        ? undefined
        : FROZEN_LEGACY_ASSISTANT_PROMPTS.find((entry) => entry.prompt === legacyPrompt);
    return legacyMatch?.identity ?? CUSTOM_ASSISTANT_IDENTITY;
  }
  const metadata = readSessionMetadata({ header: document.header });
  if (!metadata.ok) {
    return CUSTOM_ASSISTANT_IDENTITY;
  }
  if (metadata.value !== null) {
    return metadata.value.assistant;
  }
  const prompt = sessionSystemPrompt(document);
  if (prompt !== null) {
    const match = FROZEN_LEGACY_ASSISTANT_PROMPTS.find((entry) => entry.prompt === prompt);
    if (match !== undefined) {
      return match.identity;
    }
  }
  return CUSTOM_ASSISTANT_IDENTITY;
}

/** Frozen label for one stored assistant identity and version. */
export function sessionAssistantLabelForIdentity(identity: SessionAssistantIdentity): string {
  if (identity.id === SESSION_ASSISTANT_CUSTOM_ID) {
    return 'Custom';
  }
  const versions = ASSISTANT_LABELS[identity.id];
  return versions?.[identity.version] ?? 'Custom';
}

/** Stable active assistant label for a payload. */
export function sessionAssistantLabel(document: SessionDocumentSource): string {
  return sessionAssistantLabelForIdentity(sessionAssistantIdentity(document));
}

/**
 * Bounded title from the first authored user message, or the documented
 * fallback when there is none. Trusted local context entry ids recorded in the
 * payload metadata are skipped; text is never classified by delimiters.
 */
export function sessionTitle(document: SessionTitleSource): string {
  const contextIds = contextEntryIdSet(document);
  for (const entry of document.entries) {
    if (entry.kind !== 'known' || entry.type !== 'message') {
      continue;
    }
    const messageEntry = entry.value as PiMessageEntry;
    if (contextIds.has(messageEntry.id)) {
      continue;
    }
    if (messageEntry.message.role !== 'user') {
      continue;
    }
    return boundTitle(messageText(messageEntry.message));
  }
  return SESSION_TITLE_FALLBACK;
}
