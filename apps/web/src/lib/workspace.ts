/**
 * Workspace form model.
 *
 * The screen edits a flat form value set; this module validates it into the one
 * workspace contract (`parseWorkspaceDocument`) and preserves the parts of the
 * document the form does not edit (session index, trust, policy) on update.
 */
import {
  parseWorkspaceDocument,
  USE_CASE_IDS,
  type MemoryScope,
  type ThinkingLevel,
  type UseCaseId,
  type WorkspaceDocument,
} from '@pi-mobile/core';

/** The fields the workspace form edits. */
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
 * `base` is the currently stored document on update: its session index and
 * the metadata the form does not edit are carried over unchanged.
 */
export function buildWorkspaceDocument(input: {
  readonly workspaceId: string;
  readonly values: WorkspaceFormValues;
  readonly base?: WorkspaceDocument;
}): WorkspaceDocument {
  const { values, base } = input;
  const candidate = {
    schemaVersion: 1 as const,
    workspace_id: input.workspaceId,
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
