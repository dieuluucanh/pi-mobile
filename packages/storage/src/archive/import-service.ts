/**
 * Preview-first bounded import service (plan step 21).
 *
 * Validates standalone Pi sessions/models, prompts/profiles and full
 * `workspace.zip` archives without any durable write or network call. Preview
 * reports files/sizes, conflicts, attachments choice, sanitization and scan
 * result; only an explicitly confirmed request stages one atomic encrypted
 * store transaction. Imported data never grants trust, tools, preprocessing,
 * LAN consent, endpoint authorization or credentials.
 */
import {
  classifyArchivePath,
  decodeUtf8Strict,
  encodeMemoryDocument,
  isCleanScanResult,
  parseConfigCatalogDocument,
  parseMemoryDocument,
  parsePiModelsJson,
  parsePiSessionImport,
  parseProfileOrModelProfile,
  parsePromptFile,
  parseWorkspaceArchiveEntries,
  parseWorkspaceDocument,
  portabilityFailure,
  resolveArchiveLimits,
  resolveUseCase,
  sanitizeImportedCatalog,
  sanitizeImportedProfile,
  sanitizeImportedWorkspace,
  scanExportText,
  type ArchiveEntry,
  type ArchiveEntryKind,
  type ArchiveLimits,
  type ConfigCatalog,
  type ConflictPolicy,
  type ImportConflict,
  type ImportKind,
  type ModelDocument,
  type PortabilityError,
  type PortabilityResult,
  type ProfileDocument,
  type ProviderDocument,
  type ScanRefusalCode,
  type ScanRuleId,
  type WorkspaceDocument,
} from '@pi-mobile/core';

import { Conflict } from '../errors.js';
import type { WorkspaceImportBatch } from '../ports.js';
import { readArchive } from './container.js';
import type { ArchiveStore } from './store.js';

export type ArchiveImportRequest =
  | {
      readonly kind: 'workspace-archive';
      readonly archive: Uint8Array;
      readonly includeAttachments?: boolean;
      readonly conflictPolicy?: ConflictPolicy;
      readonly generateId?: () => string;
      readonly limits?: Partial<ArchiveLimits>;
      readonly confirmed?: boolean;
    }
  | {
      readonly kind: 'pi-session';
      readonly filename: string;
      readonly bytes: Uint8Array;
      readonly targetWorkspaceId: string;
      readonly targetProjectId?: string;
      readonly conflictPolicy?: ConflictPolicy;
      readonly generateId?: () => string;
      readonly confirmed?: boolean;
    }
  | {
      readonly kind: 'pi-models';
      readonly filename: string;
      readonly bytes: Uint8Array;
      readonly conflictPolicy?: ConflictPolicy;
      readonly generateId?: () => string;
      readonly confirmed?: boolean;
    }
  | {
      readonly kind: 'model-profile' | 'profile';
      readonly filename: string;
      readonly bytes: Uint8Array;
      readonly targetWorkspaceId?: string;
      readonly conflictPolicy?: ConflictPolicy;
      readonly generateId?: () => string;
      readonly confirmed?: boolean;
    }
  | {
      readonly kind: 'prompt';
      readonly filename: string;
      readonly bytes: Uint8Array;
      readonly targetWorkspaceId: string;
      readonly conflictPolicy?: ConflictPolicy;
      readonly confirmed?: boolean;
    };

export type ImportRequest = ArchiveImportRequest;

export interface ImportPreviewSummary {
  readonly workspace?: {
    readonly id: string;
    readonly name: string;
    readonly projectCount: number;
    readonly sessionCount: number;
    readonly memoryCount: number;
    readonly providerCount: number;
    readonly modelCount: number;
    readonly profileCount: number;
    readonly opaqueLineCount: number;
  };
  readonly projects?: readonly {
    readonly id: string;
    readonly name: string;
    readonly archived: boolean;
    readonly sessionCount: number;
  }[];
  readonly sessions?: readonly {
    readonly id: string;
    readonly title: string;
    readonly projectId?: string;
    readonly archived: boolean;
    readonly opaqueLineCount: number;
    readonly bytes: number;
  }[];
  readonly memories?: readonly {
    readonly id: string;
    readonly title: string;
    readonly bytes: number;
  }[];
  readonly prompts?: readonly {
    readonly path: string;
    readonly targetField?: string;
    readonly bytes: number;
  }[];
  readonly profiles?: readonly {
    readonly profileId: string;
    readonly name: string;
    readonly bytes?: number;
  }[];
  readonly catalog?: {
    readonly providers: readonly {
      readonly id: string;
      readonly name: string;
      readonly api: string;
      readonly modelCount: number;
    }[];
    readonly models: readonly {
      readonly provider: string;
      readonly id: string;
      readonly wireId?: string;
      readonly name?: string;
    }[];
    readonly droppedCredentialCount: number;
  };
  readonly files?: readonly {
    readonly path: string;
    readonly kind: ArchiveEntryKind;
    readonly bytes: number;
  }[];
  readonly attachments?: {
    readonly presentCount: number;
    readonly included: boolean;
    readonly entries: readonly {
      readonly sessionId: string;
      readonly attachmentId: string;
      readonly filename: string;
      readonly byteLength: number;
    }[];
    readonly totalBytes: number;
  };
  readonly totals?: { readonly entries: number; readonly uncompressedBytes: number };
}

