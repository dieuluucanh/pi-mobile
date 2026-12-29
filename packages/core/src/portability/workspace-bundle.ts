/**
 * Deterministic logical `workspace.zip` builder and parser (plan step 21).
 *
 * The logical archive shape is the Director/ADR 0007 shape:
 *   workspace.json
 *   sessions/<sessionId>.jsonl
 *   memory/<memoryId>.md
 *   prompts/...                      (read-only projections of workspace prompts)
 *   config/model-profile.json        (secret-free catalog + validated profiles)
 *   attachments/...                  (only by explicit opt-in; validated bytes)
 *
 * This module works on logical entries and has no ZIP or platform dependency:
 * the storage archive container turns entries into bounded ZIP bytes.
 */
import { buildArchiveConfigProjection, parseArchiveConfigProjection } from './config-projection.js';
import {
  classifyArchivePath,
  validateArchiveEntries,
  validateUncompressedEntries,
} from './archive-paths.js';
import { decodeUtf8Strict, encodeUtf8Strict } from './utf8.js';
import {
  parseAttachmentMetadata,
  sha256Hex,
  validateAttachmentCandidate,
  type AttachmentMetadata,
} from '../attachments/index.js';
import type { ConfigCatalog, ProfileDocument, WorkspaceDocument } from '../contracts/schema.js';
import { parseWorkspaceDocument } from '../contracts/parse.js';
import { decodeMemoryDocument, encodeMemoryDocument, memoryLogicalPath } from '../memory/codec.js';
import type { MemoryRecordDocument } from '../contracts/schema.js';
import { decodePiSession } from '../pi/session.js';
import { providerCredentialRefs } from '../providers/rules.js';
import {
  isCleanScanResult,
  scanExportText,
  type ScanRefusalCode,
  type ScanRuleId,
} from '../security/export-scan.js';
import {
  portabilityErrorFromContract,
  portabilityFailure,
  resolveArchiveLimits,
  type ArchiveEntry,
  type ArchiveEntryKind,
  type ArchiveLimits,
  type PortabilityResult,
} from './types.js';

export const WORKSPACE_ARCHIVE_FILENAME = 'workspace.zip' as const;

export interface WorkspaceArchiveSessionInput {
  readonly sessionId: string;
  readonly payload: string;
}

export interface WorkspaceArchiveAttachmentInput {
  readonly sessionId: string;
  readonly attachmentId: string;
  readonly metadata: AttachmentMetadata;
  readonly original: Uint8Array;
  readonly thumbnail: Uint8Array | null;
}

export interface WorkspaceArchiveAvailableAttachment {
  readonly sessionId: string;
  readonly attachmentId: string;
  readonly filename: string;
  readonly byteLength: number;
  readonly sha256: string;
}

export interface WorkspaceArchiveBuildInput {
  readonly workspace: WorkspaceDocument;
  readonly sessions: readonly WorkspaceArchiveSessionInput[];
  readonly memories: readonly MemoryRecordDocument[];
  readonly catalog: ConfigCatalog;
  readonly profiles?: readonly ProfileDocument[];
  readonly includeAttachments?: boolean;
  readonly attachments?: readonly WorkspaceArchiveAttachmentInput[];
  readonly availableAttachments?: readonly WorkspaceArchiveAvailableAttachment[];
  readonly limits?: Partial<ArchiveLimits>;
}

export interface WorkspaceArchivePreviewFile {
  readonly path: string;
  readonly kind: ArchiveEntryKind;
  readonly bytes: number;
  readonly leavesEncryption: true;
}

export interface WorkspaceArchiveProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
  readonly sessionCount: number;
}

export interface WorkspaceArchiveSessionSummary {
  readonly id: string;
  readonly title: string;
  readonly projectId: string;
  readonly archived: boolean;
  readonly bytes: number;
}

export interface WorkspaceArchiveAttachmentEntrySummary {
  readonly sessionId: string;
  readonly attachmentId: string;
  readonly filename: string;
  readonly byteLength: number;
  readonly sha256: string;
}

export interface WorkspaceArchiveAttachmentOption {
  readonly requested: boolean;
  readonly availableCount: number;
  readonly includedCount: number;
  readonly entries: readonly WorkspaceArchiveAttachmentEntrySummary[];
  readonly totalBytes: number;
  readonly note:
    'none-present' | 'excluded-by-default' | 'included-by-opt-in' | 'requested-nothing-available';
}

