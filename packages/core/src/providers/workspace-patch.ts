/**
 * The one shared workspace document builder and the one narrow patch operation.
 *
 * Every shell edits a stored workspace through this module:
 *
 * - `workspaceDocumentFromForm` builds the whole document for a create, and
 *   for an update it starts from the current parsed document and overrides
 *   ONLY the fields the form edits. A saved provider, model, profile, fallback
 *   list, trust, source link, tools/preprocessing policy and the complete
 *   session index therefore survive an unrelated form edit by construction —
 *   they are carried over from `base`, never reconstructed field by field.
 * - `patchWorkspaceDocument` is the narrow shell patch: it starts from the
 *   current parsed document and changes only the named fields. Renaming and
 *   a model choice are the two shell edits; nothing else can pass through.
 *
 * Both operations re-validate through `parseWorkspaceDocument`, so the result
 * is always a valid document, and both are pure and I/O-free: no clock, no
 * storage, no revision handling — the caller owns optimistic concurrency.
 */
import {
  DEFAULT_PROJECT_NAME,
  parseWorkspaceDocument,
  type MemoryScope,
  type ModelReference,
  type ThinkingConfig,
  type ThinkingLevel,
  type WorkspaceDocument,
} from '../contracts/index.js';
import { USE_CASE_IDS, type UseCaseId } from '../use-cases/catalog.js';
import { defaultProjectIdForWorkspace } from '../contracts/workspace-upgrade.js';
import type { ModelChoice } from './picker.js';

/** The fields the workspace form edits. Everything else is preserved. */
export interface WorkspaceFormValues {
  readonly name: string;
  readonly useCaseId: UseCaseId;
  readonly thinkingEnabled: boolean;
  readonly thinkingLevel: ThinkingLevel;
  readonly memoryScope: MemoryScope;
  readonly allowGlobalMemory: boolean;
  readonly systemPrompt: string;
  readonly agentsMd: string;
  readonly notes: string;
}

/** Defaults for a new workspace: general use case, thinking off, memory off. */
export const DEFAULT_WORKSPACE_FORM: WorkspaceFormValues = Object.freeze({
  name: '',
  useCaseId: 'general',
  thinkingEnabled: false,
  thinkingLevel: 'medium',
  memoryScope: 'off',
  allowGlobalMemory: false,
  systemPrompt: '',
  agentsMd: '',
  notes: '',
});

/** Whether a stored string names a built-in use case. */
export function isUseCaseId(value: string | null | undefined): value is UseCaseId {
  return (
    value !== undefined && value !== null && (USE_CASE_IDS as readonly string[]).includes(value)
  );
}

/** Populate the form from a stored workspace document. */
export function workspaceFormValues(document: WorkspaceDocument): WorkspaceFormValues {
  return {
    name: document.name,
    useCaseId: isUseCaseId(document.useCase) ? document.useCase : 'general',
    thinkingEnabled: document.thinking?.enabled ?? false,
    thinkingLevel: document.thinking?.level ?? 'medium',
    memoryScope: document.memoryScope,
    allowGlobalMemory: document.policy.allowGlobalMemory,
    systemPrompt: document.systemPrompt ?? '',
    agentsMd: document.instructions.agentsMd ?? '',
    notes: document.instructions.notes ?? '',
  };
}

function textOrNull(value: string): string | null {
  return value.length > 0 ? value : null;
}

/**
 * Build a valid workspace document from the form.
 *
 * `base` is the currently stored document on update: the candidate STARTS
 * from `base` (a whole-document spread) and only the form-edited fields are
 * overridden, so `provider`, `model`, `profile`, `fallbackModels`, `trust`,
 * `source`, the tools/preprocessing policy and the complete `sessionIndex`
 * are carried over untouched. Without `base` this builds a fresh document
 * with the contract defaults.
 */
