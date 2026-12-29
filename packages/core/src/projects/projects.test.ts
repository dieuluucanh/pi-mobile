import { describe, expect, it } from 'vitest';

import { createDefaultPersonalWorkspace } from '../bootstrap/index.js';
import { activeProjectIdForWorkspace } from '../bootstrap/index.js';
import {
  chatDraftScopeKey,
  createProject,
  deleteProject,
  moveSession,
  projectErrorKey,
  projectSessionCounts,
  renameProject,
  selectProject,
  setProjectArchived,
} from './index.js';

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_A = '22222222-2222-4222-8222-222222222222';
const PROJECT_B = '33333333-3333-4333-8333-333333333333';
const PROJECT_C = '44444444-4444-4444-8444-444444444444';

function baseWorkspace() {
  return createDefaultPersonalWorkspace({
    workspaceId: WORKSPACE_ID,
    projectId: PROJECT_A,
    name: 'Personal',
    projectName: 'My chats',
  });
}

function withSession(
  workspace: ReturnType<typeof baseWorkspace>,
  entry: {
    id: string;
    title: string;
    updatedAt: string;
    archived?: boolean;
    projectId: string;
  },
) {
  return {
    ...workspace,
    sessionIndex: [
      ...workspace.sessionIndex,
      {
        id: entry.id,
        title: entry.title,
        updatedAt: entry.updatedAt,
        archived: entry.archived ?? false,
        projectId: entry.projectId,
      },
    ],
  };
}

