/**
 * Pure project management inside one workspace (family-chat plan step 12 /
 * ADR 0007).
 *
 * Workspace remains the portable security and export boundary; projects are
 * lightweight name-only groupings inside one workspace document. Every
 * operation here is pure and I/O-free: it takes the current validated
 * workspace document plus explicit ids/names and returns the next validated
 * document. The caller owns optimistic concurrency (`expectedRevision`) and
 * persists the result atomically.
 *
 * Invariants enforced on every operation:
 *
 * - project IDs are stable opaque UUIDs; display names may repeat and are
 *   never used as identity;
 * - every session index entry belongs to exactly one existing project;
 * - `defaultProjectId` and `lastActiveProjectId` always reference an existing
 *   project, and archive/delete atomically choose a valid unarchived
 *   replacement when the current/default project goes away;
 * - a deleted project (or workspace) is never resurrected: operations only
 *   mutate the document passed in, and an unknown id fails closed;
 * - archive, restore and move never grant capabilities and never rewrite a
 *   session Pi payload (moving changes only the index entry's `projectId`).
 */
import {
  parseWorkspaceDocument,
  type ProjectDocument,
  type SessionIndexEntry,
  type WorkspaceDocument,
} from '../contracts/index.js';
import type { MessageKey } from '../i18n/messages.js';

/** Longest accepted project display name (trimmed code units). */
export const MAX_PROJECT_NAME_LENGTH = 120;

export type ProjectOperationErrorCode =
  | 'invalid-document'
  | 'invalid-project-id'
  | 'duplicate-project-id'
  | 'invalid-name'
  | 'unknown-project'
  | 'unknown-session'
  | 'archived-project'
  | 'last-project'
  | 'destination-required'
  | 'invalid-destination'
  | 'same-project';

export interface ProjectOperationError {
  readonly code: ProjectOperationErrorCode;
  /** Stable sanitized field path; never carries user text. */
  readonly path: readonly (string | number)[];
}

export type ProjectOperationResult<T> =
  ({ readonly ok: true } & T) | { readonly ok: false; readonly error: ProjectOperationError };

export interface ProjectSessionCounts {
  readonly total: number;
  readonly active: number;
  readonly archived: number;
}

/** Chat counts inside one project, for honest delete confirmations. */
export function projectSessionCounts(
  workspace: WorkspaceDocument,
  projectId: string,
): ProjectSessionCounts {
  let total = 0;
  let archived = 0;
  for (const entry of workspace.sessionIndex) {
    if (entry.projectId !== projectId) {
      continue;
    }
    total += 1;
    if (entry.archived) {
      archived += 1;
    }
  }
  return Object.freeze({ total, active: total - archived, archived });
}

/** Composer draft slot key: workspace + project + chat (or the blank draft). */
export function chatDraftScopeKey(input: {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly sessionId: string | null | undefined;
}): string {
  return `${input.workspaceId}:${input.projectId}:${input.sessionId ?? 'new'}`;
}

function failure<T>(
  code: ProjectOperationErrorCode,
  path: readonly (string | number)[] = [],
): ProjectOperationResult<T> {
  return Object.freeze({
    ok: false as const,
    error: Object.freeze({ code, path: Object.freeze([...path]) }),
  });
}

function validateDocument(workspace: WorkspaceDocument): WorkspaceDocument | null {
  const parsed = parseWorkspaceDocument(workspace);
  return parsed.ok ? parsed.value : null;
}

function finalize<T>(
  candidate: WorkspaceDocument,
  build: (document: WorkspaceDocument) => T,
  path: readonly (string | number)[] = [],
): ProjectOperationResult<T> {
  const parsed = parseWorkspaceDocument(candidate);
  if (!parsed.ok) {
    if (parsed.error.code === 'DuplicateProjectId') {
      return failure('duplicate-project-id', parsed.error.path);
    }
    if (parsed.error.code === 'UnknownProjectId') {
      return failure('invalid-destination', parsed.error.path);
    }
    return failure('invalid-document', path);
  }
  const document = parsed.value;
  return Object.freeze({ ok: true as const, ...build(document) });
}

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function isProjectId(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function normalizeName(name: string): string | null {
  if (typeof name !== 'string') {
    return null;
  }
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PROJECT_NAME_LENGTH) {
    return null;
  }
  // Control characters are never part of a display name.
  for (let index = 0; index < trimmed.length; index += 1) {
    const code = trimmed.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return null;
    }
  }
  return trimmed;
}

