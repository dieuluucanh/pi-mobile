/**
 * Memory use cases (F3).
 *
 * `rememberMemory` is the only write path: it validates, applies the access
 * and incognito refusals and calls the target exactly once. `buildRememberedMemory`
 * is the one document builder both shells use, so no screen hand-builds a
 * record.
 */
import {
  parseMemoryDocument,
  type MemoryRecordDocument,
  type MemoryScopeRef,
} from '../contracts/index.js';
import { encodeMemoryDocument } from './codec.js';
import type { MemoryAccess } from './policy.js';

/** The write half of a memory repository. The storage repository satisfies it. */
export interface MemoryWriteTarget {
  createMemory(input: {
    workspaceId: string;
    memoryId: string;
    document: string;
  }): Promise<unknown>;
}

export type RememberMemoryRefusal =
  'invalid-document' | 'incognito' | 'scope-off' | 'global-denied' | 'scope-mismatch';

export type RememberMemoryResult =
  | { readonly written: true; readonly memoryId: string }
  | { readonly written: false; readonly reason: RememberMemoryRefusal };

export interface RememberMemoryInput {
  readonly target: MemoryWriteTarget;
  /** The acting workspace; a global record is stored under it as row owner. */
  readonly workspaceId: string;
  readonly document: unknown;
  readonly access: MemoryAccess;
  readonly incognito?: boolean;
}

/** One refusal shape, so every refusal is the same discriminated result. */
function refuse(reason: RememberMemoryRefusal): RememberMemoryResult {
  return { written: false, reason };
}

/**
 * Validate and store one memory document.
 *
 * Refusal matrix (no target call): incognito, access scope off, a global
 * document without global access, and a workspace document for another
 * workspace. A global document is stored under the acting `workspaceId`; its
 * scope stays inside the authenticated document. A permitted write calls
 * `createMemory` exactly once.
 */
export async function rememberMemory(input: RememberMemoryInput): Promise<RememberMemoryResult> {
  const parsed = parseMemoryDocument(input.document);
  if (!parsed.ok) {
    return refuse('invalid-document');
  }
  const valid = parsed.value;

  if (input.incognito === true) {
    return refuse('incognito');
  }
  if (input.access.scope === 'off') {
    return refuse('scope-off');
  }
  if (valid.scope.kind === 'global') {
    if (input.access.scope !== 'global' || input.access.canReadGlobal !== true) {
      return refuse('global-denied');
    }
  } else if (valid.scope.workspaceId !== input.workspaceId) {
    return refuse('scope-mismatch');
  }

  await input.target.createMemory({
    workspaceId: input.workspaceId,
    memoryId: valid.id,
    document: encodeMemoryDocument(valid),
  });
  return { written: true, memoryId: valid.id };
}

/** Longest derived title, in UTF-16 code units. */
const REMEMBERED_TITLE_MAX_CODE_UNITS = 80;

/** Title used when the text has no non-empty line. */
const REMEMBERED_TITLE_FALLBACK = 'Untitled memory';

export interface BuildRememberedMemoryInput {
  readonly id: string;
  readonly scope: MemoryScopeRef;
  readonly sessionId: string;
  readonly createdAt: Date | string;
  /** The remembered text, stored verbatim as the body. */
  readonly text: string;
  /** Optional caller title; derived from the first non-empty line otherwise. */
  readonly title?: string;
}

function deriveTitle(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      return trimmed.slice(0, REMEMBERED_TITLE_MAX_CODE_UNITS);
    }
  }
  return REMEMBERED_TITLE_FALLBACK;
}

/**
 * Build one valid remembered-note document.
 *
 * Fixed fields: `kind: 'note'`, user provenance, no tags, confidence 1,
 * unpinned, no extensions. The caller owns id, scope and session; `text` is
 * the body verbatim. Inputs are read, never mutated.
 */
export function buildRememberedMemory(input: BuildRememberedMemoryInput): MemoryRecordDocument {
  const createdAt =
    input.createdAt instanceof Date ? input.createdAt.toISOString() : input.createdAt;
  const title =
    input.title !== undefined && input.title.length > 0 ? input.title : deriveTitle(input.text);

  const parsed = parseMemoryDocument({
    id: input.id,
    kind: 'note',
    scope: input.scope,
    title,
    body: input.text,
    provenance: { source: 'user', sessionId: input.sessionId, createdAt },
    tags: [],
    confidence: 1,
    pinned: false,
  });
  if (!parsed.ok) {
    throw new TypeError('remembered memory is not a valid memory document');
  }
  return parsed.value;
}
