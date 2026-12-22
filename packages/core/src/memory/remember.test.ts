import { describe, expect, it } from 'vitest';

import type { MemoryRecordDocument } from '../contracts/index.js';
import {
  decodeMemoryDocument,
  encodeMemoryDocument,
  memoryLogicalPath,
  parseMemoryLogicalPath,
} from './codec.js';
import { buildMemoryContext } from './context.js';
import type { MemoryAccess } from './policy.js';
import { scanMemoryRecords, type MemoryDocumentSource, type MemoryRefLike } from './scan.js';
import { buildRememberedMemory, rememberMemory, type MemoryWriteTarget } from './use-cases.js';

const WORKSPACE_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const OTHER_WORKSPACE_ID = '9b2f6c1e-7d34-4a8b-9e01-2c3d4e5f6a7b';
const CREATED_AT = '2026-12-10T00:00:00.000Z';

interface CreateCall {
  readonly workspaceId: string;
  readonly memoryId: string;
  readonly document: string;
}

function fakeTarget(): MemoryWriteTarget & {
  readonly calls: readonly CreateCall[];
  readonly stored: ReadonlyMap<string, string>;
} {
  const calls: CreateCall[] = [];
  const stored = new Map<string, string>();
  return {
    calls,
    stored,
    async createMemory(input: CreateCall): Promise<CreateCall> {
      calls.push(input);
      stored.set(input.memoryId, input.document);
      return input;
    },
  };
}

function access(overrides: Partial<MemoryAccess> = {}): MemoryAccess {
  return { scope: 'workspace', canReadWorkspace: true, canReadGlobal: false, ...overrides };
}

function remembered(overrides: { id?: string; text?: string; title?: string } = {}) {
  return buildRememberedMemory({
    id: overrides.id ?? 'mem-0001',
    scope: { kind: 'workspace', workspaceId: WORKSPACE_ID },
    sessionId: 'session-1',
    createdAt: CREATED_AT,
    text: overrides.text ?? 'The user prefers a dark interface.',
    ...(overrides.title === undefined ? {} : { title: overrides.title }),
  });
}

function documentById(id: string): MemoryRecordDocument {
  return remembered({ id });
}

function ref(memoryId: string): MemoryRefLike {
  return { workspaceId: WORKSPACE_ID, memoryId, revision: 1 };
}

describe('rememberMemory refusal matrix', () => {
  it('refuses incognito without calling the target', async () => {
    const target = fakeTarget();
    const result = await rememberMemory({
      target,
      workspaceId: WORKSPACE_ID,
      document: documentById('mem-1'),
      access: access(),
      incognito: true,
    });
    expect(result).toEqual({ written: false, reason: 'incognito' });
    expect(target.calls).toHaveLength(0);
  });

  it('refuses when the access scope is off without calling the target', async () => {
    const target = fakeTarget();
    const result = await rememberMemory({
      target,
      workspaceId: WORKSPACE_ID,
      document: documentById('mem-1'),
      access: access({ scope: 'off', canReadWorkspace: false }),
    });
    expect(result).toEqual({ written: false, reason: 'scope-off' });
    expect(target.calls).toHaveLength(0);
  });

  it('refuses a workspace document for another workspace without calling the target', async () => {
    const target = fakeTarget();
    const document = buildRememberedMemory({
      id: 'mem-1',
      scope: { kind: 'workspace', workspaceId: OTHER_WORKSPACE_ID },
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      text: 'other workspace',
    });
    const result = await rememberMemory({
      target,
      workspaceId: WORKSPACE_ID,
      document,
      access: access(),
    });
    expect(result).toEqual({ written: false, reason: 'scope-mismatch' });
    expect(target.calls).toHaveLength(0);
  });

  it('refuses a global document under workspace-only access without calling the target', async () => {
    const target = fakeTarget();
    const document = buildRememberedMemory({
      id: 'mem-1',
      scope: { kind: 'global' },
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      text: 'global note',
    });
    const result = await rememberMemory({
      target,
      workspaceId: WORKSPACE_ID,
      document,
      access: access(),
    });
    expect(result).toEqual({ written: false, reason: 'global-denied' });
    expect(target.calls).toHaveLength(0);
  });

  it('refuses a global document when global access is not granted', async () => {
    const target = fakeTarget();
    const document = buildRememberedMemory({
      id: 'mem-1',
      scope: { kind: 'global' },
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      text: 'global note',
    });
    const result = await rememberMemory({
      target,
      workspaceId: WORKSPACE_ID,
      document,
      access: access({ scope: 'global', canReadGlobal: false }),
    });
    expect(result).toEqual({ written: false, reason: 'global-denied' });
    expect(target.calls).toHaveLength(0);
  });

  it('refuses an invalid document without calling the target', async () => {
    const target = fakeTarget();
    const result = await rememberMemory({
      target,
      workspaceId: WORKSPACE_ID,
      document: { id: 'not a memory' },
      access: access(),
    });
    expect(result).toEqual({ written: false, reason: 'invalid-document' });
    expect(target.calls).toHaveLength(0);
  });
});