function pickUnarchivedReplacement(
  projects: readonly ProjectDocument[],
  excludeId: string,
  preferredId: string | null,
): string | null {
  if (preferredId !== null && preferredId !== excludeId) {
    const preferred = projects.find((project) => project.id === preferredId && !project.archived);
    if (preferred !== undefined) {
      return preferred.id;
    }
  }
  const first = projects.find((project) => project.id !== excludeId && !project.archived);
  return first?.id ?? null;
}

export interface CreateProjectInput {
  readonly projectId: string;
  readonly name: string;
  /** Select the new project as the workspace's last active project. */
  readonly select?: boolean;
}

export function createProject(
  workspace: WorkspaceDocument,
  input: CreateProjectInput,
): ProjectOperationResult<{
  readonly document: WorkspaceDocument;
  readonly project: ProjectDocument;
}> {
  const valid = validateDocument(workspace);
  if (valid === null) {
    return failure('invalid-document');
  }
  if (!isProjectId(input.projectId)) {
    return failure('invalid-project-id', ['projectId']);
  }
  if (valid.projects.some((project) => project.id === input.projectId)) {
    return failure('duplicate-project-id', ['projects']);
  }
  const name = normalizeName(input.name);
  if (name === null) {
    return failure('invalid-name', ['name']);
  }
  const project: ProjectDocument = Object.freeze({
    id: input.projectId,
    name,
    archived: false,
    instructions: Object.freeze({ agentsMd: null, notes: null }),
  });
  const candidate: WorkspaceDocument = {
    ...valid,
    projects: [...valid.projects, project],
    ...(input.select === true ? { lastActiveProjectId: input.projectId } : {}),
  };
  return finalize(candidate, (document) => ({
    document,
    project: document.projects.find((entry) => entry.id === input.projectId)!,
  }));
}

export function renameProject(
  workspace: WorkspaceDocument,
  projectId: string,
  name: string,
): ProjectOperationResult<{
  readonly document: WorkspaceDocument;
  readonly project: ProjectDocument;
}> {
  const valid = validateDocument(workspace);
  if (valid === null) {
    return failure('invalid-document');
  }
  const target = valid.projects.find((project) => project.id === projectId);
  if (target === undefined) {
    return failure('unknown-project', ['projectId']);
  }
  const normalized = normalizeName(name);
  if (normalized === null) {
    return failure('invalid-name', ['name']);
  }
  const candidate: WorkspaceDocument = {
    ...valid,
    projects: valid.projects.map((project) =>
      project.id === projectId ? { ...project, name: normalized } : project,
    ),
  };
  return finalize(candidate, (document) => ({
    document,
    project: document.projects.find((entry) => entry.id === projectId)!,
  }));
}

export function selectProject(
  workspace: WorkspaceDocument,
  projectId: string,
): ProjectOperationResult<{
  readonly document: WorkspaceDocument;
  readonly project: ProjectDocument;
}> {
  const valid = validateDocument(workspace);
  if (valid === null) {
    return failure('invalid-document');
  }
  const target = valid.projects.find((project) => project.id === projectId);
  if (target === undefined) {
    return failure('unknown-project', ['projectId']);
  }
  if (target.archived) {
    return failure('archived-project', ['projectId']);
  }
  if (valid.lastActiveProjectId === projectId) {
    return finalize(valid, (document) => ({ document, project: target }));
  }
  const candidate: WorkspaceDocument = { ...valid, lastActiveProjectId: projectId };
  return finalize(candidate, (document) => ({
    document,
    project: document.projects.find((entry) => entry.id === projectId)!,
  }));
}

export interface MoveSessionInput {
  readonly sessionId: string;
  readonly destinationProjectId: string;
}

