/**
 * Projects inside one workspace (family-chat plan step 12).
 *
 * Name-only create and rename, select, archive/restore, move chats while
 * deleting a project (or explicitly delete them), and archived-project
 * discovery. Pure operations live in `@pi-mobile/core`; this panel only
 * gathers explicit confirmation and shows counts/scope. It never writes to a
 * repository itself.
 */
import { useState, type FormEvent } from 'react';
import {
  projectSessionCounts,
  t,
  type DeleteProjectSessionsChoice,
  type MessageKey,
  type ProjectDocument,
  type WorkspaceDocument,
} from '@pi-mobile/core';

export interface ProjectsPanelProps {
  readonly workspace: WorkspaceDocument;
  readonly activeProjectId: string;
  readonly busy: boolean;
  readonly errorKey: MessageKey | null;
  readonly statusKey: MessageKey | null;
  readonly onCreate: (name: string) => void;
  readonly onRename: (projectId: string, name: string) => void;
  readonly onSelect: (projectId: string) => void;
  readonly onSetArchived: (projectId: string, archived: boolean) => void;
  readonly onDelete: (projectId: string, sessions?: DeleteProjectSessionsChoice) => void;
}

export function ProjectsPanel({
  workspace,
  activeProjectId,
  busy,
  errorKey,
  statusKey,
  onCreate,
  onRename,
  onSelect,
  onSetArchived,
  onDelete,
}: ProjectsPanelProps) {
  const [creating, setCreating] = useState(false);
  const [createName, setCreateName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [moveDestination, setMoveDestination] = useState('');

  const projects = workspace.projects;
  const activeProjects = projects.filter((project) => !project.archived);
  const archivedProjects = projects.filter((project) => project.archived);
  const deleting = deletingId === null ? null : (projects.find((p) => p.id === deletingId) ?? null);
  const deleteCounts = deleting === null ? null : projectSessionCounts(workspace, deleting.id);
  const destinationOptions =
    deleting === null
      ? []
      : projects.filter((project) => project.id !== deleting.id && !project.archived);

  function resetForms(): void {
    setCreating(false);
    setCreateName('');
    setRenamingId(null);
    setRenameName('');
    setDeletingId(null);
    setMoveDestination('');
  }

  function startCreate(): void {
    resetForms();
    setCreating(true);
  }

  function startRename(project: ProjectDocument): void {
    resetForms();
    setRenamingId(project.id);
    setRenameName(project.name);
  }

  function startDelete(project: ProjectDocument): void {
    resetForms();
    setDeletingId(project.id);
    setMoveDestination('');
  }

  function submitCreate(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const name = createName.trim();
    if (name.length === 0) {
      return;
    }
    onCreate(name);
    setCreating(false);
    setCreateName('');
  }

  function submitRename(event: FormEvent<HTMLFormElement>, projectId: string): void {
    event.preventDefault();
    const name = renameName.trim();
    if (name.length === 0) {
      return;
    }
    onRename(projectId, name);
    setRenamingId(null);
    setRenameName('');
  }

  function projectRow(project: ProjectDocument, archived: boolean) {
    const active = project.id === activeProjectId && !archived;
    return (
      <li key={project.id} className="project-row stack" data-project-id={project.id}>
        <div className="row">
          <button
            className="button button-small grow project-select"
            type="button"
            aria-pressed={active}
            disabled={busy || archived}
            aria-label={`${t('project.select')}: ${project.name}`}
            onClick={() => {
              onSelect(project.id);
            }}
          >
            <span>{project.name}</span>
            {active ? <span className="chip chip-badge">{t('project.activeBadge')}</span> : null}
            {archived ? (
              <span className="chip chip-badge">{t('project.archivedBadge')}</span>
            ) : null}
          </button>
        </div>
        {renamingId === project.id ? (
          <form
            className="row"
            aria-label={t('project.rename')}
            onSubmit={(event) => {
              submitRename(event, project.id);
            }}
          >
            <input
              className="input grow"
              aria-label={t('project.nameLabel')}
              value={renameName}
              autoFocus
              onChange={(event) => {
                setRenameName(event.target.value);
              }}
            />
            <button className="button button-small" type="submit" disabled={busy}>
              {t('common.save')}
            </button>
            <button
              className="button button-small"
              type="button"
              onClick={() => {
                setRenamingId(null);
              }}
            >
              {t('common.cancel')}
            </button>
          </form>
        ) : (
          <div className="row">
            <button
              className="button button-ghost button-small"
              type="button"
              disabled={busy}
              aria-label={`${t('project.rename')}: ${project.name}`}
              onClick={() => {
                startRename(project);
              }}
            >
              {t('project.rename')}
            </button>
            <button
              className="button button-ghost button-small"
              type="button"
              disabled={busy}
              aria-label={`${archived ? t('project.restore') : t('project.archive')}: ${project.name}`}
              onClick={() => {
                onSetArchived(project.id, !archived);
              }}
            >
              {archived ? t('project.restore') : t('project.archive')}
            </button>
            <button
              className="button button-ghost button-small"
              type="button"
              disabled={busy || projects.length <= 1}
              aria-label={`${t('project.delete')}: ${project.name}`}
              onClick={() => {
                startDelete(project);
              }}
            >
              {t('project.delete')}
            </button>
          </div>
        )}
      </li>
    );
  }

  return (
    <section className="projects-panel stack" aria-labelledby="projects-panel-title">
      <div className="row-between">
        <h3 id="projects-panel-title" className="panel-title">
          {t('project.listLabel')}
        </h3>
        <button className="button button-small" type="button" disabled={busy} onClick={startCreate}>
          {t('project.create')}
        </button>
      </div>

      {creating ? (
        <form className="row" aria-label={t('project.create')} onSubmit={submitCreate}>
          <input
            id="project-name-input"
            className="input grow"
            aria-label={t('project.nameLabel')}
            placeholder={t('project.nameLabel')}
            value={createName}
            autoFocus
            onChange={(event) => {
              setCreateName(event.target.value);
            }}
          />
          <button
            className="button button-small"
            type="submit"
            disabled={busy || createName.trim().length === 0}
          >
            {t('common.save')}
          </button>
          <button
            className="button button-small"
            type="button"
            onClick={() => {
              setCreating(false);
              setCreateName('');
            }}
          >
            {t('common.cancel')}
          </button>
        </form>
      ) : null}

      <ul className="list project-list" aria-label={t('project.listLabel')}>
        {activeProjects.map((project) => projectRow(project, false))}
      </ul>

      {archivedProjects.length > 0 ? (
        <div className="stack" role="group" aria-label={t('project.archivedGroup')}>
          <h4 className="small muted">{t('project.archivedGroup')}</h4>
          <ul className="list project-list" aria-label={t('project.archivedGroup')}>
            {archivedProjects.map((project) => projectRow(project, true))}
          </ul>
        </div>
      ) : null}

      {deleting !== null && deleteCounts !== null ? (
        <div
          className="stack panel panel-subtle"
          role="group"
          aria-label={`${t('project.delete')}: ${deleting.name}`}
        >
          <p className="alert">
            {deleteCounts.total === 0
              ? t('project.deleteConfirmEmpty')
              : t('project.deleteConfirmWithChats')}
          </p>
          <p className="small muted">
            {t('project.chatCount')}: {String(deleteCounts.total)}
          </p>
          {deleteCounts.total > 0 ? (
            <>
              <p className="notice">{t('project.deleteScopeMove')}</p>
              <div className="row">
                <label className="field grow">
                  <span className="field-label">{t('project.moveChatsTo')}</span>
                  <select
                    id="project-delete-destination"
                    className="select"
                    value={moveDestination}
                    disabled={busy}
                    onChange={(event) => {
                      setMoveDestination(event.target.value);
                    }}
                  >
                    <option value="">{t('project.chooseDestination')}</option>
                    {destinationOptions.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="button"
                  type="button"
                  disabled={busy || moveDestination.length === 0}
                  onClick={() => {
                    onDelete(deleting.id, {
                      kind: 'move',
                      destinationProjectId: moveDestination,
                    });
                    resetForms();
                  }}
                >
                  {t('project.moveAndDelete')}
                </button>
              </div>
              <p className="notice">{t('project.deleteScopeDelete')}</p>
              <div className="row">
                <button
                  className="button button-danger"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    onDelete(deleting.id, { kind: 'delete' });
                    resetForms();
                  }}
                >
                  {t('project.deleteWithChats')}
                </button>
                <button className="button" type="button" disabled={busy} onClick={resetForms}>
                  {t('common.cancel')}
                </button>
              </div>
            </>
          ) : (
            <div className="row">
              <button
                className="button button-danger"
                type="button"
                disabled={busy}
                onClick={() => {
                  onDelete(deleting.id);
                  resetForms();
                }}
              >
                {t('project.delete')}
              </button>
              <button className="button" type="button" disabled={busy} onClick={resetForms}>
                {t('common.cancel')}
              </button>
            </div>
          )}
        </div>
      ) : null}

      {errorKey !== null ? (
        <p className="alert" role="alert">
          {t(errorKey)}
        </p>
      ) : null}
      {statusKey !== null ? (
        <p className="status" role="status">
          {t(statusKey)}
        </p>
      ) : null}
    </section>
  );
}