describe('pure project operations', () => {
  it('creates a name-only project without changing capabilities or existing sessions', () => {
    const workspace = withSession(baseWorkspace(), {
      id: 'session-a',
      title: 'Existing',
      updatedAt: '2026-12-28T00:00:00.000Z',
      projectId: PROJECT_A,
    });
    const result = createProject(workspace, { projectId: PROJECT_B, name: '  School  ' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project).toMatchObject({
      id: PROJECT_B,
      name: 'School',
      archived: false,
      instructions: { agentsMd: null, notes: null },
    });
    expect(result.document.projects.map((project) => project.name)).toEqual(['My chats', 'School']);
    expect(result.document.lastActiveProjectId).toBe(PROJECT_A);
    expect(result.document.defaultProjectId).toBe(PROJECT_A);
    expect(result.document.sessionIndex).toEqual(workspace.sessionIndex);
    expect(result.document.provider).toEqual(workspace.provider);
    expect(result.document.model).toEqual(workspace.model);
    expect(result.document.trust).toBe('untrusted');
    expect(result.document.policy).toEqual(workspace.policy);
    expect(result.document.memoryScope).toBe('off');
  });

  it('can select a newly created project atomically and rejects invalid/duplicate names or ids', () => {
    const workspace = baseWorkspace();
    const created = createProject(workspace, {
      projectId: PROJECT_B,
      name: 'School',
      select: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.document.lastActiveProjectId).toBe(PROJECT_B);

    expect(createProject(workspace, { projectId: PROJECT_C, name: '   ' })).toMatchObject({
      ok: false,
      error: { code: 'invalid-name' },
    });
    expect(createProject(workspace, { projectId: 'not-a-uuid', name: 'Bad' })).toMatchObject({
      ok: false,
      error: { code: 'invalid-project-id' },
    });
    expect(createProject(workspace, { projectId: PROJECT_A, name: 'Duplicate' })).toMatchObject({
      ok: false,
      error: { code: 'duplicate-project-id' },
    });
  });

  it('renames by id and allows duplicate display names without merging identities', () => {
    const created = createProject(baseWorkspace(), { projectId: PROJECT_B, name: 'School' });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const renamed = renameProject(created.document, PROJECT_B, 'School');
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.project.id).toBe(PROJECT_B);
    expect(renamed.document.projects.map((project) => project.id)).toEqual([PROJECT_A, PROJECT_B]);

    expect(
      renameProject(renamed.document, '99999999-9999-4999-8999-999999999999', 'Gone'),
    ).toMatchObject({ ok: false, error: { code: 'unknown-project' } });
    expect(renameProject(renamed.document, PROJECT_B, '')).toMatchObject({
      ok: false,
      error: { code: 'invalid-name' },
    });
  });

  it('selects an active project and refuses archived or deleted projects', () => {
    const created = createProject(baseWorkspace(), { projectId: PROJECT_B, name: 'School' });
    if (!created.ok) throw new Error('setup failed');
    const selected = selectProject(created.document, PROJECT_B);
    expect(selected.ok).toBe(true);
    if (!selected.ok) return;
    expect(selected.document.lastActiveProjectId).toBe(PROJECT_B);
    expect(selected.document.defaultProjectId).toBe(PROJECT_A);

    const archived = setProjectArchived(created.document, PROJECT_B, true);
    if (!archived.ok) throw new Error('archive failed');
    expect(selectProject(archived.document, PROJECT_B)).toMatchObject({
      ok: false,
      error: { code: 'archived-project' },
    });
    expect(selectProject(created.document, '99999999-9999-4999-8999-999999999999')).toMatchObject({
      ok: false,
      error: { code: 'unknown-project' },
    });
  });

  it('moves only membership, preserving id, title, timestamp, archive and isolation by id', () => {
    let workspace = baseWorkspace();
    workspace = withSession(workspace, {
      id: 'same-title-1',
      title: 'Same title',
      updatedAt: '2026-12-28T00:00:00.000Z',
      projectId: PROJECT_A,
    });
    workspace = withSession(workspace, {
      id: 'same-title-2',
      title: 'Same title',
      updatedAt: '2026-12-28T00:01:00.000Z',
      archived: true,
      projectId: PROJECT_A,
    });
    const created = createProject(workspace, { projectId: PROJECT_B, name: 'School' });
    if (!created.ok) throw new Error('setup failed');

    const moved = moveSession(created.document, {
      sessionId: 'same-title-2',
      destinationProjectId: PROJECT_B,
    });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.fromProjectId).toBe(PROJECT_A);
    expect(moved.toProjectId).toBe(PROJECT_B);
    expect(moved.document.sessionIndex.find((entry) => entry.id === 'same-title-2')).toEqual({
      id: 'same-title-2',
      title: 'Same title',
      updatedAt: '2026-12-28T00:01:00.000Z',
      archived: true,
      projectId: PROJECT_B,
    });
    expect(moved.document.sessionIndex.find((entry) => entry.id === 'same-title-1')).toMatchObject({
      projectId: PROJECT_A,
    });
    expect(projectSessionCounts(moved.document, PROJECT_A)).toEqual({
      total: 1,
      active: 1,
      archived: 0,
    });
    expect(projectSessionCounts(moved.document, PROJECT_B)).toEqual({
      total: 1,
      active: 0,
      archived: 1,
    });
    expect(
      moveSession(moved.document, {
        sessionId: 'same-title-1',
        destinationProjectId: PROJECT_A,
      }),
    ).toMatchObject({ ok: false, error: { code: 'same-project' } });
    expect(
      moveSession(moved.document, {
        sessionId: 'same-title-1',
        destinationProjectId: '99999999-9999-4999-8999-999999999999',
      }),
    ).toMatchObject({ ok: false, error: { code: 'invalid-destination' } });
    expect(
      moveSession(moved.document, {
        sessionId: 'missing-session',
        destinationProjectId: PROJECT_B,
      }),
    ).toMatchObject({ ok: false, error: { code: 'unknown-session' } });
  });

  it('archives and restores projects while atomically keeping a valid last-active/default project', () => {
    const created = createProject(baseWorkspace(), {
      projectId: PROJECT_B,
      name: 'School',
      select: true,
    });
    if (!created.ok) throw new Error('setup failed');
    // Archiving the current active project picks a valid unarchived replacement.
    const archived = setProjectArchived(created.document, PROJECT_B, true);
    expect(archived.ok).toBe(true);
    if (!archived.ok) return;
    expect(archived.project.archived).toBe(true);
    expect(archived.document.lastActiveProjectId).toBe(PROJECT_A);
    expect(activeProjectIdForWorkspace(archived.document)).toBe(PROJECT_A);
    // Archived project remains in the list, discoverable and restorable.
    expect(archived.document.projects.some((project) => project.id === PROJECT_B)).toBe(true);

    const restored = setProjectArchived(archived.document, PROJECT_B, false);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.project.archived).toBe(false);
    expect(restored.document.projects.map((project) => project.id)).toEqual([PROJECT_A, PROJECT_B]);

    // Archiving the only unarchived project is refused.
    expect(setProjectArchived(restored.document, PROJECT_A, true)).toMatchObject({
      ok: true,
    });
    const afterBoth = setProjectArchived(restored.document, PROJECT_A, true);
    if (!afterBoth.ok) throw new Error('archive default failed');
    expect(afterBoth.document.lastActiveProjectId).toBe(PROJECT_B);
    expect(afterBoth.document.defaultProjectId).toBe(PROJECT_B);
    expect(setProjectArchived(afterBoth.document, PROJECT_B, true)).toMatchObject({
      ok: false,
      error: { code: 'last-project' },
    });
  });

  it('requires an explicit destination or explicit deletion for contained chats', () => {
    let workspace = baseWorkspace();
    workspace = withSession(workspace, {
      id: 'session-a',
      title: 'Chat A',
      updatedAt: '2026-12-28T00:00:00.000Z',
      projectId: PROJECT_A,
    });
    const created = createProject(workspace, { projectId: PROJECT_B, name: 'School' });
    if (!created.ok) throw new Error('setup failed');
    const populated = withSession(created.document, {
      id: 'session-b',
      title: 'Chat B',
      updatedAt: '2026-12-28T00:01:00.000Z',
      projectId: PROJECT_B,
    });

    expect(deleteProject(populated, { projectId: PROJECT_B })).toMatchObject({
      ok: false,
      error: { code: 'destination-required' },
    });
    expect(
      deleteProject(populated, {
        projectId: PROJECT_B,
        sessions: { kind: 'move', destinationProjectId: PROJECT_B },
      }),
    ).toMatchObject({ ok: false, error: { code: 'invalid-destination' } });
    expect(
      deleteProject(populated, {
        projectId: PROJECT_B,
        sessions: { kind: 'move', destinationProjectId: '99999999-9999-4999-8999-999999999999' },
      }),
    ).toMatchObject({ ok: false, error: { code: 'invalid-destination' } });

    const moved = deleteProject(populated, {
      projectId: PROJECT_B,
      sessions: { kind: 'move', destinationProjectId: PROJECT_A },
    });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.sessionCount).toBe(1);
    expect(moved.movedSessionIds).toEqual(['session-b']);
    expect(moved.deletedSessionIds).toEqual([]);
    expect(moved.document.projects.map((project) => project.id)).toEqual([PROJECT_A]);
    expect(moved.document.sessionIndex.map((entry) => entry.id)).toEqual([
      'session-a',
      'session-b',
    ]);
    expect(activeProjectIdForWorkspace(moved.document)).toBe(PROJECT_A);

    const deleted = deleteProject(populated, {
      projectId: PROJECT_B,
      sessions: { kind: 'delete' },
    });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.deletedSessionIds).toEqual(['session-b']);
    expect(deleted.document.sessionIndex.map((entry) => entry.id)).toEqual(['session-a']);
  });

  it('deletes the current/default project atomically without resurrecting it', () => {
    let workspace = baseWorkspace();
    workspace = withSession(workspace, {
      id: 'session-a',
      title: 'Chat A',
      updatedAt: '2026-12-28T00:00:00.000Z',
      projectId: PROJECT_A,
    });
    const created = createProject(workspace, { projectId: PROJECT_B, name: 'School' });
    if (!created.ok) throw new Error('setup failed');
    // PROJECT_A is both default and active (create did not select).
    const deleted = deleteProject(created.document, {
      projectId: PROJECT_A,
      sessions: { kind: 'move', destinationProjectId: PROJECT_B },
    });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.document.projects.map((project) => project.id)).toEqual([PROJECT_B]);
    expect(deleted.document.defaultProjectId).toBe(PROJECT_B);
    expect(deleted.document.lastActiveProjectId).toBe(PROJECT_B);
    expect(deleted.activeProjectId).toBe(PROJECT_B);
    expect(deleted.document.sessionIndex[0]).toMatchObject({
      id: 'session-a',
      projectId: PROJECT_B,
    });
    // No resurrection: deleting the same project again (or acting on a stale
    // document) fails closed.
    expect(deleteProject(deleted.document, { projectId: PROJECT_A })).toMatchObject({
      ok: false,
      error: { code: 'unknown-project' },
    });
    // Last remaining project cannot be deleted.
    expect(deleteProject(deleted.document, { projectId: PROJECT_B })).toMatchObject({
      ok: false,
      error: { code: 'last-project' },
    });
  });

  it('deletes an empty project without requiring a sessions choice and preserves workspace authority', () => {
    const created = createProject(baseWorkspace(), { projectId: PROJECT_B, name: 'School' });
    if (!created.ok) throw new Error('setup failed');
    const deleted = deleteProject(created.document, { projectId: PROJECT_B });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.deletedSessionIds).toEqual([]);
    expect(deleted.document.trust).toBe('untrusted');
    expect(deleted.document.policy).toEqual(created.document.policy);
    expect(deleted.document.memoryScope).toBe('off');
  });

  it('scopes drafts by workspace, project and chat identity', () => {
    const keyA = chatDraftScopeKey({
      workspaceId: WORKSPACE_ID,
      projectId: PROJECT_A,
      sessionId: null,
    });
    const keyB = chatDraftScopeKey({
      workspaceId: WORKSPACE_ID,
      projectId: PROJECT_B,
      sessionId: null,
    });
    const keyChat = chatDraftScopeKey({
      workspaceId: WORKSPACE_ID,
      projectId: PROJECT_A,
      sessionId: 'session-a',
    });
    expect(new Set([keyA, keyB, keyChat]).size).toBe(3);
    expect(projectErrorKey('destination-required')).toBe('project.destinationRequired');
  });
});