export function moveSession(
  workspace: WorkspaceDocument,
  input: MoveSessionInput,
): ProjectOperationResult<{
  readonly document: WorkspaceDocument;
  readonly sessionId: string;
  readonly fromProjectId: string;
  readonly toProjectId: string;
}> {
  const valid = validateDocument(workspace);
  if (valid === null) {
    return failure('invalid-document');
  }
  const entry = valid.sessionIndex.find((candidate) => candidate.id === input.sessionId);
  if (entry === undefined) {
    return failure('unknown-session', ['sessionId']);
  }
  const destination = valid.projects.find((project) => project.id === input.destinationProjectId);
  if (destination === undefined || destination.id === entry.projectId) {
    if (destination !== undefined && destination.id === entry.projectId) {
      return failure('same-project', ['destinationProjectId']);
    }
    return failure('invalid-destination', ['destinationProjectId']);
  }
  if (destination.archived) {
    return failure('archived-project', ['destinationProjectId']);
  }
  // Only the membership changes: id, title, timestamp, archive state and the
  // Pi payload/session record/revision are untouched.
  const nextIndex: SessionIndexEntry[] = valid.sessionIndex.map((candidate) =>
    candidate.id === input.sessionId
      ? { ...candidate, projectId: input.destinationProjectId }
      : candidate,
  );
  const candidate: WorkspaceDocument = { ...valid, sessionIndex: nextIndex };
  return finalize(candidate, (document) => ({
    document,
    sessionId: input.sessionId,
    fromProjectId: entry.projectId,
    toProjectId: input.destinationProjectId,
  }));
}

export function setProjectArchived(
  workspace: WorkspaceDocument,
  projectId: string,
  archived: boolean,
): ProjectOperationResult<{
  readonly document: WorkspaceDocument;
  readonly project: ProjectDocument;
}> {
  const valid = validateDocument(workspace);
  if (valid === null) {
    return failure('invalid-document');
  }
  const target = valid.projects.find((project) => project.id === projectId);
  if (target === undefined) {
    return failure('unknown-project', ['projectId']);
  }
  if (target.archived === archived) {
    return finalize(valid, (document) => ({
      document,
      project: document.projects.find((entry) => entry.id === projectId)!,
    }));
  }
  if (!archived) {
    const candidate: WorkspaceDocument = {
      ...valid,
      projects: valid.projects.map((project) =>
        project.id === projectId ? { ...project, archived: false } : project,
      ),
    };
    return finalize(candidate, (document) => ({
      document,
      project: document.projects.find((entry) => entry.id === projectId)!,
    }));
  }

  // Archiving: there must remain a valid unarchived project to be active.
  const replacement = pickUnarchivedReplacement(valid.projects, projectId, valid.defaultProjectId);
  if (replacement === null) {
    return failure('last-project', ['projects']);
  }
  const nextDefault = valid.defaultProjectId === projectId ? replacement : valid.defaultProjectId;
  const nextActive =
    valid.lastActiveProjectId === projectId
      ? nextDefault === projectId
        ? replacement
        : nextDefault
      : valid.lastActiveProjectId;
  const candidate: WorkspaceDocument = {
    ...valid,
    projects: valid.projects.map((project) =>
      project.id === projectId ? { ...project, archived: true } : project,
    ),
    defaultProjectId: nextDefault,
    lastActiveProjectId: nextActive,
  };
  return finalize(candidate, (document) => ({
    document,
    project: document.projects.find((entry) => entry.id === projectId)!,
  }));
}

export type DeleteProjectSessionsChoice =
  { readonly kind: 'move'; readonly destinationProjectId: string } | { readonly kind: 'delete' };

export interface DeleteProjectInput {
  readonly projectId: string;
  /**
   * Required when the project contains chats: either move every contained
   * chat to an explicit destination project in the same workspace or
   * explicitly delete those chats.
   */
  readonly sessions?: DeleteProjectSessionsChoice;
}

