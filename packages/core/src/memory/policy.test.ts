import { describe, expect, it } from 'vitest';

import {
  parseWorkspaceDocument,
  type MemoryScope,
  type WorkspaceDocument,
} from '../contracts/index.js';
import { resolveMemoryAccess } from './policy.js';

const WORKSPACE_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const SCOPES: readonly MemoryScope[] = ['off', 'workspace', 'global'];
const RANK: Readonly<Record<MemoryScope, number>> = { off: 0, workspace: 1, global: 2 };

function workspace(allowGlobalMemory = false): WorkspaceDocument {
  const parsed = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Test workspace',
    policy: { allowGlobalMemory, tools: null, preprocessing: null },
  });
  if (!parsed.ok) {
    throw new Error('test workspace is not valid');
  }
  return parsed.value;
}

function config(ceiling: MemoryScope): { readonly memoryScopeCeiling: MemoryScope } {
  return { memoryScopeCeiling: ceiling };
}

describe('resolveMemoryAccess', () => {
  it.each(
    SCOPES.flatMap((ceiling) =>
      SCOPES.map((requested) => ({
        ceiling,
        requested,
        expected: SCOPES[Math.min(RANK[ceiling], RANK[requested])] ?? 'off',
      })),
    ),
  )(
    'effective request is min(requested=$requested, ceiling=$ceiling) = $expected',
    ({ ceiling, requested, expected }) => {
      const access = resolveMemoryAccess({
        config: config(ceiling),
        workspace: workspace(true),
        requestedScope: requested,
        includeGlobal: true,
      });
      expect(access.scope).toBe(expected);
      expect(access.canReadWorkspace).toBe(expected !== 'off');
      expect(access.canReadGlobal).toBe(expected === 'global');
    },
  );

  it('fails closed for an unknown requested scope', () => {
    const access = resolveMemoryAccess({
      config: config('global'),
      workspace: workspace(true),
      requestedScope: 'unbounded' as MemoryScope,
      includeGlobal: true,
    });
    expect(access).toEqual({
      scope: 'off',
      canReadWorkspace: false,
      canReadGlobal: false,
      reason: 'invalid-scope',
    });
  });

  it('fails closed for an unknown ceiling', () => {
    const access = resolveMemoryAccess({
      config: config('unbounded' as MemoryScope),
      workspace: workspace(true),
      requestedScope: 'global',
      includeGlobal: true,
    });
    expect(access).toEqual({
      scope: 'off',
      canReadWorkspace: false,
      canReadGlobal: false,
      reason: 'invalid-scope',
    });
  });

  it('off denies everything even when global memory is allowed and included', () => {
    const access = resolveMemoryAccess({
      config: config('off'),
      workspace: workspace(true),
      requestedScope: 'global',
      includeGlobal: true,
    });
    expect(access).toEqual({
      scope: 'off',
      canReadWorkspace: false,
      canReadGlobal: false,
      reason: 'scope-off',
    });
  });

  it('refuses global without the workspace policy', () => {
    const access = resolveMemoryAccess({
      config: config('global'),
      workspace: workspace(false),
      requestedScope: 'global',
      includeGlobal: true,
    });
    expect(access.scope).toBe('global');
    expect(access.canReadGlobal).toBe(false);
    expect(access.reason).toBe('global-not-allowed');
  });

  it('refuses global without explicit inclusion', () => {
    const access = resolveMemoryAccess({
      config: config('global'),
      workspace: workspace(true),
      requestedScope: 'global',
    });
    expect(access.scope).toBe('global');
    expect(access.canReadGlobal).toBe(false);
    expect(access.reason).toBe('global-not-included');
  });

  it('grants global only when policy and explicit inclusion both hold', () => {
    const access = resolveMemoryAccess({
      config: config('global'),
      workspace: workspace(true),
      requestedScope: 'global',
      includeGlobal: true,
    });
    expect(access).toEqual({ scope: 'global', canReadWorkspace: true, canReadGlobal: true });
  });

  it('never widens the ceiling through allowGlobalMemory', () => {
    const access = resolveMemoryAccess({
      config: config('workspace'),
      workspace: workspace(true),
      requestedScope: 'global',
      includeGlobal: true,
    });
    expect(access.scope).toBe('workspace');
    expect(access.canReadGlobal).toBe(false);
    expect(access.reason).toBe('global-outside-ceiling');
  });

  it('keeps a workspace request at workspace even when the ceiling is global', () => {
    const access = resolveMemoryAccess({
      config: config('global'),
      workspace: workspace(true),
      requestedScope: 'workspace',
      includeGlobal: true,
    });
    expect(access).toEqual({ scope: 'workspace', canReadWorkspace: true, canReadGlobal: false });
  });

  it('reports no capture or write authority', () => {
    const access = resolveMemoryAccess({
      config: config('global'),
      workspace: workspace(true),
      requestedScope: 'global',
      includeGlobal: true,
    });
    expect(Object.keys(access)).not.toContain('capture');
    expect(Object.keys(access)).not.toContain('writes');
  });
});