export interface ImportPreview {
  readonly kind: ImportKind;
  readonly sourceName: string;
  readonly canCommit: boolean;
  readonly target: {
    readonly workspaceId?: string;
    readonly workspaceName?: string;
    readonly projectId?: string;
    readonly projectName?: string;
  };
  readonly summary: ImportPreviewSummary;
  readonly conflicts: readonly ImportConflict[];
  readonly warnings: readonly string[];
  readonly secretScan: {
    readonly clean: boolean;
    readonly ruleId?: ScanRuleId;
    readonly scanCode?: ScanRefusalCode;
  };
  readonly noWritesUntilConfirm: true;
}

export interface ImportCommitResult {
  readonly kind: ImportKind;
  readonly preview: ImportPreview;
  readonly workspaceId?: string;
  readonly workspaceRevision?: number;
  readonly sessionIds?: readonly string[];
  readonly memoryIds?: readonly string[];
  readonly attachmentIds?: readonly string[];
  readonly providerIds?: readonly string[];
  readonly modelIds?: readonly string[];
  readonly catalogRevision?: number;
  readonly remapped?: {
    readonly workspaceId?: string;
    readonly sessionIds?: Readonly<Record<string, string>>;
    readonly memoryIds?: Readonly<Record<string, string>>;
    readonly providerIds?: Readonly<Record<string, string>>;
  };
}

interface ImportPlan {
  readonly preview: ImportPreview;
  readonly batch: WorkspaceImportBatch | null;
  readonly resultInfo: Omit<ImportCommitResult, 'kind' | 'preview'>;
}

const RECORD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_SOURCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

function safeSourceName(name: string | undefined): string {
  if (typeof name !== 'string' || name.length === 0) {
    return 'import';
  }
  const base = name.split(/[\\/]/).at(-1) ?? '';
  let clean = '';
  for (let index = 0; index < base.length && clean.length < 120; index += 1) {
    const code = base.charCodeAt(index);
    if (code >= 0x20 && code !== 0x7f) {
      clean += base[index]!;
    }
  }
  clean = clean.trim();
  return SAFE_SOURCE_PATTERN.test(clean) ? clean : 'import';
}

function scanText(text: string, path?: string): PortabilityResult<undefined> {
  const scan = scanExportText({ completeness: 'complete', text });
  if (!isCleanScanResult(scan)) {
    if (scan.ok) {
      const ruleId = scan.findings[0]?.ruleId;
      return portabilityFailure('scan-finding', {
        ...(path === undefined ? {} : { path }),
        ...(ruleId === undefined ? {} : { ruleId }),
      });
    }
    return portabilityFailure('scan-refused', {
      ...(path === undefined ? {} : { path }),
      scanCode: scan.refusal.code,
    });
  }
  return { ok: true, value: undefined };
}

function scanArchiveTextEntries(entries: readonly ArchiveEntry[]): PortabilityResult<undefined> {
  for (const entry of entries) {
    const role = classifyArchivePath(entry.path);
    if (!role.ok) {
      return role;
    }
    if (
      role.value.kind === 'attachment' &&
      (role.value.part === 'original' || role.value.part === 'thumbnail')
    ) {
      continue;
    }
    const text = decodeUtf8Strict(entry.bytes);
    if (!text.ok) {
      return portabilityFailure('invalid-utf8', { path: entry.path });
    }
    const scanned = scanText(text.value, entry.path);
    if (!scanned.ok) {
      return scanned;
    }
  }
  return { ok: true, value: undefined };
}

