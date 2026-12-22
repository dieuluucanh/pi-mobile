/**
 * Memory access policy (F3).
 *
 * The workspace `memoryScope` is a ceiling and the memory request is a
 * separate, lower layer. This resolver only answers what may be read: a
 * memory request never enables capture or writes, and `allowGlobalMemory`
 * alone never widens the ceiling.
 */
import type { MemoryScope, ResolvedConfig, WorkspaceDocument } from '../contracts/index.js';

const MEMORY_SCOPE_RANK: Readonly<Record<MemoryScope, number>> = Object.freeze({
  off: 0,
  workspace: 1,
  global: 2,
});

const RANKED_SCOPES: readonly MemoryScope[] = Object.freeze(['off', 'workspace', 'global']);

export interface ResolveMemoryAccessInput {
  /** The resolved configuration; only its validated ceiling is read. */
  readonly config: Pick<ResolvedConfig, 'memoryScopeCeiling'>;
  /** The workspace metadata; only `policy.allowGlobalMemory` is read. */
  readonly workspace: Pick<WorkspaceDocument, 'policy'>;
  readonly requestedScope: MemoryScope;
  /** Explicit user inclusion of global memory; defaults to false. */
  readonly includeGlobal?: boolean;
}

export type MemoryAccessReason =
  | 'invalid-scope'
  | 'scope-off'
  | 'global-outside-ceiling'
  | 'global-not-allowed'
  | 'global-not-included';

export interface MemoryAccess {
  /** The effective request: `min(requestedScope, memoryScopeCeiling)`. */
  readonly scope: MemoryScope;
  readonly canReadWorkspace: boolean;
  readonly canReadGlobal: boolean;
  readonly reason?: MemoryAccessReason;
}

/**
 * Rank of a scope value, or `undefined` for a value that is not a known scope.
 * The input may come from persisted user settings, so an unknown value is
 * treated as data and never trusted.
 */
function scopeRank(scope: MemoryScope): number | undefined {
  return Object.hasOwn(MEMORY_SCOPE_RANK, scope) ? MEMORY_SCOPE_RANK[scope] : undefined;
}

/**
 * One denial shape: workspace reads stay available for any scope above `off`,
 * global reads are never granted, and the reason is always recorded.
 */
function deny(reason: MemoryAccessReason, scope: MemoryScope = 'off'): MemoryAccess {
  return { scope, canReadWorkspace: scope !== 'off', canReadGlobal: false, reason };
}

/**
 * Resolve effective memory read access.
 *
 * - An unknown requested scope or ceiling fails closed to `off`
 *   (`invalid-scope`); it is never interpreted as a wider scope.
 * - The effective request is the lower of the requested scope and the
 *   workspace ceiling.
 * - `off` denies everything.
 * - `canReadGlobal` additionally requires `policy.allowGlobalMemory` and an
 *   explicit `includeGlobal`.
 */
export function resolveMemoryAccess(input: ResolveMemoryAccessInput): MemoryAccess {
  const ceilingRank = scopeRank(input.config.memoryScopeCeiling);
  const requestedRank = scopeRank(input.requestedScope);
  if (ceilingRank === undefined || requestedRank === undefined) {
    return deny('invalid-scope');
  }
  const effectiveRank = Math.min(ceilingRank, requestedRank);
  const scope = RANKED_SCOPES[effectiveRank] ?? 'off';

  if (effectiveRank === 0) {
    return deny('scope-off');
  }

  if (effectiveRank < MEMORY_SCOPE_RANK.global) {
    return requestedRank >= MEMORY_SCOPE_RANK.global
      ? deny('global-outside-ceiling', scope)
      : { scope, canReadWorkspace: true, canReadGlobal: false };
  }

  if (input.workspace.policy.allowGlobalMemory !== true) {
    return deny('global-not-allowed', 'global');
  }
  if (input.includeGlobal !== true) {
    return deny('global-not-included', 'global');
  }
  return { scope: 'global', canReadWorkspace: true, canReadGlobal: true };
}