export interface WorkspaceArchiveSecretsDisclosure {
  readonly secretValuesIncluded: false;
  readonly secretRefsIncluded: boolean;
  readonly providerIdsWithRefs: readonly string[];
  readonly note: 'no-secret-values' | 'opaque-refs-only';
}

export interface WorkspaceArchivePreviewData {
  readonly filename: typeof WORKSPACE_ARCHIVE_FILENAME;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly projects: readonly WorkspaceArchiveProjectSummary[];
  readonly defaultProjectId: string;
  readonly lastActiveProjectId: string;
  readonly sessions: readonly WorkspaceArchiveSessionSummary[];
  readonly memoryCount: number;
  readonly promptCount: number;
  readonly providerCount: number;
  readonly modelCount: number;
  readonly profileCount: number;
  readonly files: readonly WorkspaceArchivePreviewFile[];
  readonly uncompressedBytes: number;
  readonly attachmentOption: WorkspaceArchiveAttachmentOption;
  readonly secrets: WorkspaceArchiveSecretsDisclosure;
  readonly leavesEncryption: readonly string[];
  readonly warnings: readonly string[];
  readonly scan: {
    readonly clean: true;
    readonly scannedEntries: number;
    readonly finalArtifactScanned: true;
  };
}

export interface WorkspaceArchiveBuildResult {
  readonly entries: readonly ArchiveEntry[];
  readonly preview: WorkspaceArchivePreviewData;
}

export interface ProjectedPrompt {
  readonly path: string;
  readonly text: string;
  readonly role:
    | 'workspace-system'
    | 'workspace-agents'
    | 'workspace-notes'
    | 'project-agents'
    | 'project-notes';
  readonly projectId?: string;
}

/** Deterministic read-only prompt projections of the workspace document. */
export function projectWorkspacePrompts(workspace: WorkspaceDocument): readonly ProjectedPrompt[] {
  const prompts: ProjectedPrompt[] = [];
  if (workspace.systemPrompt !== undefined && workspace.systemPrompt.length > 0) {
    prompts.push({
      path: 'prompts/workspace-system.md',
      text: workspace.systemPrompt,
      role: 'workspace-system',
    });
  }
  if (workspace.instructions.agentsMd !== null && workspace.instructions.agentsMd.length > 0) {
    prompts.push({
      path: 'prompts/workspace-agents.md',
      text: workspace.instructions.agentsMd,
      role: 'workspace-agents',
    });
  }
  if (workspace.instructions.notes !== null && workspace.instructions.notes.length > 0) {
    prompts.push({
      path: 'prompts/workspace-notes.md',
      text: workspace.instructions.notes,
      role: 'workspace-notes',
    });
  }
  const projects = [...workspace.projects].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  for (const project of projects) {
    if (project.instructions.agentsMd !== null && project.instructions.agentsMd.length > 0) {
      prompts.push({
        path: `prompts/projects/${project.id}/agents.md`,
        text: project.instructions.agentsMd,
        role: 'project-agents',
        projectId: project.id,
      });
    }
    if (project.instructions.notes !== null && project.instructions.notes.length > 0) {
      prompts.push({
        path: `prompts/projects/${project.id}/notes.md`,
        text: project.instructions.notes,
        role: 'project-notes',
        projectId: project.id,
      });
    }
  }
  return prompts;
}

function textEntry(
  path: string,
  text: string,
  limits: ArchiveLimits,
): PortabilityResult<ArchiveEntry> {
  const bytes = encodeUtf8Strict(text);
  if (bytes.length > limits.maxTextEntryBytes) {
    return portabilityFailure('entry-too-large', { path });
  }
  const scan = scanExportText({ completeness: 'complete', text });
  if (!isCleanScanResult(scan)) {
    if (scan.ok) {
      const ruleId: ScanRuleId | undefined = scan.findings[0]?.ruleId;
      return portabilityFailure('scan-finding', {
        path,
        ...(ruleId === undefined ? {} : { ruleId }),
      });
    }
    const scanCode: ScanRefusalCode = scan.refusal.code;
    return portabilityFailure('scan-refused', { path, scanCode });
  }
  return { ok: true, value: { path, bytes } };
}