function sortedConflicts(conflicts: readonly ImportConflict[]): readonly ImportConflict[] {
  return [...conflicts].sort((left, right) => {
    const leftKey = `${left.kind}:${left.id}:${left.reason}:${left.targetWorkspaceId ?? ''}`;
    const rightKey = `${right.kind}:${right.id}:${right.reason}:${right.targetWorkspaceId ?? ''}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
}

async function loadWorkspace(
  store: ArchiveStore,
  workspaceId: string,
): Promise<PortabilityResult<{ document: WorkspaceDocument; revision: number }>> {
  try {
    const stored = await store.get(workspaceId);
    return { ok: true, value: { document: stored.document, revision: stored.revision } };
  } catch {
    return portabilityFailure('invalid-document', { detail: 'target-workspace' });
  }
}

interface CatalogResolution {
  readonly conflicts: readonly ImportConflict[];
  readonly catalog: ConfigCatalog | null;
  readonly providers: readonly ProviderDocument[];
  readonly models: readonly ModelDocument[];
  readonly providerMap: Readonly<Record<string, string>>;
  readonly expectedRevision: number | null;
  readonly changed: boolean;
}

async function resolveCatalogMerge(
  store: ArchiveStore,
  imported: ConfigCatalog,
  policy: ConflictPolicy,
  generateId: (() => string) | undefined,
): Promise<PortabilityResult<CatalogResolution>> {
  const stored = await store.providerCatalog.get();
  const existing: ConfigCatalog =
    stored?.catalog ?? Object.freeze({ schemaVersion: 2, providers: [], models: [] });
  const existingProviderIds = new Set(existing.providers.map((provider) => provider.id));
  const existingModelKeys = new Set(
    existing.models.map((model) => `${model.provider}/${model.id}`),
  );
  const conflicts: ImportConflict[] = [];
  const providerMap: Record<string, string> = {};
  const providers: ProviderDocument[] = [];
  const usedProviderIds = new Set(existingProviderIds);

  for (const provider of imported.providers) {
    if (existingProviderIds.has(provider.id) || usedProviderIds.has(provider.id)) {
      if (policy === 'new-ids') {
        if (generateId === undefined) {
          return portabilityFailure('missing-id-generator');
        }
        const next = generateId();
        if (!ID_PATTERN.test(next) || usedProviderIds.has(next)) {
          return portabilityFailure('invalid-document', { detail: 'generated-provider-id' });
        }
        providerMap[provider.id] = next;
        usedProviderIds.add(next);
        providers.push({ ...provider, id: next });
      } else {
        conflicts.push({ kind: 'provider', id: provider.id, reason: 'exists' });
        providers.push(provider);
      }
    } else {
      usedProviderIds.add(provider.id);
      providers.push(provider);
    }
  }
  const models: ModelDocument[] = [];
  for (const model of imported.models) {
    const mappedProvider = providerMap[model.provider] ?? model.provider;
    const key = `${mappedProvider}/${model.id}`;
    if (existingModelKeys.has(key)) {
      if (policy === 'new-ids') {
        if (generateId === undefined) {
          return portabilityFailure('missing-id-generator');
        }
        const next = generateId();
        if (!ID_PATTERN.test(next)) {
          return portabilityFailure('invalid-document', { detail: 'generated-model-id' });
        }
        models.push({
          ...model,
          provider: mappedProvider,
          id: next,
          wireId: model.wireId ?? model.id,
        });
      } else {
        conflicts.push({ kind: 'model', id: key, reason: 'exists' });
        models.push({ ...model, provider: mappedProvider });
      }
    } else {
      models.push({ ...model, provider: mappedProvider });
    }
  }
  const changed = imported.providers.length > 0 || imported.models.length > 0;
  if (conflicts.length > 0) {
    return {
      ok: true,
      value: {
        conflicts: sortedConflicts(conflicts),
        catalog: null,
        providers,
        models,
        providerMap,
        expectedRevision: stored?.revision ?? null,
        changed,
      },
    };
  }
  if (!changed) {
    return {
      ok: true,
      value: {
        conflicts: [],
        catalog: existing,
        providers: [],
        models: [],
        providerMap,
        expectedRevision: stored?.revision ?? null,
        changed: false,
      },
    };
  }
  const merged = parseConfigCatalogDocument({
    schemaVersion: 2,
    providers: [...existing.providers, ...providers],
    models: [...existing.models, ...models],
  });
  if (!merged.ok) {
    return portabilityFailure('invalid-document', { detail: 'catalog-merge' });
  }
  return {
    ok: true,
    value: {
      conflicts: [],
      catalog: merged.value,
      providers,
      models,
      providerMap,
      expectedRevision: stored?.revision ?? null,
      changed: true,
    },
  };
}

function catalogSummary(
  catalog: ConfigCatalog,
  droppedCredentialCount: number,
): NonNullable<ImportPreviewSummary['catalog']> {
  return {
    providers: catalog.providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      api: provider.api,
      modelCount: catalog.models.filter((model) => model.provider === provider.id).length,
    })),
    models: catalog.models.map((model) => ({
      provider: model.provider,
      id: model.id,
      ...(model.wireId === undefined ? {} : { wireId: model.wireId }),
      ...(model.name === undefined ? {} : { name: model.name }),
    })),
    droppedCredentialCount,
  };
}

function emptyCatalog(): ConfigCatalog {
  return { schemaVersion: 2, providers: [], models: [] };
}

async function planWorkspaceArchive(
  store: ArchiveStore,
  request: Extract<ImportRequest, { kind: 'workspace-archive' }>,
): Promise<PortabilityResult<ImportPlan>> {
  const limits = resolveArchiveLimits(request.limits);
  const read = readArchive(request.archive, limits);
  if (!read.ok) {
    return read;
  }
  const scanned = scanArchiveTextEntries(read.value);
  if (!scanned.ok) {
    return scanned;
  }
  const parsed = parseWorkspaceArchiveEntries(read.value, limits);
  if (!parsed.ok) {
    return parsed;
  }
  const sanitizedWorkspace = sanitizeImportedWorkspace(parsed.value.workspace);
  if (!sanitizedWorkspace.ok) {
    return sanitizedWorkspace;
  }
  const sanitizedCatalog = sanitizeImportedCatalog(parsed.value.catalog);
  if (!sanitizedCatalog.ok) {
    return sanitizedCatalog;
  }
  const policy = request.conflictPolicy ?? 'reject';
  const generateId = request.generateId;
  const existingWorkspaces = await store.list();
  const existingWorkspaceIds = new Set(
    existingWorkspaces.map((workspace) => workspace.document.workspace_id),
  );
  const existingMemoryIds = new Set((await store.listMemoryRefs()).map((ref) => ref.memoryId));

  const conflicts: ImportConflict[] = [];
  const remappedMemoryIds: Record<string, string> = {};
  let workspaceId = parsed.value.workspace.workspace_id;
  const workspaceConflict = existingWorkspaceIds.has(workspaceId);
  if (workspaceConflict) {
    if (policy === 'new-ids' && generateId !== undefined) {
      const next = generateId();
      const candidate = sanitizeImportedWorkspace(parsed.value.workspace, { workspaceId: next });
      if (!candidate.ok || next === workspaceId || existingWorkspaceIds.has(next)) {
        return portabilityFailure('invalid-document', { detail: 'generated-workspace-id' });
      }
      workspaceId = next;
    } else if (policy === 'new-ids' && generateId === undefined) {
      return portabilityFailure('missing-id-generator');
    } else {
      conflicts.push({
        kind: 'workspace',
        id: parsed.value.workspace.workspace_id,
        reason: 'exists',
      });
    }
  }
  const adjustedWorkspace = sanitizeImportedWorkspace(parsed.value.workspace, { workspaceId });
  if (!adjustedWorkspace.ok) {
    return adjustedWorkspace;
  }
  const finalWorkspace = adjustedWorkspace.value;

  const adjustedMemories: { memoryId: string; document: string }[] = [];
  for (const memory of parsed.value.memories) {
    let memoryId = memory.memoryId;
    if (existingMemoryIds.has(memoryId)) {
      if (policy === 'new-ids' && generateId !== undefined) {
        const next = generateId();
        if (!RECORD_ID_PATTERN.test(next) || existingMemoryIds.has(next)) {
          return portabilityFailure('invalid-document', { detail: 'generated-memory-id' });
        }
        remappedMemoryIds[memory.memoryId] = next;
        memoryId = next;
      } else if (policy === 'new-ids' && generateId === undefined) {
        return portabilityFailure('missing-id-generator');
      } else {
        conflicts.push({ kind: 'memory', id: memory.memoryId, reason: 'exists' });
      }
    }
    const candidateDoc = parseMemoryDocument({
      ...memory.document,
      id: memoryId,
      scope: { kind: 'workspace', workspaceId },
    });
    if (!candidateDoc.ok) {
      return portabilityFailure('invalid-document', { detail: 'memory-rewrite' });
    }
    adjustedMemories.push({
      memoryId,
      document: encodeMemoryDocument(candidateDoc.value),
    });
  }

  const catalogResolution = await resolveCatalogMerge(
    store,
    sanitizedCatalog.value.catalog,
    policy,
    generateId,
  );
  if (!catalogResolution.ok) {
    return catalogResolution;
  }
  conflicts.push(...catalogResolution.value.conflicts);

  const includeAttachments = request.includeAttachments === true;
  const includedAttachments = includeAttachments ? parsed.value.attachments : [];
  const unresolved = conflicts.length > 0;
  const batch: WorkspaceImportBatch | null = unresolved
    ? null
    : {
        workspaceId,
        workspace: { mode: 'create', document: finalWorkspace },
        sessions: parsed.value.sessions.map((session) => ({
          sessionId: session.sessionId,
          payload: session.payload,
        })),
        memories: adjustedMemories,
        ...(includedAttachments.length > 0
          ? {
              attachments: includedAttachments.map((attachment) => ({
                sessionId: attachment.sessionId,
                attachmentId: attachment.attachmentId,
                metadata: attachment.metadata,
                original: attachment.original,
                thumbnail: attachment.thumbnail,
              })),
            }
          : {}),
        ...(catalogResolution.value.changed && catalogResolution.value.catalog !== null
          ? {
              catalog: {
                catalog: catalogResolution.value.catalog,
                expectedRevision: catalogResolution.value.expectedRevision,
              },
            }
          : {}),
      };

  const sessionBytes = new Map(
    parsed.value.sessions.map((session) => [session.sessionId, session.payload.length]),
  );
  const sessionOpaque = new Map(
    parsed.value.sessions.map((session) => [session.sessionId, session.opaqueLineCount]),
  );
  const memoryBytes = new Map<string, number>();
  for (const memory of parsed.value.memories) {
    memoryBytes.set(memory.memoryId, encodeMemoryDocument(memory.document).length);
  }
  const warnings: string[] = ['imports-grant-no-authority', 'trust-untrusted', 'lan-consent-off'];
  if (sanitizedCatalog.value.removedCredentialSlotCount > 0) {
    warnings.push('credentials-stripped');
  }
  if (sanitizedCatalog.value.catalog.providers.length > 0) {
    warnings.push('explicit-reconnect-required');
  }
  if (parsed.value.attachments.length > 0 && !includeAttachments) {
    warnings.push('attachments-excluded');
  }
  if (includeAttachments && includedAttachments.length > 0) {
    warnings.push('attachments-included-explicit');
  }
  if (parsed.value.opaqueLineCount > 0) {
    warnings.push('known-pi-opaque-lines-retained');
  }
  if ((workspaceConflict && policy === 'new-ids') || Object.keys(remappedMemoryIds).length > 0) {
    warnings.push('conflicts-resolved-with-new-ids');
  }
  const totalBytes = parsed.value.files.reduce((sum, file) => sum + file.bytes, 0);
  const preview: ImportPreview = {
    kind: 'workspace-archive',
    sourceName: safeSourceName('workspace.zip'),
    canCommit: !unresolved,
    target: { workspaceId, workspaceName: finalWorkspace.name },
    summary: {
      workspace: {
        id: workspaceId,
        name: finalWorkspace.name,
        projectCount: finalWorkspace.projects.length,
        sessionCount: finalWorkspace.sessionIndex.length,
        memoryCount: parsed.value.memories.length,
        providerCount: sanitizedCatalog.value.catalog.providers.length,
        modelCount: sanitizedCatalog.value.catalog.models.length,
        profileCount: parsed.value.profiles.length,
        opaqueLineCount: parsed.value.opaqueLineCount,
      },
      projects: finalWorkspace.projects.map((project) => ({
        id: project.id,
        name: project.name,
        archived: project.archived,
        sessionCount: finalWorkspace.sessionIndex.filter((entry) => entry.projectId === project.id)
          .length,
      })),
      sessions: finalWorkspace.sessionIndex.map((entry) => ({
        id: entry.id,
        title: entry.title,
        projectId: entry.projectId,
        archived: entry.archived,
        opaqueLineCount: sessionOpaque.get(entry.id) ?? 0,
        bytes: sessionBytes.get(entry.id) ?? 0,
      })),
      memories: parsed.value.memories.map((memory) => ({
        id: memory.memoryId,
        title: memory.document.title,
        bytes: memoryBytes.get(memory.memoryId) ?? 0,
      })),
      prompts: parsed.value.prompts.map((prompt) => ({
        path: prompt.path,
        bytes: prompt.text.length,
      })),
      profiles: parsed.value.profiles.map((profile) => ({
        profileId: profile.profile_id,
        name: profile.name,
      })),
      catalog: catalogSummary(
        sanitizedCatalog.value.catalog,
        sanitizedCatalog.value.removedCredentialSlotCount,
      ),
      files: parsed.value.files,
      attachments: {
        presentCount: parsed.value.attachments.length,
        included: includeAttachments,
        entries: parsed.value.attachments.map((attachment) => ({
          sessionId: attachment.sessionId,
          attachmentId: attachment.attachmentId,
          filename: attachment.metadata.filename,
          byteLength: attachment.metadata.byteLength,
        })),
        totalBytes: parsed.value.attachments.reduce(
          (sum, attachment) => sum + attachment.metadata.byteLength,
          0,
        ),
      },
      totals: { entries: parsed.value.files.length, uncompressedBytes: totalBytes },
    },
    conflicts: sortedConflicts(conflicts),
    warnings,
    secretScan: { clean: true },
    noWritesUntilConfirm: true,
  };
  return {
    ok: true,
    value: {
      preview,
      batch,
      resultInfo: {
        workspaceId,
        sessionIds: parsed.value.sessions.map((session) => session.sessionId),
        memoryIds: adjustedMemories.map((memory) => memory.memoryId),
        attachmentIds: includedAttachments.map((attachment) => attachment.attachmentId),
        providerIds: catalogResolution.value.providers.map((provider) => provider.id),
        modelIds: catalogResolution.value.models.map((model) => `${model.provider}/${model.id}`),
        remapped: {
          ...(workspaceConflict && workspaceId !== parsed.value.workspace.workspace_id
            ? { workspaceId }
            : {}),
          ...(Object.keys(remappedMemoryIds).length > 0 ? { memoryIds: remappedMemoryIds } : {}),
          ...(Object.keys(catalogResolution.value.providerMap).length > 0
            ? { providerIds: catalogResolution.value.providerMap }
            : {}),
        },
      },
    },
  };
}

async function planPiSession(
  store: ArchiveStore,
  request: Extract<ImportRequest, { kind: 'pi-session' }>,
): Promise<PortabilityResult<ImportPlan>> {
  const fallbackId = (() => {
    const dot = request.filename.lastIndexOf('.');
    const stem = dot > 0 ? request.filename.slice(0, dot) : request.filename;
    return RECORD_ID_PATTERN.test(stem) ? stem : undefined;
  })();
  const parsed = parsePiSessionImport({
    bytes: request.bytes,
    ...(fallbackId === undefined ? {} : { fallbackId }),
  });
  if (!parsed.ok) {
    return parsed;
  }
  const scanned = scanText(parsed.value.payload);
  if (!scanned.ok) {
    return scanned;
  }
  const target = await loadWorkspace(store, request.targetWorkspaceId);
  if (!target.ok) {
    return target;
  }
  const workspace = target.value.document;
  const projectId = request.targetProjectId ?? workspace.defaultProjectId;
  const project = workspace.projects.find((candidate) => candidate.id === projectId);
  if (project === undefined || project.archived) {
    return portabilityFailure('invalid-document', { detail: 'target-project' });
  }
  const policy = request.conflictPolicy ?? 'reject';
  const existingIds = new Set(workspace.sessionIndex.map((entry) => entry.id));
  let sessionId = parsed.value.sessionId;
  const conflicts: ImportConflict[] = [];
  const remapped: Record<string, string> = {};
  if (existingIds.has(sessionId)) {
    if (policy === 'new-ids' && request.generateId !== undefined) {
      const next = request.generateId();
      if (!RECORD_ID_PATTERN.test(next) || existingIds.has(next)) {
        return portabilityFailure('invalid-document', { detail: 'generated-session-id' });
      }
      remapped[sessionId] = next;
      sessionId = next;
    } else if (policy === 'new-ids') {
      return portabilityFailure('missing-id-generator');
    } else {
      conflicts.push({
        kind: 'session',
        id: parsed.value.sessionId,
        targetWorkspaceId: workspace.workspace_id,
        reason: 'exists',
      });
    }
  }
  const nextDocumentResult = parseWorkspaceDocument({
    ...workspace,
    sessionIndex: [
      ...workspace.sessionIndex,
      {
        id: sessionId,
        title: parsed.value.title,
        updatedAt: parsed.value.updatedAt,
        archived: false,
        projectId,
      },
    ],
  });
  if (!nextDocumentResult.ok) {
    return portabilityFailure('invalid-document', { detail: 'session-index-update' });
  }
  const unresolved = conflicts.length > 0;
  const batch: WorkspaceImportBatch | null = unresolved
    ? null
    : {
        workspaceId: workspace.workspace_id,
        workspace: {
          mode: 'update',
          document: nextDocumentResult.value,
          expectedRevision: target.value.revision,
        },
        sessions: [{ sessionId, payload: parsed.value.payload }],
      };
  const warnings: string[] = ['imports-grant-no-authority'];
  if (parsed.value.opaqueLineCount > 0) {
    warnings.push('known-pi-opaque-lines-retained');
  }
  if (Object.keys(remapped).length > 0) {
    warnings.push('conflicts-resolved-with-new-ids');
  }
  const preview: ImportPreview = {
    kind: 'pi-session',
    sourceName: safeSourceName(request.filename),
    canCommit: !unresolved,
    target: {
      workspaceId: workspace.workspace_id,
      workspaceName: workspace.name,
      projectId: project.id,
      projectName: project.name,
    },
    summary: {
      sessions: [
        {
          id: sessionId,
          title: parsed.value.title,
          projectId,
          archived: false,
          opaqueLineCount: parsed.value.opaqueLineCount,
          bytes: parsed.value.payload.length,
        },
      ],
    },
    conflicts: sortedConflicts(conflicts),
    warnings,
    secretScan: { clean: true },
    noWritesUntilConfirm: true,
  };
  return {
    ok: true,
    value: {
      preview,
      batch,
      resultInfo: {
        workspaceId: workspace.workspace_id,
        sessionIds: [sessionId],
        ...(Object.keys(remapped).length > 0 ? { remapped: { sessionIds: remapped } } : {}),
      },
    },
  };
}

async function planPiModels(
  store: ArchiveStore,
  request: Extract<ImportRequest, { kind: 'pi-models' }>,
): Promise<PortabilityResult<ImportPlan>> {
  const parsed = parsePiModelsJson(request.bytes);
  if (!parsed.ok) {
    return parsed;
  }
  const sanitized = sanitizeImportedCatalog(parsed.value.catalog);
  if (!sanitized.ok) {
    return sanitized;
  }
  const policy = request.conflictPolicy ?? 'reject';
  const resolution = await resolveCatalogMerge(
    store,
    sanitized.value.catalog,
    policy,
    request.generateId,
  );
  if (!resolution.ok) {
    return resolution;
  }
  const unresolved = resolution.value.conflicts.length > 0;
  const batch: WorkspaceImportBatch | null =
    unresolved || resolution.value.catalog === null
      ? null
      : {
          ...(resolution.value.changed
            ? {
                catalog: {
                  catalog: resolution.value.catalog,
                  expectedRevision: resolution.value.expectedRevision,
                },
              }
            : {}),
        };
  const warnings = ['imports-grant-no-authority', 'lan-consent-off', 'no-secret-values'];
  if (parsed.value.droppedCredentialCount > 0 || sanitized.value.removedCredentialSlotCount > 0) {
    warnings.push('credentials-dropped-count-only');
  }
  if (resolution.value.providers.length > 0) {
    warnings.push('explicit-reconnect-required');
  }
  if (Object.keys(resolution.value.providerMap).length > 0) {
    warnings.push('conflicts-resolved-with-new-ids');
  }
  const preview: ImportPreview = {
    kind: 'pi-models',
    sourceName: safeSourceName(request.filename),
    canCommit: !unresolved,
    target: {},
    summary: {
      catalog: catalogSummary(
        resolution.value.catalog === null
          ? {
              schemaVersion: 2,
              providers: [...resolution.value.providers],
              models: [...resolution.value.models],
            }
          : resolution.value.catalog,
        parsed.value.droppedCredentialCount + sanitized.value.removedCredentialSlotCount,
      ),
    },
    conflicts: sortedConflicts(resolution.value.conflicts),
    warnings,
    secretScan: { clean: true },
    noWritesUntilConfirm: true,
  };
  return {
    ok: true,
    value: {
      preview,
      batch,
      resultInfo: {
        providerIds: resolution.value.providers.map((provider) => provider.id),
        modelIds: resolution.value.models.map((model) => `${model.provider}/${model.id}`),
        ...(Object.keys(resolution.value.providerMap).length > 0
          ? { remapped: { providerIds: resolution.value.providerMap } }
          : {}),
      },
    },
  };
}

async function planPrompt(
  store: ArchiveStore,
  request: Extract<ImportRequest, { kind: 'prompt' }>,
): Promise<PortabilityResult<ImportPlan>> {
  const parsed = parsePromptFile(request.filename, request.bytes);
  if (!parsed.ok) {
    return parsed;
  }
  const target = await loadWorkspace(store, request.targetWorkspaceId);
  if (!target.ok) {
    return target;
  }
  const workspace = target.value.document;
  const field = parsed.value.targetField;
  const existing =
    field === 'systemPrompt'
      ? (workspace.systemPrompt ?? '')
      : field === 'agentsMd'
        ? (workspace.instructions.agentsMd ?? '')
        : (workspace.instructions.notes ?? '');
  const policy = request.conflictPolicy ?? 'reject';
  const conflicts: ImportConflict[] = [];
  if (existing.length > 0 && policy !== 'replace') {
    conflicts.push({
      kind: 'prompt',
      id: parsed.value.promptId,
      targetWorkspaceId: workspace.workspace_id,
      reason: 'occupied',
    });
  }
  const nextDocumentInput: WorkspaceDocument = {
    ...workspace,
    ...(field === 'systemPrompt'
      ? { systemPrompt: parsed.value.text }
      : {
          instructions: {
            ...workspace.instructions,
            ...(field === 'agentsMd' ? { agentsMd: parsed.value.text } : {}),
            ...(field === 'notes' ? { notes: parsed.value.text } : {}),
          },
        }),
  };
  const nextDocument = parseWorkspaceDocument(nextDocumentInput);
  if (!nextDocument.ok) {
    return portabilityFailure('invalid-document', { detail: 'prompt-update' });
  }
  const unresolved = conflicts.length > 0;
  const batch: WorkspaceImportBatch | null = unresolved
    ? null
    : {
        workspaceId: workspace.workspace_id,
        workspace: {
          mode: 'update',
          document: nextDocument.value,
          expectedRevision: target.value.revision,
        },
      };
  const preview: ImportPreview = {
    kind: 'prompt',
    sourceName: safeSourceName(request.filename),
    canCommit: !unresolved,
    target: { workspaceId: workspace.workspace_id, workspaceName: workspace.name },
    summary: {
      prompts: [
        {
          path: parsed.value.filename,
          targetField: field,
          bytes: parsed.value.byteLength,
        },
      ],
    },
    conflicts: sortedConflicts(conflicts),
    warnings: ['imports-grant-no-authority', 'prompt-projection'],
    secretScan: { clean: true },
    noWritesUntilConfirm: true,
  };
  return {
    ok: true,
    value: {
      preview,
      batch,
      resultInfo: { workspaceId: workspace.workspace_id },
    },
  };
}

async function planProfile(
  store: ArchiveStore,
  request: Extract<ImportRequest, { kind: 'profile' | 'model-profile' }>,
): Promise<PortabilityResult<ImportPlan>> {
  const parsed = parseProfileOrModelProfile(request.bytes);
  if (!parsed.ok) {
    return parsed;
  }
  const profiles: ProfileDocument[] = [];
  for (const profile of parsed.value.profiles) {
    const sanitized = sanitizeImportedProfile(profile);
    if (!sanitized.ok) {
      return sanitized;
    }
    if (sanitized.value.systemPrompt !== null && sanitized.value.systemPrompt.length > 0) {
      const scanned = scanText(sanitized.value.systemPrompt);
      if (!scanned.ok) {
        return scanned;
      }
    }
    profiles.push(sanitized.value);
  }
  const policy = request.conflictPolicy ?? 'reject';
  const conflicts: ImportConflict[] = [];
  for (const profile of profiles) {
    if (resolveUseCase(profile.profile_id).ok) {
      conflicts.push({ kind: 'profile', id: profile.profile_id, reason: 'built-in' });
    }
  }
  let catalogResolution: CatalogResolution | undefined;
  if (parsed.value.catalog !== null) {
    const sanitizedCatalog = sanitizeImportedCatalog(parsed.value.catalog);
    if (!sanitizedCatalog.ok) {
      return sanitizedCatalog;
    }
    const resolved = await resolveCatalogMerge(
      store,
      sanitizedCatalog.value.catalog,
      policy,
      request.generateId,
    );
    if (!resolved.ok) {
      return resolved;
    }
    catalogResolution = resolved.value;
    conflicts.push(...resolved.value.conflicts);
  }

  let workspaceDocument: WorkspaceDocument | undefined;
  let workspaceRevision: number | undefined;
  let appliedPrompt = false;
  const targetWorkspaceId = request.targetWorkspaceId;
  if (targetWorkspaceId !== undefined) {
    const target = await loadWorkspace(store, targetWorkspaceId);
    if (!target.ok) {
      return target;
    }
    workspaceDocument = target.value.document;
    workspaceRevision = target.value.revision;
    const promptProfile = profiles.find(
      (profile) => profile.systemPrompt !== null && profile.systemPrompt.length > 0,
    );
    if (promptProfile !== undefined && promptProfile.systemPrompt !== null) {
      const existing = workspaceDocument.systemPrompt ?? '';
      if (existing.length > 0 && policy !== 'replace') {
        conflicts.push({
          kind: 'prompt',
          id: 'systemPrompt',
          targetWorkspaceId: workspaceDocument.workspace_id,
          reason: 'occupied',
        });
      } else {
        const updated = parseWorkspaceDocument({
          ...workspaceDocument,
          systemPrompt: promptProfile.systemPrompt,
        });
        if (!updated.ok) {
          return portabilityFailure('invalid-document', { detail: 'profile-prompt-update' });
        }
        workspaceDocument = updated.value;
        appliedPrompt = true;
      }
    }
  } else if (!parsed.value.isProjection) {
    return portabilityFailure('invalid-document', { detail: 'target-workspace' });
  }

  const unresolved = conflicts.length > 0;
  const batch: WorkspaceImportBatch | null = unresolved
    ? null
    : {
        ...(workspaceDocument !== undefined && appliedPrompt
          ? {
              workspaceId: workspaceDocument.workspace_id,
              workspace: {
                mode: 'update' as const,
                document: workspaceDocument,
                expectedRevision: workspaceRevision!,
              },
            }
          : {}),
        ...(parsed.value.catalog !== null &&
        catalogResolution !== undefined &&
        catalogResolution.catalog !== null &&
        catalogResolution.changed
          ? {
              catalog: {
                catalog: catalogResolution.catalog,
                expectedRevision: catalogResolution.expectedRevision,
              },
            }
          : {}),
      };
  const warnings = ['imports-grant-no-authority', 'authority-sanitized'];
  if (
    parsed.value.droppedCredentialCount > 0 ||
    (catalogResolution !== undefined && catalogResolution.providers.length > 0)
  ) {
    if (
      parsed.value.catalog !== null &&
      catalogResolution !== undefined &&
      catalogResolution.providers.length >= 0
    ) {
      warnings.push('credentials-stripped');
    }
  }
  if (parsed.value.catalog !== null) {
    warnings.push('explicit-reconnect-required');
  }
  if (!appliedPrompt) {
    warnings.push('profile-prompt-not-applied');
  }
  if (conflicts.some((conflict) => conflict.kind === 'profile' && conflict.reason === 'built-in')) {
    warnings.push('built-in-profile-id-conflict');
  }
  const preview: ImportPreview = {
    kind: 'profile',
    sourceName: safeSourceName(request.filename),
    canCommit: !unresolved || (conflicts.length > 0 && false),
    target:
      workspaceDocument === undefined
        ? {}
        : { workspaceId: workspaceDocument.workspace_id, workspaceName: workspaceDocument.name },
    summary: {
      profiles: profiles.map((profile) => ({
        profileId: profile.profile_id,
        name: profile.name,
      })),
      ...(parsed.value.catalog !== null && catalogResolution !== undefined
        ? {
            catalog: catalogSummary(
              catalogResolution.catalog ?? emptyCatalog(),
              parsed.value.droppedCredentialCount,
            ),
          }
        : {}),
      ...(appliedPrompt && workspaceDocument?.systemPrompt !== undefined
        ? {
            prompts: [
              {
                path: 'workspace-system',
                targetField: 'systemPrompt',
                bytes: workspaceDocument.systemPrompt.length,
              },
            ],
          }
        : {}),
    },
    conflicts: sortedConflicts(conflicts),
    warnings,
    secretScan: { clean: true },
    noWritesUntilConfirm: true,
  };
  return {
    ok: true,
    value: {
      preview,
      batch,
      resultInfo: {
        ...(workspaceDocument === undefined ? {} : { workspaceId: workspaceDocument.workspace_id }),
        ...(catalogResolution === undefined
          ? {}
          : {
              providerIds: catalogResolution.providers.map((provider) => provider.id),
              modelIds: catalogResolution.models.map((model) => `${model.provider}/${model.id}`),
              ...(Object.keys(catalogResolution.providerMap).length > 0
                ? { remapped: { providerIds: catalogResolution.providerMap } }
                : {}),
            }),
      },
    },
  };
}

async function planImport(
  store: ArchiveStore,
  request: ImportRequest,
): Promise<PortabilityResult<ImportPlan>> {
  switch (request.kind) {
    case 'workspace-archive':
      return planWorkspaceArchive(store, request);
    case 'pi-session':
      return planPiSession(store, request);
    case 'pi-models':
      return planPiModels(store, request);
    case 'prompt':
      return planPrompt(store, request);
    case 'profile':
    case 'model-profile':
      return planProfile(store, request);
    default:
      return portabilityFailure('invalid-format');
  }
}

/** Build and validate the honest preview; performs zero store writes/network. */
export async function previewImport(
  store: ArchiveStore,
  request: ImportRequest,
): Promise<PortabilityResult<ImportPreview>> {
  const planned = await planImport(store, request);
  if (!planned.ok) {
    return planned;
  }
  return { ok: true, value: planned.value.preview };
}

/** Commit one validated, explicitly confirmed import atomically. */
export async function confirmImport(
  store: ArchiveStore,
  request: ImportRequest,
): Promise<PortabilityResult<ImportCommitResult>> {
  if (request.confirmed !== true) {
    return portabilityFailure('not-confirmed');
  }
  const planned = await planImport(store, request);
  if (!planned.ok) {
    return planned;
  }
  const plan = planned.value;
  if (plan.preview.conflicts.length > 0 || plan.batch === null) {
    return portabilityFailure('conflict', { conflicts: plan.preview.conflicts });
  }
  let committed;
  try {
    committed = await store.commitImport(plan.batch);
  } catch (error) {
    if (error instanceof Conflict) {
      return portabilityFailure('conflict', { detail: 'commit-conflict' });
    }
    return portabilityFailure('invalid-document', { detail: 'commit-failed' });
  }
  const result: ImportCommitResult = {
    kind: plan.preview.kind,
    preview: plan.preview,
    ...plan.resultInfo,
    ...(committed.workspace === undefined
      ? {}
      : {
          workspaceId: committed.workspace.document.workspace_id,
          workspaceRevision: committed.workspace.revision,
        }),
    ...(committed.catalog === undefined ? {} : { catalogRevision: committed.catalog.revision }),
    sessionIds: committed.sessionIds,
    memoryIds: committed.memoryIds,
    attachmentIds: committed.attachmentIds,
  };
  return { ok: true, value: result };
}

/** Fixed error projection helper for shells/tests that render conflicts. */
export function importConflictSummary(error: PortabilityError): readonly ImportConflict[] {
  return error.conflicts ?? [];
}
