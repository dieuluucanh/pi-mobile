/**
 * Import authority sanitization.
 *
 * Imported documents are data, never permission grants. Every import path
 * forces safe authority defaults before staging:
 * - workspace trust becomes `untrusted`, tool/preprocessing policy and global
 *   memory policy become inert defaults, and memory requests are narrowed to
 *   the existing workspace ceiling;
 * - provider records lose every credential slot and LAN HTTP consent;
 * - profile tools/preprocessing execution flags become disabled.
 *
 * Project IDs, names, archive state, default/last-active pointers, session
 * membership, prompts, memory data and model/catalog data are preserved.
 */
import { detachProviderCredentials, providerCredentialRefs } from '../providers/rules.js';
import {
  parseConfigCatalogDocument,
  parseProfileDocument,
  parseWorkspaceDocument,
} from '../contracts/parse.js';
import type {
  ConfigCatalog,
  MemoryScope,
  ProfileDocument,
  ProjectDefaults,
  ProjectDocument,
  WorkspaceDocument,
} from '../contracts/schema.js';
import { portabilityErrorFromContract, type PortabilityResult } from './types.js';

const MEMORY_RANK: Readonly<Record<MemoryScope, number>> = Object.freeze({
  off: 0,
  workspace: 1,
  global: 2,
});

function narrowMemory(ceiling: MemoryScope, requested: MemoryScope): MemoryScope {
  return MEMORY_RANK[requested] <= MEMORY_RANK[ceiling] ? requested : ceiling;
}

function sanitizeProjectDefaults(
  defaults: ProjectDefaults | undefined,
  ceiling: MemoryScope,
): ProjectDefaults | undefined {
  if (defaults === undefined) {
    return undefined;
  }
  const next: ProjectDefaults = { ...defaults };
  if (defaults.memory !== undefined) {
    next.memory = narrowMemory(ceiling, defaults.memory);
  }
  if (defaults.tools !== undefined) {
    next.tools = { enabled: false };
  }
  if (defaults.preprocessing !== undefined) {
    next.preprocessing = { enabled: false, label: null };
  }
  return next;
}

function sanitizeProject(project: ProjectDocument, ceiling: MemoryScope): ProjectDocument {
  const defaults = sanitizeProjectDefaults(project.defaults, ceiling);
  return {
    ...project,
    instructions: { ...project.instructions },
    ...(defaults === undefined ? {} : { defaults }),
  };
}

/** Force safe authority defaults while preserving portable project/session data. */
export function sanitizeImportedWorkspace(
  document: WorkspaceDocument,
  options: { readonly workspaceId?: string } = {},
): PortabilityResult<WorkspaceDocument> {
  const ceiling = document.memoryScope;
  const workspaceId = options.workspaceId ?? document.workspace_id;
  const memory = document.memory === undefined ? undefined : narrowMemory(ceiling, document.memory);
  const candidateInput: Record<string, unknown> = {
    ...document,
    workspace_id: workspaceId,
    trust: 'untrusted',
    policy: { allowGlobalMemory: false, tools: null, preprocessing: null },
    projects: document.projects.map((project) => sanitizeProject(project, ceiling)),
    instructions: { ...document.instructions },
    sessionIndex: document.sessionIndex.map((entry) => ({ ...entry })),
  };
  if (memory === undefined) {
    delete candidateInput['memory'];
  } else {
    candidateInput['memory'] = memory;
  }
  const candidate = candidateInput as unknown as WorkspaceDocument;
  const parsed = parseWorkspaceDocument(candidate);
  if (!parsed.ok) {
    return {
      ok: false,
      error: portabilityErrorFromContract('invalid-document', parsed.error),
    };
  }
  return { ok: true, value: parsed.value };
}

export interface SanitizedCatalog {
  readonly catalog: ConfigCatalog;
  readonly removedCredentialSlotCount: number;
  readonly providerIds: readonly string[];
  readonly modelIds: readonly string[];
}

/** Remove every credential reference/slot and force LAN consent off on import. */
export function sanitizeImportedCatalog(
  catalog: ConfigCatalog,
): PortabilityResult<SanitizedCatalog> {
  let removedCredentialSlotCount = 0;
  const providers = catalog.providers.map((provider) => {
    removedCredentialSlotCount += providerCredentialRefs(provider).length;
    const stripped = detachProviderCredentials(provider);
    return { ...stripped, allowLanHttp: false };
  });
  const parsed = parseConfigCatalogDocument({
    schemaVersion: 2,
    providers,
    models: catalog.models.map((model) => ({ ...model })),
  });
  if (!parsed.ok) {
    return {
      ok: false,
      error: portabilityErrorFromContract('invalid-document', parsed.error),
    };
  }
  return {
    ok: true,
    value: {
      catalog: parsed.value,
      removedCredentialSlotCount,
      providerIds: parsed.value.providers.map((provider) => provider.id),
      modelIds: parsed.value.models.map((model) => `${model.provider}/${model.id}`),
    },
  };
}

/** Force tool/preprocessing execution data off while keeping profile metadata. */
export function sanitizeImportedProfile(
  profile: ProfileDocument,
): PortabilityResult<ProfileDocument> {
  const candidate: ProfileDocument = {
    ...profile,
    tools: { enabled: false },
    preprocessing: { enabled: false, label: null },
  };
  // The profile already passed parseProfileDocument; re-parse defensively.
  const parsed = parseProfileDocument(candidate);
  if (!parsed.ok) {
    return {
      ok: false,
      error: portabilityErrorFromContract('invalid-document', parsed.error),
    };
  }
  return { ok: true, value: parsed.value };
}