function checksumAttachment(
  input: WorkspaceArchiveAttachmentInput,
): PortabilityResult<AttachmentMetadata> {
  const parsed = parseAttachmentMetadata(input.metadata);
  if (!parsed.ok) {
    return portabilityFailure(
      parsed.code === 'unsupported-version' ? 'unsupported-version' : 'attachment-invalid',
      { detail: 'attachment-metadata' },
    );
  }
  const metadata = parsed.value;
  if (metadata.attachmentId !== input.attachmentId) {
    return portabilityFailure('attachment-invalid', { detail: 'attachment-id' });
  }
  if (metadata.state !== 'sent' && metadata.state !== 'retained') {
    return portabilityFailure('attachment-invalid', { detail: 'attachment-state' });
  }
  const originalBytes = input.original;
  if (originalBytes.length !== metadata.byteLength) {
    return portabilityFailure('attachment-invalid', { detail: 'attachment-length' });
  }
  if (sha256Hex(originalBytes) !== metadata.sha256.toLowerCase()) {
    return portabilityFailure('attachment-invalid', { detail: 'attachment-hash' });
  }
  const validated = validateAttachmentCandidate(
    {
      attachmentId: metadata.attachmentId,
      filename: metadata.filename,
      declaredMimeType: metadata.mimeType,
      bytes: originalBytes,
      sizeHint: originalBytes.length,
    },
    { metadataStripGuaranteed: true },
  );
  if (!validated.ok) {
    return portabilityFailure('attachment-invalid', { detail: 'attachment-bytes' });
  }
  const descriptor = validated.value;
  if (
    descriptor.format !== metadata.format ||
    descriptor.mimeType !== metadata.mimeType ||
    descriptor.extension !== metadata.extension ||
    descriptor.byteLength !== metadata.byteLength ||
    descriptor.sha256 !== metadata.sha256.toLowerCase() ||
    (descriptor.dimensions?.width ?? null) !== (metadata.dimensions?.width ?? null) ||
    (descriptor.dimensions?.height ?? null) !== (metadata.dimensions?.height ?? null)
  ) {
    return portabilityFailure('attachment-invalid', { detail: 'attachment-descriptor' });
  }
  if (metadata.hasThumbnail) {
    if (input.thumbnail === null || input.thumbnail.length === 0) {
      return portabilityFailure('attachment-invalid', { detail: 'attachment-thumbnail' });
    }
  } else if (input.thumbnail !== null) {
    return portabilityFailure('attachment-invalid', { detail: 'attachment-thumbnail' });
  }
  return { ok: true, value: metadata };
}

