import { z } from 'zod';

import type { KnownPathTree } from '../security/own-data.js';

/**
 * Known Pi session v3 shapes and their diagnostic path trees.
 *
 * The version and shapes are pinned to the matched Pi 1.8.0 reference session
 * (`fixtures/pi/session.jsonl`, header `type: "session"`, `version: 3`) and to
 * the entry kinds Step 5 requires: messages, model/thinking changes and
 * compaction. Every other observed or future entry kind is retained as an
 * opaque raw line, never demoted or validated as a known shape.
 *
 * Unknown fields on a known record are safe data and are preserved. The
 * schemas are loose on purpose: forwarding-compatible Pi fields must survive a
 * portable round trip. Unknown fields are not a claim of universal Pi
 * compatibility; F5 owns the real import/export flow.
 */

export const PI_SESSION_VERSION = 3 as const;

export const PI_KNOWN_ENTRY_TYPES = [
  'message',
  'model_change',
  'thinking_level_change',
  'compaction',
] as const;

export type PiKnownEntryType = (typeof PI_KNOWN_ENTRY_TYPES)[number];

const PI_KNOWN_ENTRY_TYPE_SET: ReadonlySet<string> = new Set(PI_KNOWN_ENTRY_TYPES);

export function isKnownPiEntryType(value: string): value is PiKnownEntryType {
  return PI_KNOWN_ENTRY_TYPE_SET.has(value);
}

const boundedIdSchema = z.string().min(1).max(256);
const timestampSchema = z.iso.datetime();

/** Trailing `type` member of an embedded message content block. */
const contentBlockSchema = z.looseObject({
  type: z.string().min(1),
});
export type PiMessageContentBlock = z.infer<typeof contentBlockSchema>;

/** Message roles observed in the matched Pi 1.8.0 session. */
export const PI_MESSAGE_ROLES = ['system', 'user', 'assistant', 'toolResult'] as const;

const messageSchema = z.looseObject({
  role: z.enum(PI_MESSAGE_ROLES),
  content: z.union([z.string(), z.array(contentBlockSchema)]),
  timestamp: z.number().optional(),
  piMobileCitations: z.unknown().optional(),
});
export type PiMessage = z.infer<typeof messageSchema>;

/** Every known entry carries the shared Pi identity/parent-link fields. */
const entryBaseShape = {
  id: boundedIdSchema,
  parentId: boundedIdSchema.nullable(),
  timestamp: timestampSchema,
};

export const piSessionHeaderSchema = z.looseObject({
  type: z.literal('session'),
  version: z.literal(PI_SESSION_VERSION),
  id: boundedIdSchema,
  timestamp: timestampSchema,
  cwd: z.string().min(1).max(4096),
});
export type PiSessionHeader = z.infer<typeof piSessionHeaderSchema>;

export const piMessageEntrySchema = z.looseObject({
  ...entryBaseShape,
  type: z.literal('message'),
  message: messageSchema,
});
export type PiMessageEntry = z.infer<typeof piMessageEntrySchema>;

export const piModelChangeEntrySchema = z.looseObject({
  ...entryBaseShape,
  type: z.literal('model_change'),
  provider: z.string().min(1),
  modelId: z.string().min(1),
});
export type PiModelChangeEntry = z.infer<typeof piModelChangeEntrySchema>;

export const piThinkingLevelChangeEntrySchema = z.looseObject({
  ...entryBaseShape,
  type: z.literal('thinking_level_change'),
  thinkingLevel: z.string().min(1),
});
export type PiThinkingLevelChangeEntry = z.infer<typeof piThinkingLevelChangeEntrySchema>;

export const piCompactionEntrySchema = z.looseObject({
  ...entryBaseShape,
  type: z.literal('compaction'),
  summary: z.string(),
  firstKeptEntryId: z.string().min(1),
  tokensBefore: z.number(),
});
export type PiCompactionEntry = z.infer<typeof piCompactionEntrySchema>;

export type PiKnownEntryValue =
  PiMessageEntry | PiModelChangeEntry | PiThinkingLevelChangeEntry | PiCompactionEntry;

export const PI_KNOWN_ENTRY_SCHEMAS: {
  readonly [K in PiKnownEntryType]: z.ZodType;
} = {
  message: piMessageEntrySchema,
  model_change: piModelChangeEntrySchema,
  thinking_level_change: piThinkingLevelChangeEntrySchema,
  compaction: piCompactionEntrySchema,
};

const costPaths: KnownPathTree = {
  input: true,
  output: true,
  cacheRead: true,
  cacheWrite: true,
  total: true,
};

const usagePaths: KnownPathTree = {
  input: true,
  output: true,
  cacheRead: true,
  cacheWrite: true,
  totalTokens: true,
  cost: costPaths,
};

const citationPaths: KnownPathTree = {
  version: true,
  title: true,
  url: true,
  startIndex: true,
  endIndex: true,
  attribution: true,
  retrievedAt: true,
};

const messagePaths: KnownPathTree = {
  role: true,
  content: { '*': { type: true } },
  timestamp: true,
  api: true,
  provider: true,
  model: true,
  responseModel: true,
  thinkingLevel: true,
  usage: usagePaths,
  stopReason: true,
  piMobileCitations: {
    schemaVersion: true,
    citations: { '*': citationPaths },
  },
};

const entryBasePaths: KnownPathTree = {
  type: true,
  id: true,
  parentId: true,
  timestamp: true,
};

export const PI_SESSION_HEADER_KNOWN_PATHS: KnownPathTree = Object.freeze({
  type: true,
  version: true,
  id: true,
  timestamp: true,
  cwd: true,
});

export const PI_KNOWN_ENTRY_KNOWN_PATHS: {
  readonly [K in PiKnownEntryType]: KnownPathTree;
} = {
  message: Object.freeze({ ...entryBasePaths, message: messagePaths }),
  model_change: Object.freeze({
    ...entryBasePaths,
    provider: true,
    modelId: true,
  }),
  thinking_level_change: Object.freeze({
    ...entryBasePaths,
    thinkingLevel: true,
  }),
  compaction: Object.freeze({
    ...entryBasePaths,
    summary: true,
    firstKeptEntryId: true,
    tokensBefore: true,
    details: true,
    usage: usagePaths,
    fromHook: true,
    systemMessage: true,
  }),
};

/**
 * Top-level keys used for safe paths during the first (discriminant-only)
 * grammar pass. Deeper keys are always masked there.
 */
export const PI_RECORD_TOP_LEVEL_KNOWN_PATHS: KnownPathTree = Object.freeze({
  ...entryBasePaths,
  type: true,
  version: true,
  cwd: true,
});