export function deleteProject(
  workspace: WorkspaceDocument,
  input: DeleteProjectInput,
): ProjectOperationResult<{
  readonly document: WorkspaceDocument;
  readonly deletedProjectId: string;
  readonly deletedSessionIds: readonly string[];
  readonly movedSessionIds: readonly string[];
  readonly sessionCount: number;
  readonly activeProjectId: string;
  readonly defaultProjectId: string;
}> {
  const valid = validateDocument(workspace);
  if (valid === null) {
    return failure('invalid-document');
  }
  const target = valid.projects.find((project) => project.id === input.projectId);
  if (target === undefined) {
    return failure('unknown-project', ['projectId']);
  }
  const remaining = valid.projects.filter((project) => project.id !== input.projectId);
  const unarchivedRemaining = remaining.filter((project) => !project.archived);
  if (remaining.length === 0 || unarchivedRemaining.length === 0) {
    return failure('last-project', ['projects']);
  }

  const contained = valid.sessionIndex.filter((entry) => entry.projectId === input.projectId);
  const sessionCount = contained.length;

  let deletedSessionIds: readonly string[] = [];
  let movedSessionIds: readonly string[] = [];
  let nextIndex: SessionIndexEntry[] = valid.sessionIndex;

  if (sessionCount > 0 && input.sessions === undefined) {
    return failure('destination-required', ['sessions']);
  }
  if (input.sessions?.kind === 'move') {
    const destinationId = input.sessions.destinationProjectId;
    const destination = remaining.find((project) => project.id === destinationId);
    if (destination === undefined || destinationId === input.projectId) {
      return failure('invalid-destination', ['destinationProjectId']);
    }
    if (destination.archived) {
      return failure('archived-project', ['destinationProjectId']);
    }
    movedSessionIds = contained.map((entry) => entry.id);
    nextIndex = valid.sessionIndex.map((entry) =>
      entry.projectId === input.projectId ? { ...entry, projectId: destinationId } : entry,
    );
  } else if (input.sessions?.kind === 'delete') {
    deletedSessionIds = contained.map((entry) => entry.id);
    nextIndex = valid.sessionIndex.filter((entry) => entry.projectId !== input.projectId);
  }

  const preferredReplacement = pickUnarchivedReplacement(
    valid.projects,
    input.projectId,
    valid.lastActiveProjectId !== input.projectId ? valid.lastActiveProjectId : null,
  );
  // `preferredReplacement` is non-null because unarchivedRemaining is non-empty.
  const fallback = unarchivedRemaining[0]!.id;
  const chosen = preferredReplacement ?? fallback;
  const nextDefault = valid.defaultProjectId === input.projectId ? chosen : valid.defaultProjectId;
  // If the default itself was replaced, make sure it is still valid; otherwise
  // keep the default and only replace the last-active pointer when deleted.
  const defaultIsValid =
    nextDefault !== input.projectId &&
    unarchivedRemaining.some((project) => project.id === nextDefault);
  const nextActive =
    valid.lastActiveProjectId === input.projectId
      ? defaultIsValid
        ? nextDefault
        : chosen
      : valid.lastActiveProjectId;

  const candidate: WorkspaceDocument = {
    ...valid,
    projects: remaining,
    defaultProjectId: defaultIsValid ? nextDefault : chosen,
    lastActiveProjectId: nextActive,
    sessionIndex: nextIndex,
  };
  return finalize(candidate, (document) => ({
    document,
    deletedProjectId: input.projectId,
    deletedSessionIds,
    movedSessionIds,
    sessionCount,
    activeProjectId: document.lastActiveProjectId,
    defaultProjectId: document.defaultProjectId,
  }));
}

const PROJECT_ERROR_KEYS: Readonly<Record<ProjectOperationErrorCode, MessageKey>> = Object.freeze({
  'invalid-document': 'error.generic',
  'invalid-project-id': 'error.generic',
  'duplicate-project-id': 'error.conflict',
  'invalid-name': 'project.nameRequired',
  'unknown-project': 'error.notFound',
  'unknown-session': 'error.notFound',
  'archived-project': 'project.archivedCannotSelect',
  'last-project': 'project.lastProject',
  'destination-required': 'project.destinationRequired',
  'invalid-destination': 'project.destinationInvalid',
  'same-project': 'project.destinationInvalid',
});

/** Catalog key for one typed project-operation refusal. */
export function projectErrorKey(code: ProjectOperationErrorCode): MessageKey {
  return PROJECT_ERROR_KEYS[code];
}