/** Build deterministic logical workspace archive entries and honest preview data. */
export function buildWorkspaceArchive(
  input: WorkspaceArchiveBuildInput,
): PortabilityResult<WorkspaceArchiveBuildResult> {
  const limits = resolveArchiveLimits(input.limits);
  const parsedWorkspace = parseWorkspaceDocument(input.workspace);
  if (!parsedWorkspace.ok) {
    return {
      ok: false,
      error: portabilityErrorFromContract('invalid-document', parsedWorkspace.error),
    };
  }
  const workspace = parsedWorkspace.value;
  const indexById = new Map(workspace.sessionIndex.map((entry) => [entry.id, entry]));
  const sessionsById = new Map<string, WorkspaceArchiveSessionInput>();
  for (const session of input.sessions) {
    if (!indexById.has(session.sessionId) || sessionsById.has(session.sessionId)) {
      return portabilityFailure('invalid-document', { detail: 'session-set' });
    }
    sessionsById.set(session.sessionId, session);
  }
  if (sessionsById.size !== indexById.size) {
    return portabilityFailure('missing-required-file', { detail: 'session' });
  }

  const entries: ArchiveEntry[] = [];
  const fileKinds: ArchiveEntryKind[] = [];

  const workspaceText = `${JSON.stringify(workspace, null, 2)}\n`;
  const workspaceEntry = textEntry('workspace.json', workspaceText, limits);
  if (!workspaceEntry.ok) {
    return workspaceEntry;
  }
  entries.push(workspaceEntry.value);
  fileKinds.push('workspace');

  const sessionSummaries: WorkspaceArchiveSessionSummary[] = [];
  const sortedIndex = [...workspace.sessionIndex].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  for (const entry of sortedIndex) {
    const session = sessionsById.get(entry.id)!;
    const decoded = decodePiSession(session.payload);
    if (!decoded.ok) {
      return portabilityFailure(
        decoded.error.code === 'UnsupportedSessionVersion' &&
          decoded.error.detail === 'newer-version'
          ? 'unsupported-version'
          : 'invalid-document',
        { path: `sessions/${entry.id}.jsonl`, piCode: decoded.error.code },
      );
    }
    const payload = session.payload.endsWith('\n') ? session.payload : `${session.payload}\n`;
    const sessionEntry = textEntry(`sessions/${entry.id}.jsonl`, payload, limits);
    if (!sessionEntry.ok) {
      return sessionEntry;
    }
    entries.push(sessionEntry.value);
    fileKinds.push('session');
    sessionSummaries.push({
      id: entry.id,
      title: entry.title,
      projectId: entry.projectId,
      archived: entry.archived,
      bytes: sessionEntry.value.bytes.length,
    });
  }

  const memoryRecords = input.memories
    .filter(
      (record) =>
        record.scope.kind === 'workspace' && record.scope.workspaceId === workspace.workspace_id,
    )
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  for (const record of memoryRecords) {
    const text = encodeMemoryDocument(record);
    const decoded = decodeMemoryDocument(text);
    if (!decoded.ok || decoded.value.id !== record.id) {
      return portabilityFailure('invalid-document', { detail: 'memory-record' });
    }
    const path = memoryLogicalPath(record.id);
    const env = textEntry(path, text, limits);
    if (!env.ok) {
      return env;
    }
    entries.push(env.value);
    fileKinds.push('memory');
  }

  const projectedPrompts = projectWorkspacePrompts(workspace);
  for (const prompt of projectedPrompts) {
    const env = textEntry(prompt.path, prompt.text, limits);
    if (!env.ok) {
      return env;
    }
    entries.push(env.value);
    fileKinds.push('prompt');
  }

  const projection = buildArchiveConfigProjection(input.catalog, input.profiles ?? []);
  const configText = `${JSON.stringify(projection, null, 2)}\n`;
  const configEntry = textEntry('config/model-profile.json', configText, limits);
  if (!configEntry.ok) {
    return configEntry;
  }
  entries.push(configEntry.value);
  fileKinds.push('config');

  const includeAttachments = input.includeAttachments === true;
  const attachments = includeAttachments ? [...(input.attachments ?? [])] : [];
  attachments.sort((left, right) => {
    const leftKey = `${left.sessionId}/${left.attachmentId}`;
    const rightKey = `${right.sessionId}/${right.attachmentId}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  let attachmentTotalBytes = 0;
  const includedAttachmentSummaries: WorkspaceArchiveAttachmentEntrySummary[] = [];
  for (const attachment of attachments) {
    if (!indexById.has(attachment.sessionId)) {
      return portabilityFailure('attachment-invalid', { detail: 'attachment-session' });
    }
    const metadata = checksumAttachment(attachment);
    if (!metadata.ok) {
      return metadata;
    }
    const base = `attachments/${attachment.sessionId}/${attachment.attachmentId}`;
    const metadataText = `${JSON.stringify(metadata.value, null, 2)}\n`;
    const metadataEntry = textEntry(`${base}/metadata.json`, metadataText, limits);
    if (!metadataEntry.ok) {
      return metadataEntry;
    }
    entries.push(metadataEntry.value);
    fileKinds.push('attachment');
    entries.push({ path: `${base}/original`, bytes: attachment.original });
    fileKinds.push('attachment');
    attachmentTotalBytes += attachment.original.length;
    if (attachment.thumbnail !== null) {
      entries.push({ path: `${base}/thumbnail`, bytes: attachment.thumbnail });
      fileKinds.push('attachment');
      attachmentTotalBytes += attachment.thumbnail.length;
    }
    if (attachmentTotalBytes > limits.maxAttachmentTotalBytes) {
      return portabilityFailure('attachment-too-large');
    }
    includedAttachmentSummaries.push({
      sessionId: attachment.sessionId,
      attachmentId: attachment.attachmentId,
      filename: metadata.value.filename,
      byteLength: metadata.value.byteLength,
      sha256: metadata.value.sha256,
    });
  }

  const validatedEntries = validateArchiveEntries(entries, limits);
  if (!validatedEntries.ok) {
    return validatedEntries;
  }
  const uncompressed = validateUncompressedEntries(entries, limits);
  if (!uncompressed.ok) {
    return uncompressed;
  }

  const availableAttachments = [...(input.availableAttachments ?? [])];
  const attachmentSummaries: WorkspaceArchiveAttachmentEntrySummary[] = includeAttachments
    ? includedAttachmentSummaries
    : availableAttachments
        .map((entry) => ({
          sessionId: entry.sessionId,
          attachmentId: entry.attachmentId,
          filename: entry.filename,
          byteLength: entry.byteLength,
          sha256: entry.sha256,
        }))
        .sort((left, right) => {
          const leftKey = `${left.sessionId}/${left.attachmentId}`;
          const rightKey = `${right.sessionId}/${right.attachmentId}`;
          return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
        });
  const availableCount = includeAttachments
    ? includedAttachmentSummaries.length
    : attachmentSummaries.length;
  const attachmentNote: WorkspaceArchiveAttachmentOption['note'] =
    includeAttachments && includedAttachmentSummaries.length > 0
      ? 'included-by-opt-in'
      : includeAttachments && availableCount === 0
        ? 'requested-nothing-available'
        : attachmentSummaries.length === 0
          ? 'none-present'
          : 'excluded-by-default';

  const providerIdsWithRefs = input.catalog.providers
    .filter((provider) => providerCredentialRefs(provider).length > 0)
    .map((provider) => provider.id);
  const secretRefsIncluded = providerIdsWithRefs.length > 0;
  const files: WorkspaceArchivePreviewFile[] = entries.map((entry, indexValue) => ({
    path: entry.path,
    kind: fileKinds[indexValue]!,
    bytes: entry.bytes.length,
    leavesEncryption: true,
  }));
  const projects: WorkspaceArchiveProjectSummary[] = workspace.projects.map((project) => ({
    id: project.id,
    name: project.name,
    archived: project.archived,
    sessionCount: workspace.sessionIndex.filter((entry) => entry.projectId === project.id).length,
  }));

  const warnings: string[] = [
    'decrypted-workspace-data',
    'no-secret-values',
    secretRefsIncluded ? 'opaque-secret-refs-only' : 'no-secret-refs',
  ];
  if (includeAttachments && includedAttachmentSummaries.length > 0) {
    warnings.push('attachments-included-explicit');
  } else if (attachmentSummaries.length > 0) {
    warnings.push('attachments-excluded-by-default');
  }
  if (input.memories.some((record) => record.scope.kind === 'global')) {
    warnings.push('global-memory-excluded');
  }

  return {
    ok: true,
    value: {
      entries,
      preview: {
        filename: WORKSPACE_ARCHIVE_FILENAME,
        workspaceId: workspace.workspace_id,
        workspaceName: workspace.name,
        projects,
        defaultProjectId: workspace.defaultProjectId,
        lastActiveProjectId: workspace.lastActiveProjectId,
        sessions: sessionSummaries,
        memoryCount: memoryRecords.length,
        promptCount: projectedPrompts.length,
        providerCount: input.catalog.providers.length,
        modelCount: input.catalog.models.length,
        profileCount: (input.profiles ?? []).length,
        files,
        uncompressedBytes: uncompressed.value,
        attachmentOption: {
          requested: includeAttachments,
          availableCount,
          includedCount: includeAttachments ? includedAttachmentSummaries.length : 0,
          entries: attachmentSummaries,
          totalBytes: includeAttachments
            ? attachmentTotalBytes
            : attachmentSummaries.reduce((total, entry) => total + entry.byteLength, 0),
          note: attachmentNote,
        },
        secrets: {
          secretValuesIncluded: false,
          secretRefsIncluded,
          providerIdsWithRefs,
          note: secretRefsIncluded ? 'opaque-refs-only' : 'no-secret-values',
        },
        leavesEncryption: ['workspace', 'sessions', 'memory', 'prompts', 'config'],
        warnings,
        scan: {
          clean: true,
          scannedEntries: entries.filter(
            (entry) =>
              !entry.path.startsWith('attachments/') || entry.path.endsWith('/metadata.json'),
          ).length,
          finalArtifactScanned: true,
        },
      },
    },
  };
}

export interface ParsedWorkspaceArchiveSession {
  readonly sessionId: string;
  readonly payload: string;
  readonly opaqueLineCount: number;
}

export interface ParsedWorkspaceArchiveMemory {
  readonly memoryId: string;
  readonly document: MemoryRecordDocument;
}

export interface ParsedWorkspaceArchiveAttachment {
  readonly sessionId: string;
  readonly attachmentId: string;
  readonly metadata: AttachmentMetadata;
  readonly original: Uint8Array;
  readonly thumbnail: Uint8Array | null;
}

export interface ParsedWorkspaceArchivePrompt {
  readonly path: string;
  readonly text: string;
}

export interface ParsedWorkspaceArchive {
  readonly workspace: WorkspaceDocument;
  readonly sessions: readonly ParsedWorkspaceArchiveSession[];
  readonly memories: readonly ParsedWorkspaceArchiveMemory[];
  readonly catalog: ConfigCatalog;
  readonly profiles: readonly ProfileDocument[];
  readonly prompts: readonly ParsedWorkspaceArchivePrompt[];
  readonly attachments: readonly ParsedWorkspaceArchiveAttachment[];
  readonly files: readonly {
    readonly path: string;
    readonly kind: ArchiveEntryKind;
    readonly bytes: number;
  }[];
  readonly compressedBytes?: number;
  readonly opaqueLineCount: number;
}

function parseJsonText(bytes: Uint8Array, path: string): PortabilityResult<string> {
  const decoded = decodeUtf8Strict(bytes);
  if (!decoded.ok) {
    return portabilityFailure('invalid-utf8', { path });
  }
  return { ok: true, value: decoded.value };
}

function parseJsonDocument(bytes: Uint8Array, path: string): PortabilityResult<unknown> {
  const text = parseJsonText(bytes, path);
  if (!text.ok) {
    return text;
  }
  try {
    return { ok: true, value: JSON.parse(text.value) as unknown };
  } catch {
    return portabilityFailure('invalid-document', { path });
  }
}

/** Parse and validate one logical workspace archive before any store write. */
export function parseWorkspaceArchiveEntries(
  rawEntries: readonly ArchiveEntry[],
  limitOverrides?: Partial<ArchiveLimits>,
): PortabilityResult<ParsedWorkspaceArchive> {
  const limits = resolveArchiveLimits(limitOverrides);
  const validated = validateArchiveEntries(rawEntries, limits);
  if (!validated.ok) {
    return validated;
  }
  const uncompressed = validateUncompressedEntries(rawEntries, limits);
  if (!uncompressed.ok) {
    return uncompressed;
  }

  const byPath = new Map<string, ArchiveEntry>();
  const roles = new Map<string, ReturnType<typeof classifyArchivePath>>();
  for (const entry of rawEntries) {
    const role = classifyArchivePath(entry.path);
    if (!role.ok) {
      return role;
    }
    byPath.set(entry.path, entry);
    roles.set(entry.path, role);
  }

  const workspaceFile = byPath.get('workspace.json');
  if (workspaceFile === undefined) {
    return portabilityFailure('missing-required-file', { path: 'workspace.json' });
  }
  const workspaceJson = parseJsonDocument(workspaceFile.bytes, 'workspace.json');
  if (!workspaceJson.ok) {
    return workspaceJson;
  }
  const parsedWorkspace = parseWorkspaceDocument(workspaceJson.value);
  if (!parsedWorkspace.ok) {
    return {
      ok: false,
      error: portabilityErrorFromContract('invalid-document', parsedWorkspace.error),
    };
  }
  const workspace = parsedWorkspace.value;
  const indexById = new Map<string, WorkspaceDocument['sessionIndex'][number]>();
  for (const entry of workspace.sessionIndex) {
    if (indexById.has(entry.id)) {
      return portabilityFailure('duplicate-ids', { path: 'workspace.json', detail: 'session' });
    }
    indexById.set(entry.id, entry);
  }

  const sessionFiles = new Map<string, string>();
  const memoryEntries: ParsedWorkspaceArchiveMemory[] = [];
  const promptEntries: ParsedWorkspaceArchivePrompt[] = [];
  const attachmentParts = new Map<
    string,
    {
      sessionId: string;
      attachmentId: string;
      metadata?: Uint8Array;
      original?: Uint8Array;
      thumbnail?: Uint8Array;
    }
  >();
  let configFile: ArchiveEntry | undefined;
  const files: { path: string; kind: ArchiveEntryKind; bytes: number }[] = [];
  let opaqueLineCount = 0;

  for (const entry of rawEntries) {
    const roleResult = roles.get(entry.path)!;
    if (!roleResult.ok) {
      return roleResult;
    }
    const role = roleResult.value;
    if (role.kind === 'workspace') {
      files.push({ path: entry.path, kind: 'workspace', bytes: entry.bytes.length });
      continue;
    }
    if (role.kind === 'config') {
      if (configFile !== undefined) {
        return portabilityFailure('duplicate-path', { path: entry.path });
      }
      configFile = entry;
      files.push({ path: entry.path, kind: 'config', bytes: entry.bytes.length });
      continue;
    }
    if (role.kind === 'session') {
      const sessionId = role.id!;
      if (!indexById.has(sessionId)) {
        return portabilityFailure('invalid-format', {
          path: entry.path,
          detail: 'session-not-indexed',
        });
      }
      if (sessionFiles.has(sessionId)) {
        return portabilityFailure('duplicate-path', { path: entry.path });
      }
      const text = parseJsonText(entry.bytes, entry.path);
      if (!text.ok) {
        return text;
      }
      const decoded = decodePiSession(text.value);
      if (!decoded.ok) {
        return portabilityFailure(
          decoded.error.code === 'UnsupportedSessionVersion' &&
            decoded.error.detail === 'newer-version'
            ? 'unsupported-version'
            : 'invalid-document',
          { path: entry.path, piCode: decoded.error.code },
        );
      }
      const payload = text.value.endsWith('\n') ? text.value : `${text.value}\n`;
      const opaqueLines = decoded.value.entries.filter((item) => item.kind === 'opaque').length;
      opaqueLineCount += opaqueLines;
      sessionFiles.set(sessionId, payload);
      files.push({ path: entry.path, kind: 'session', bytes: entry.bytes.length });
      continue;
    }
    if (role.kind === 'memory') {
      const memoryId = role.id!;
      const text = parseJsonText(entry.bytes, entry.path);
      if (!text.ok) {
        return text;
      }
      const decoded = decodeMemoryDocument(text.value);
      if (!decoded.ok) {
        return portabilityFailure('invalid-document', { path: entry.path });
      }
      if (decoded.value.id !== memoryId) {
        return portabilityFailure('invalid-format', { path: entry.path, detail: 'memory-id' });
      }
      if (
        decoded.value.scope.kind !== 'workspace' ||
        decoded.value.scope.workspaceId !== workspace.workspace_id
      ) {
        return portabilityFailure('invalid-format', {
          path: entry.path,
          detail: 'memory-scope',
        });
      }
      if (memoryEntries.some((memory) => memory.memoryId === memoryId)) {
        return portabilityFailure('duplicate-path', { path: entry.path });
      }
      memoryEntries.push({ memoryId, document: decoded.value });
      files.push({ path: entry.path, kind: 'memory', bytes: entry.bytes.length });
      continue;
    }
    if (role.kind === 'prompt') {
      const text = parseJsonText(entry.bytes, entry.path);
      if (!text.ok) {
        return text;
      }
      promptEntries.push({ path: entry.path, text: text.value });
      files.push({ path: entry.path, kind: 'prompt', bytes: entry.bytes.length });
      continue;
    }
    if (role.kind === 'attachment') {
      const sessionId = role.sessionId!;
      const attachmentId = role.attachmentId!;
      const part = role.part!;
      if (!indexById.has(sessionId)) {
        return portabilityFailure('attachment-invalid', { detail: 'attachment-session' });
      }
      const key = `${sessionId}/${attachmentId}`;
      const current = attachmentParts.get(key) ?? { sessionId, attachmentId };
      if (part === 'metadata.json') {
        if (current.metadata !== undefined) {
          return portabilityFailure('duplicate-path', { path: entry.path });
        }
        current.metadata = entry.bytes;
      } else if (part === 'original') {
        if (current.original !== undefined) {
          return portabilityFailure('duplicate-path', { path: entry.path });
        }
        current.original = entry.bytes;
      } else {
        if (current.thumbnail !== undefined) {
          return portabilityFailure('duplicate-path', { path: entry.path });
        }
        current.thumbnail = entry.bytes;
      }
      attachmentParts.set(key, current);
      files.push({ path: entry.path, kind: 'attachment', bytes: entry.bytes.length });
    }
  }

  for (const entry of workspace.sessionIndex) {
    if (!sessionFiles.has(entry.id)) {
      return portabilityFailure('missing-required-file', { path: `sessions/${entry.id}.jsonl` });
    }
  }

  // prompts/ are read-only projections: if present they must match workspace.json.
  const expectedPrompts = new Map(
    projectWorkspacePrompts(workspace).map((item) => [item.path, item.text]),
  );
  for (const prompt of promptEntries) {
    if (!expectedPrompts.has(prompt.path) || expectedPrompts.get(prompt.path) !== prompt.text) {
      return portabilityFailure('invalid-format', {
        path: prompt.path,
        detail: 'prompt-projection',
      });
    }
  }

  if (configFile === undefined) {
    return portabilityFailure('missing-required-file', { path: 'config/model-profile.json' });
  }
  const configJson = parseJsonDocument(configFile.bytes, 'config/model-profile.json');
  if (!configJson.ok) {
    return configJson;
  }
  const configProjection = parseArchiveConfigProjection(configJson.value);
  if (!configProjection.ok) {
    return configProjection;
  }

  const attachments: ParsedWorkspaceArchiveAttachment[] = [];
  const attachmentKeys = [...attachmentParts.keys()].sort();
  for (const key of attachmentKeys) {
    const part = attachmentParts.get(key)!;
    if (part.metadata === undefined || part.original === undefined) {
      return portabilityFailure('invalid-format', { detail: 'attachment-part-missing' });
    }
    const metadataJson = parseJsonDocument(part.metadata, `attachments/${key}/metadata.json`);
    if (!metadataJson.ok) {
      return metadataJson;
    }
    const metadataParsed = parseAttachmentMetadata(metadataJson.value);
    if (!metadataParsed.ok) {
      return portabilityFailure(
        metadataParsed.code === 'unsupported-version'
          ? 'unsupported-version'
          : 'attachment-invalid',
        { detail: 'attachment-metadata' },
      );
    }
    const metadata = metadataParsed.value;
    if (
      metadata.attachmentId !== part.attachmentId ||
      (metadata.state !== 'sent' && metadata.state !== 'retained')
    ) {
      return portabilityFailure('attachment-invalid', { detail: 'attachment-identity' });
    }
    const checked = checksumAttachment({
      sessionId: part.sessionId,
      attachmentId: part.attachmentId,
      metadata,
      original: part.original,
      thumbnail: part.thumbnail ?? null,
    });
    if (!checked.ok) {
      return checked;
    }
    attachments.push({
      sessionId: part.sessionId,
      attachmentId: part.attachmentId,
      metadata: checked.value,
      original: part.original,
      thumbnail: part.thumbnail ?? null,
    });
  }

  const sessions: ParsedWorkspaceArchiveSession[] = [...workspace.sessionIndex]
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map((entry) => {
      const payload = sessionFiles.get(entry.id)!;
      const decoded = decodePiSession(payload);
      const opaque = decoded.ok
        ? decoded.value.entries.filter((item) => item.kind === 'opaque').length
        : 0;
      return { sessionId: entry.id, payload, opaqueLineCount: opaque };
    });

  return {
    ok: true,
    value: {
      workspace,
      sessions,
      memories: memoryEntries.sort((left, right) =>
        left.memoryId < right.memoryId ? -1 : left.memoryId > right.memoryId ? 1 : 0,
      ),
      catalog: configProjection.value.catalog,
      profiles: configProjection.value.profiles,
      prompts: promptEntries,
      attachments,
      files,
      opaqueLineCount,
    },
  };
}