export function workspaceDocumentFromForm(input: {
  readonly workspaceId: string;
  readonly values: WorkspaceFormValues;
  readonly base?: WorkspaceDocument;
  readonly generateProjectId?: () => string;
}): WorkspaceDocument {
  const { values, base } = input;
  const generatedProjectId =
    base !== undefined
      ? undefined
      : input.generateProjectId !== undefined
        ? input.generateProjectId()
        : defaultProjectIdForWorkspace(input.workspaceId);
  const defaultProject =
    base !== undefined
      ? undefined
      : {
          id: generatedProjectId as string,
          name: DEFAULT_PROJECT_NAME,
          archived: false,
          instructions: { agentsMd: null, notes: null },
        };
  const candidate = {
    ...(base ?? {}),
    schemaVersion: 2 as const,
    workspace_id: input.workspaceId,
    // Only the fields the form edits are overridden below.
    name: values.name.trim(),
    icon: base?.icon ?? null,
    source: base?.source ?? null,
    useCase: values.useCaseId,
    thinking: values.thinkingEnabled
      ? { enabled: true, level: values.thinkingLevel }
      : { enabled: false },
    systemPrompt: values.systemPrompt,
    instructions: {
      agentsMd: textOrNull(values.agentsMd),
      notes: textOrNull(values.notes),
    },
    // The selector writes the ceiling and the workspace's own request together;
    // the ceiling stays the upper bound the access resolver enforces.
    memoryScope: values.memoryScope,
    memory: values.memoryScope,
    projects: base?.projects ?? [defaultProject],
    defaultProjectId: base?.defaultProjectId ?? generatedProjectId,
    lastActiveProjectId: base?.lastActiveProjectId ?? generatedProjectId,
    sessionIndex: base?.sessionIndex ?? [],
    trust: base?.trust ?? 'untrusted',
    policy: {
      allowGlobalMemory: values.allowGlobalMemory,
      tools: base?.policy.tools ?? null,
      preprocessing: base?.policy.preprocessing ?? null,
    },
  };
  const parsed = parseWorkspaceDocument(candidate);
  if (!parsed.ok) {
    throw new Error('workspace form produced an invalid workspace document');
  }
  return parsed.value;
}

/**
 * The narrow fields a chat shell may change on a stored workspace.
 *
 * This list is deliberately closed: a rename or a model choice only. Form
 * edits go through `workspaceDocumentFromForm`; anything else must not
 * smuggle extra keys through the patch.
 */
export interface WorkspaceFieldPatch {
  readonly name?: string;
  readonly provider?: string | null;
  readonly model?: ModelReference | null;
  readonly thinking?: ThinkingConfig;
}

/**
 * Apply a narrow patch to the CURRENT parsed workspace document.
 *
 * Only the named fields change; every other field — provider, model, profile,
 * fallback list, trust, instructions (AGENTS.md and notes), memory scope and
 * request, source link, policy, use case and the complete session index — is
 * carried over verbatim because the candidate is the current document itself.
 * The result is re-validated and returned frozen-like through the parser; a
 * patch that would produce an invalid document throws.
 */
export function patchWorkspaceDocument(
  workspace: WorkspaceDocument,
  patch: WorkspaceFieldPatch,
): WorkspaceDocument {
  const candidate = {
    ...workspace,
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
    ...(patch.model !== undefined ? { model: patch.model } : {}),
    ...(patch.thinking !== undefined ? { thinking: patch.thinking } : {}),
  };
  const parsed = parseWorkspaceDocument(candidate);
  if (!parsed.ok) {
    throw new Error('workspace patch produced an invalid workspace document');
  }
  return parsed.value;
}

/**
 * Persist a picker selection through the one narrow patch operation.
 *
 * Only the `provider`/`model`/`thinking` layer fields change; the catalog
 * model (and therefore a user's capability choices) is never touched.
 */
export function modelChoicePatch(choice: ModelChoice): WorkspaceFieldPatch {
  return choice.thinking === undefined
    ? Object.freeze({
        provider: choice.provider,
        model: { provider: choice.provider, model: choice.model },
      })
    : Object.freeze({
        provider: choice.provider,
        model: { provider: choice.provider, model: choice.model },
        thinking: choice.thinking,
      });
}
