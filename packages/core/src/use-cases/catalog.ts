import { parseProfileDocument, type ProfileDocument } from '../contracts/index.js';

/**
 * F1 built-in use-case catalog.
 *
 * The catalog is a fixed, code-owned list: exactly three built-ins, each a
 * `ProfileDocument` validated through the one contract parser at module load.
 * Profiles carry no provider/model selection in F1, keep memory `off`, and use
 * a stable system prompt that is never derived from user input. The display
 * label is UI copy and is separate from the profile record.
 *
 * Lookup is pure and I/O-free. An unknown id is refused with a typed error
 * that never echoes the requested value.
 */

/** The built-in use-case ids, in catalog order. */
export const USE_CASE_IDS = ['general', 'researcher', 'personal-assistant'] as const;

/** One built-in use-case id. */
export type UseCaseId = (typeof USE_CASE_IDS)[number];

/** One built-in use case: stable id, display label and its validated profile. */
export interface UseCase {
  readonly id: UseCaseId;
  readonly label: string;
  /** Version of this built-in profile definition; stored with new chats. */
  readonly version: number;
  readonly profile: ProfileDocument;
}

/** The only refusal code: the requested id is not a built-in. */
export const USE_CASE_REFUSAL_CODE = 'UnknownUseCase' as const;

/**
 * Typed lookup refusal. It deliberately carries no requested id, no catalog
 * dump and no free-form message, so callers cannot leak input through it.
 */
export interface UseCaseRefusal {
  readonly code: typeof USE_CASE_REFUSAL_CODE;
}

/** Result of resolving one use-case id. */
export type ResolveUseCaseResult =
  | { readonly ok: true; readonly value: UseCase }
  | { readonly ok: false; readonly error: UseCaseRefusal };

interface BuiltInDefinition {
  readonly id: UseCaseId;
  readonly label: string;
  readonly version: number;
  readonly systemPrompt: string;
}

const BUILT_IN_DEFINITIONS: readonly BuiltInDefinition[] = Object.freeze([
  {
    id: 'general',
    label: 'General',
    version: 1,
    systemPrompt:
      'You are a helpful, direct assistant. Answer the question that was asked, ' +
      'state uncertainty plainly, and do not invent facts, sources or capabilities.',
  },
  {
    id: 'researcher',
    label: 'Researcher',
    version: 1,
    systemPrompt:
      'You are a careful research assistant. Separate what is established from what is ' +
      'inferred, cite the evidence you were given, and say explicitly when a claim is ' +
      'unverified instead of guessing.',
  },
  {
    id: 'personal-assistant',
    label: 'Personal assistant',
    version: 1,
    systemPrompt:
      'You are a practical personal assistant. Help with everyday planning, writing and ' +
      'organization, keep answers concise, and ask only for details you genuinely need ' +
      'before acting.',
  },
]);

function buildUseCase(definition: BuiltInDefinition): UseCase {
  // F1: no model selection, memory off, tools and preprocessing disabled.
  // Their schema defaults fill the rest of the profile document.
  const parsed = parseProfileDocument({
    profile_id: definition.id,
    name: definition.label,
    systemPrompt: definition.systemPrompt,
    memory: 'off',
  });
  if (!parsed.ok) {
    // A static catalog entry that does not satisfy the contract is a
    // programming error, not a caller error. Only the fixed id is reported.
    throw new Error(`built-in use case is not a valid profile: ${definition.id}`);
  }
  return Object.freeze({
    id: definition.id,
    label: definition.label,
    version: definition.version,
    profile: Object.freeze(parsed.value),
  });
}

/** The three built-ins, in stable catalog order and frozen. */
export const BUILT_IN_USE_CASES: readonly UseCase[] = Object.freeze(
  BUILT_IN_DEFINITIONS.map(buildUseCase),
);

/**
 * Resolve one use-case id.
 *
 * Exact, case-sensitive match against the built-ins. Unknown values (including
 * inherited object keys such as `__proto__`) are refused with
 * `{ code: 'UnknownUseCase' }`; the value itself is never returned.
 */
export function resolveUseCase(id: string): ResolveUseCaseResult {
  const match = BUILT_IN_USE_CASES.find((useCase) => useCase.id === id);
  if (match === undefined) {
    return { ok: false, error: { code: USE_CASE_REFUSAL_CODE } };
  }
  return { ok: true, value: match };
}