describe('rememberMemory write', () => {
  it('calls the target exactly once for a valid remember', async () => {
    const target = fakeTarget();
    const document = documentById('mem-1');
    const result = await rememberMemory({
      target,
      workspaceId: WORKSPACE_ID,
      document,
      access: access(),
    });
    expect(result).toEqual({ written: true, memoryId: 'mem-1' });
    expect(target.calls).toHaveLength(1);
    expect(target.calls[0]?.workspaceId).toBe(WORKSPACE_ID);
    expect(target.calls[0]?.memoryId).toBe('mem-1');
  });

  it('stores a global document under the acting workspace as row owner', async () => {
    const target = fakeTarget();
    const document = buildRememberedMemory({
      id: 'mem-global',
      scope: { kind: 'global' },
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      text: 'global note',
    });
    const result = await rememberMemory({
      target,
      workspaceId: WORKSPACE_ID,
      document,
      access: access({ scope: 'global', canReadGlobal: true }),
    });
    expect(result).toEqual({ written: true, memoryId: 'mem-global' });
    expect(target.calls).toHaveLength(1);
    expect(target.calls[0]?.workspaceId).toBe(WORKSPACE_ID);
    const stored = decodeMemoryDocument(target.calls[0]?.document ?? '');
    expect(stored.ok && stored.value.scope).toEqual({ kind: 'global' });
  });

  it('remember -> encode -> store -> decode returns the same memory/<id>.md document', async () => {
    const target = fakeTarget();
    const document = documentById('mem-round-trip');
    const result = await rememberMemory({
      target,
      workspaceId: WORKSPACE_ID,
      document,
      access: access(),
    });
    expect(result.written).toBe(true);

    const stored = target.stored.get('mem-round-trip');
    expect(stored).toBeDefined();
    expect(decodeMemoryDocument(stored ?? '')).toEqual({ ok: true, value: document });

    const path = memoryLogicalPath('mem-round-trip');
    expect(path).toBe('memory/mem-round-trip.md');
    expect(parseMemoryLogicalPath(path)).toEqual({ ok: true, value: 'mem-round-trip' });
  });

  it('leaves a fake target at zero calls for a normal chat turn with no remember', async () => {
    const target = fakeTarget();
    const document = documentById('mem-context');
    async function* source(): AsyncGenerator<MemoryDocumentSource> {
      yield { ref: ref('mem-context'), document: encodeMemoryDocument(document) };
    }
    const scan = await scanMemoryRecords(source());
    const context = buildMemoryContext(scan);
    expect(context.text).not.toBeNull();
    expect(target.calls).toHaveLength(0);
  });
});

describe('buildRememberedMemory', () => {
  it('returns the same document for the Web and mobile input shapes', () => {
    const scope = { kind: 'workspace', workspaceId: WORKSPACE_ID } as const;
    const webShape = {
      id: 'mem-shape',
      scope,
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      text: 'same text',
    };
    const mobileShape = {
      id: 'mem-shape',
      scope,
      sessionId: 'session-1',
      createdAt: new Date(CREATED_AT),
      text: 'same text',
    };
    expect(buildRememberedMemory(webShape)).toEqual(buildRememberedMemory(mobileShape));
  });

  it('does not mutate its input', () => {
    const input = Object.freeze({
      id: 'mem-frozen',
      scope: Object.freeze({ kind: 'workspace', workspaceId: WORKSPACE_ID } as const),
      sessionId: 'session-1',
      createdAt: new Date(CREATED_AT),
      text: 'frozen input',
      title: 'Frozen',
    });
    const before = {
      ...input,
      createdAt: input.createdAt.toISOString(),
      scope: { ...input.scope },
    };
    const document = buildRememberedMemory(input);
    expect(document.id).toBe('mem-frozen');
    expect(input.createdAt.toISOString()).toBe(before.createdAt);
    expect(input.scope).toEqual(before.scope);
    expect(input.text).toBe('frozen input');
    expect(input.title).toBe('Frozen');
  });

  it('applies the fixed provenance fields', () => {
    const document = remembered();
    expect(document.kind).toBe('note');
    expect(document.provenance).toEqual({
      source: 'user',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
    });
    expect(document.tags).toEqual([]);
    expect(document.confidence).toBe(1);
    expect(document.pinned).toBe(false);
    expect(document.extensions).toBeUndefined();
    expect(document.body).toBe('The user prefers a dark interface.');
  });

  it('derives the title from the first non-empty line, capped at 80 code units', () => {
    const document = remembered({
      text: '\n\n   \nFirst real line\nsecond line',
    });
    expect(document.title).toBe('First real line');

    const long = remembered({ text: 'x'.repeat(200) });
    expect(long.title).toHaveLength(80);
  });

  it('falls back to a fixed title when the text has no non-empty line', () => {
    expect(remembered({ text: ' \n\t\n' }).title).toBe('Untitled memory');
  });

  it('uses a caller-supplied title', () => {
    expect(remembered({ text: 'body', title: 'Caller title' }).title).toBe('Caller title');
  });
});
