/**
 * Preview-first import/export sheet (plan step 21).
 *
 * Everything is local: files are read through the browser file input, archive
 * bytes are downloaded through an object URL, and the shared storage services
 * perform zero durable writes/no network until explicit confirmation. The
 * preview shows files, sizes, projects, conflicts, attachments choice, what
 * leaves encryption and the secret-scan result.
 */
import { useEffect, useMemo, useState } from 'react';
import { t, type ImportConflict, type ImportKind, type PortabilityError } from '@pi-mobile/core';
import {
  confirmImport,
  exportWorkspaceArchive,
  previewImport,
  previewWorkspaceArchive,
  type ImportPreview,
  type ImportRequest,
  type WorkspaceExportPreview,
} from '@pi-mobile/storage';
import type { StoredWorkspace } from '@pi-mobile/storage';

import { newId, type WebStorage } from '../lib/storage.js';

export interface TransferScreenProps {
  readonly storage: WebStorage;
  readonly workspaces: readonly StoredWorkspace[];
  readonly activeWorkspaceId: string | null;
  readonly onWorkspacesChanged: () => Promise<void> | void;
}

type FormatChoice = 'auto' | ImportKind;

interface PickedFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

function errorText(error: PortabilityError): string {
  const parts: string[] = [error.code];
  if (error.detail !== undefined) {
    parts.push(error.detail);
  }
  if (error.path !== undefined) {
    parts.push(error.path);
  }
  if (error.ruleId !== undefined) {
    parts.push(error.ruleId);
  }
  if (error.scanCode !== undefined) {
    parts.push(error.scanCode);
  }
  if (error.contractCode !== undefined) {
    parts.push(error.contractCode);
  }
  if (error.piCode !== undefined) {
    parts.push(error.piCode);
  }
  return parts.join(' · ');
}

function basename(name: string): string {
  return name.split(/[\\/]/).at(-1) ?? name;
}

function detectKind(name: string, bytes: Uint8Array): ImportKind {
  const lower = basename(name).toLowerCase();
  if (
    lower.endsWith('.zip') ||
    (bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04)
  ) {
    return 'workspace-archive';
  }
  if (lower.endsWith('.jsonl')) {
    return 'pi-session';
  }
  if (lower.endsWith('.md') || lower.endsWith('.txt')) {
    return 'prompt';
  }
  if (lower.endsWith('.json')) {
    if (lower.includes('model-profile')) {
      return 'model-profile';
    }
    if (lower === 'models.json' || lower.includes('models')) {
      return 'pi-models';
    }
    return 'profile';
  }
  return 'workspace-archive';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function conflictLabel(conflict: ImportConflict): string {
  return `${conflict.kind} ${conflict.id} (${conflict.reason})`;
}

function ExportPreviewDetails({ preview }: { readonly preview: WorkspaceExportPreview }) {
  return (
    <section className="panel stack" aria-label={t('transfer.previewTitle')}>
      <h3 className="panel-title">{t('transfer.previewTitle')}</h3>
      <p className="notice">{t('transfer.noWrites')}</p>
      <p className="small">
        <strong>{preview.workspaceName}</strong> · {preview.workspaceId}
      </p>
      <p className="small">
        Projects: {preview.projects.length} · Sessions: {preview.sessions.length} · Memory:{' '}
        {preview.memoryCount} · Prompts: {preview.promptCount} · Providers: {preview.providerCount}{' '}
        · Models: {preview.modelCount} · Profiles: {preview.profileCount}
      </p>
      <p className="small">
        Uncompressed {formatBytes(preview.uncompressedBytes)} · Archive{' '}
        {formatBytes(preview.compressedBytes)}
      </p>
      <p className="notice">{t('transfer.leavesEncryption')}</p>
      <p className="small">
        {preview.secrets.secretRefsIncluded ? t('transfer.secretsRefs') : t('transfer.secretsNone')}
      </p>
      <p className="small">{t('transfer.scanClean')}</p>
      <div className="field">
        <span className="field-label">Projects</span>
        <ul>
          {preview.projects.map((project) => (
            <li key={project.id}>
              {project.name}
              {project.archived ? ' (archived)' : ''} · {String(project.sessionCount)} chats ·{' '}
              <code>{project.id}</code>
            </li>
          ))}
        </ul>
      </div>
      <div className="field">
        <span className="field-label">{t('transfer.filesTitle')}</span>
        <ul>
          {preview.files.map((file) => (
            <li key={file.path}>
              <code>{file.path}</code> · {file.kind} · {formatBytes(file.bytes)}
            </li>
          ))}
        </ul>
      </div>
      <div className="field">
        <span className="field-label">Attachments</span>
        {preview.attachmentOption.note === 'none-present' ? (
          <p className="small muted">This workspace has no historical attachments to include.</p>
        ) : (
          <div className="stack">
            <p className="small">
              {preview.attachmentOption.includedCount} included of{' '}
              {preview.attachmentOption.availableCount} historical attachment(s) ·{' '}
              {formatBytes(preview.attachmentOption.totalBytes)}
              {preview.attachmentOption.requested ? ' (explicit opt-in)' : ' (excluded by default)'}
            </p>
            <ul>
              {preview.attachmentOption.entries.map((entry) => (
                <li key={`${entry.sessionId}/${entry.attachmentId}`}>
                  {entry.filename} · {formatBytes(entry.byteLength)} · <code>{entry.sha256}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function ImportPreviewDetails({ preview }: { readonly preview: ImportPreview }) {
  const summary = preview.summary;
  return (
    <section className="panel stack" aria-label={t('transfer.previewTitle')}>
      <h3 className="panel-title">{t('transfer.previewTitle')}</h3>
      <p className="notice">{t('transfer.noWrites')}</p>
      <p className="small">
        {preview.kind} · <code>{preview.sourceName}</code>
      </p>
      {preview.target.workspaceName !== undefined ? (
        <p className="small">
          Target workspace: {preview.target.workspaceName} <code>{preview.target.workspaceId}</code>
          {preview.target.projectName !== undefined ? (
            <>
              {' '}
              · project: {preview.target.projectName} <code>{preview.target.projectId}</code>
            </>
          ) : null}
        </p>
      ) : null}
      <p className="small">
        Secret scan: {preview.secretScan.clean ? 'clean' : 'refused'}
        {preview.secretScan.ruleId !== undefined ? ` (${preview.secretScan.ruleId})` : ''}
      </p>
      {summary.workspace !== undefined ? (
        <p className="small">
          {summary.workspace.name}: projects {summary.workspace.projectCount} · sessions{' '}
          {summary.workspace.sessionCount} · memory {summary.workspace.memoryCount} · providers{' '}
          {summary.workspace.providerCount} · models {summary.workspace.modelCount} · profiles{' '}
          {summary.workspace.profileCount} · opaque Pi lines {summary.workspace.opaqueLineCount}
        </p>
      ) : null}
      {summary.projects !== undefined ? (
        <div className="field">
          <span className="field-label">Projects (project mapping preserved)</span>
          <ul>
            {summary.projects.map((project) => (
              <li key={project.id}>
                {project.name}
                {project.archived ? ' (archived)' : ''} · {String(project.sessionCount)} chats ·{' '}
                <code>{project.id}</code>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {summary.sessions !== undefined ? (
        <div className="field">
          <span className="field-label">Sessions</span>
          <ul>
            {summary.sessions.map((session) => (
              <li key={session.id}>
                {session.title} · <code>{session.id}</code> · {formatBytes(session.bytes)}
                {session.opaqueLineCount > 0
                  ? ` · ${String(session.opaqueLineCount)} opaque Pi line(s) retained inert`
                  : ''}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {summary.memories !== undefined && summary.memories.length > 0 ? (
        <div className="field">
          <span className="field-label">Memory Markdown</span>
          <ul>
            {summary.memories.map((memory) => (
              <li key={memory.id}>
                {memory.title} · <code>memory/{memory.id}.md</code> · {formatBytes(memory.bytes)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {summary.prompts !== undefined && summary.prompts.length > 0 ? (
        <div className="field">
          <span className="field-label">Prompts</span>
          <ul>
            {summary.prompts.map((prompt) => (
              <li key={prompt.path}>
                <code>{prompt.path}</code>
                {prompt.targetField !== undefined ? ` → ${prompt.targetField}` : ''} ·{' '}
                {formatBytes(prompt.bytes)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {summary.profiles !== undefined && summary.profiles.length > 0 ? (
        <div className="field">
          <span className="field-label">Profiles</span>
          <ul>
            {summary.profiles.map((profile) => (
              <li key={profile.profileId}>
                {profile.name} · <code>{profile.profileId}</code>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {summary.catalog !== undefined ? (
        <div className="field">
          <span className="field-label">Config / model catalog</span>
          <p className="small">
            Providers {summary.catalog.providers.length} · models {summary.catalog.models.length} ·
            credential values dropped {summary.catalog.droppedCredentialCount} · credential refs and
            LAN consent stripped
          </p>
          <ul>
            {summary.catalog.providers.map((provider) => (
              <li key={provider.id}>
                {provider.name} · <code>{provider.id}</code> · {provider.api} ·{' '}
                {String(provider.modelCount)} model(s)
              </li>
            ))}
            {summary.catalog.models.map((model) => (
              <li key={`${model.provider}/${model.id}`}>
                model{' '}
                <code>
                  {model.provider}/{model.id}
                </code>
                {model.wireId !== undefined ? ` · wire ${model.wireId}` : ''}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {summary.attachments !== undefined ? (
        <div className="field">
          <span className="field-label">Attachments</span>
          <p className="small">
            {summary.attachments.included
              ? `${String(summary.attachments.presentCount)} included by explicit opt-in`
              : `${String(summary.attachments.presentCount)} present in archive; excluded from this import unless opted in`}{' '}
            · {formatBytes(summary.attachments.totalBytes)}
          </p>
          {summary.attachments.entries.length > 0 ? (
            <ul>
              {summary.attachments.entries.map((entry) => (
                <li key={`${entry.sessionId}/${entry.attachmentId}`}>
                  {entry.filename} · {formatBytes(entry.byteLength)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {summary.files !== undefined ? (
        <div className="field">
          <span className="field-label">{t('transfer.filesTitle')}</span>
          <ul>
            {summary.files.map((file) => (
              <li key={file.path}>
                <code>{file.path}</code> · {file.kind} · {formatBytes(file.bytes)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {preview.conflicts.length > 0 ? (
        <div className="field" role="alert">
          <span className="field-label">{t('transfer.conflictsTitle')}</span>
          <ul>
            {preview.conflicts.map((conflict) => (
              <li key={`${conflict.kind}:${conflict.id}:${conflict.reason}`}>
                {conflictLabel(conflict)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="field">
        <span className="field-label">{t('transfer.warningsTitle')}</span>
        <ul>
          {preview.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      </div>
      <p className="small">{t('transfer.secretsNone')}</p>
      <p className="small">
        Imported data cannot grant trust, tools, preprocessing, LAN consent, endpoint authorization
        or credentials. Opaque secret references stay inert and require an explicit reconnect.
      </p>
    </section>
  );
}

export function TransferScreen({
  storage,
  workspaces,
  activeWorkspaceId,
  onWorkspacesChanged,
}: TransferScreenProps) {
  const initialWorkspaceId =
    activeWorkspaceId !== null &&
    workspaces.some((workspace) => workspace.document.workspace_id === activeWorkspaceId)
      ? activeWorkspaceId
      : (workspaces[0]?.document.workspace_id ?? '');

  // Export state.
  const [exportWorkspaceId, setExportWorkspaceId] = useState(initialWorkspaceId);
  const [exportIncludeAttachments, setExportIncludeAttachments] = useState(false);
  const [exportConsent, setExportConsent] = useState(false);
  const [exportPreview, setExportPreview] = useState<WorkspaceExportPreview | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState(false);

  // Import state.
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [formatChoice, setFormatChoice] = useState<FormatChoice>('auto');
  const [importWorkspaceId, setImportWorkspaceId] = useState(initialWorkspaceId);
  const [importProjectId, setImportProjectId] = useState('');
  const [includeAttachments, setIncludeAttachments] = useState(false);
  const [conflictPolicy, setConflictPolicy] = useState<'reject' | 'new-ids' | 'replace'>('reject');
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  const selectedImportWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.document.workspace_id === importWorkspaceId),
    [workspaces, importWorkspaceId],
  );
  useEffect(() => {
    const defaultProject = selectedImportWorkspace?.document.defaultProjectId ?? '';
    setImportProjectId((current) => {
      if (
        current !== '' &&
        selectedImportWorkspace?.document.projects.some((project) => project.id === current) ===
          true
      ) {
        return current;
      }
      return defaultProject;
    });
  }, [selectedImportWorkspace]);

  const detectedKind: ImportKind | null =
    picked === null ? null : detectKind(picked.name, picked.bytes);
  const effectiveKind: ImportKind | null = formatChoice === 'auto' ? detectedKind : formatChoice;

  function invalidateImportPreview(): void {
    setImportPreview(null);
    setImportError(null);
    setImportStatus(null);
  }

  function invalidateExportPreview(): void {
    setExportPreview(null);
    setExportError(null);
    setExportStatus(null);
    setExportConsent(false);
  }

  async function pickFile(file: File | null): Promise<void> {
    setPicked(null);
    setFormatChoice('auto');
    invalidateImportPreview();
    if (file === null) {
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    setPicked({ name: file.name, bytes });
  }

  function buildImportRequest(): ImportRequest | null {
    if (picked === null || effectiveKind === null) {
      return null;
    }
    const common = {
      filename: basename(picked.name),
      bytes: picked.bytes,
      conflictPolicy,
      generateId: newId,
    };
    switch (effectiveKind) {
      case 'workspace-archive':
        return {
          kind: 'workspace-archive',
          archive: picked.bytes,
          includeAttachments,
          conflictPolicy,
          generateId: newId,
        };
      case 'pi-session':
        if (importWorkspaceId === '' || importProjectId === '') {
          return null;
        }
        return {
          ...common,
          kind: 'pi-session',
          targetWorkspaceId: importWorkspaceId,
          targetProjectId: importProjectId,
        };
      case 'pi-models':
        return { ...common, kind: 'pi-models' };
      case 'model-profile':
      case 'profile':
        return {
          ...common,
          kind: effectiveKind,
          ...(importWorkspaceId === '' ? {} : { targetWorkspaceId: importWorkspaceId }),
        };
      case 'prompt':
        if (importWorkspaceId === '') {
          return null;
        }
        return { ...common, kind: 'prompt', targetWorkspaceId: importWorkspaceId };
      default:
        return null;
    }
  }

  async function handleImportPreview(): Promise<void> {
    const request = buildImportRequest();
    if (request === null) {
      setImportError('Select a file and target workspace/project first.');
      return;
    }
    setImportBusy(true);
    setImportError(null);
    setImportStatus(null);
    try {
      const result = await previewImport(storage.store, request);
      if (result.ok) {
        setImportPreview(result.value);
      } else {
        setImportPreview(null);
        setImportError(errorText(result.error));
      }
    } finally {
      setImportBusy(false);
    }
  }

  async function handleImportConfirm(): Promise<void> {
    const request = buildImportRequest();
    if (request === null || importPreview === null || !importPreview.canCommit) {
      return;
    }
    setImportBusy(true);
    setImportError(null);
    try {
      const result = await confirmImport(storage.store, { ...request, confirmed: true });
      if (!result.ok) {
        setImportError(errorText(result.error));
        return;
      }
      const committed = result.value;
      setImportStatus(
        `${t('transfer.imported')} workspace ${committed.workspaceId ?? '-'} · sessions ${String(
          committed.sessionIds?.length ?? 0,
        )} · memory ${String(committed.memoryIds?.length ?? 0)} · attachments ${String(
          committed.attachmentIds?.length ?? 0,
        )} · providers ${String(committed.providerIds?.length ?? 0)}`,
      );
      setImportPreview(null);
      await onWorkspacesChanged();
    } finally {
      setImportBusy(false);
    }
  }

  async function handleExportPreview(): Promise<void> {
    if (exportWorkspaceId === '') {
      return;
    }
    setExportBusy(true);
    setExportError(null);
    setExportStatus(null);
    try {
      const result = await previewWorkspaceArchive(storage.store, {
        workspaceId: exportWorkspaceId,
        ...(exportIncludeAttachments ? { includeAttachments: true } : {}),
      });
      if (result.ok) {
        setExportPreview(result.value);
      } else {
        setExportPreview(null);
        setExportError(errorText(result.error));
      }
    } finally {
      setExportBusy(false);
    }
  }

  async function handleExportConfirm(): Promise<void> {
    if (exportWorkspaceId === '' || exportPreview === null || !exportConsent) {
      return;
    }
    setExportBusy(true);
    setExportError(null);
    try {
      const result = await exportWorkspaceArchive(storage.store, {
        workspaceId: exportWorkspaceId,
        includeAttachments: exportIncludeAttachments,
        confirmed: true,
      });
      if (!result.ok) {
        setExportError(errorText(result.error));
        return;
      }
      const bytes = Uint8Array.from(result.value.bytes);
      const url = URL.createObjectURL(
        new Blob([bytes.buffer as ArrayBuffer], { type: 'application/zip' }),
      );
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.value.filename;
      anchor.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 0);
      setExportStatus(t('transfer.exported'));
    } finally {
      setExportBusy(false);
    }
  }

  return (
    <div className="stack">
      <section className="panel stack" aria-labelledby="transfer-import-title">
        <h2 id="transfer-import-title" className="panel-title">
          {t('transfer.importSection')}
        </h2>
        <p className="notice">{t('transfer.noWrites')}</p>
        <div className="field">
          <label className="field-label" htmlFor="transfer-import-file">
            {t('transfer.fileLabel')}
          </label>
          <input
            id="transfer-import-file"
            className="input"
            type="file"
            accept=".zip,.jsonl,.json,.md,.txt"
            disabled={importBusy}
            onChange={(event) => {
              void pickFile(event.target.files?.[0] ?? null);
            }}
          />
          {picked !== null ? (
            <p className="small muted">
              <code>{basename(picked.name)}</code> · {formatBytes(picked.bytes.length)}
            </p>
          ) : (
            <p className="small muted">{t('transfer.selectFile')}</p>
          )}
        </div>
        <div className="field">
          <label className="field-label" htmlFor="transfer-import-format">
            {t('transfer.formatLabel')}
          </label>
          <select
            id="transfer-import-format"
            className="select"
            value={formatChoice}
            disabled={importBusy}
            onChange={(event) => {
              setFormatChoice(event.target.value as FormatChoice);
              invalidateImportPreview();
            }}
          >
            <option value="auto">{t('transfer.formatAuto')}</option>
            <option value="workspace-archive">{t('transfer.formatWorkspace')}</option>
            <option value="pi-session">{t('transfer.formatSession')}</option>
            <option value="pi-models">{t('transfer.formatModels')}</option>
            <option value="model-profile">{t('transfer.formatModelProfile')}</option>
            <option value="prompt">{t('transfer.formatPrompt')}</option>
            <option value="profile">{t('transfer.formatProfile')}</option>
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="transfer-import-workspace">
            {t('transfer.targetWorkspace')}
          </label>
          <select
            id="transfer-import-workspace"
            className="select"
            value={importWorkspaceId}
            disabled={importBusy || workspaces.length === 0}
            onChange={(event) => {
              setImportWorkspaceId(event.target.value);
              invalidateImportPreview();
            }}
          >
            {workspaces.length === 0 ? <option value="">—</option> : null}
            {workspaces.map((workspace) => (
              <option key={workspace.document.workspace_id} value={workspace.document.workspace_id}>
                {workspace.document.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="transfer-import-project">
            {t('transfer.targetProject')}
          </label>
          <select
            id="transfer-import-project"
            className="select"
            value={importProjectId}
            disabled={importBusy || selectedImportWorkspace === undefined}
            onChange={(event) => {
              setImportProjectId(event.target.value);
              invalidateImportPreview();
            }}
          >
            {(selectedImportWorkspace?.document.projects ?? []).map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
                {project.archived ? ' (archived)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="transfer-import-conflict">
            {t('transfer.conflictPolicy')}
          </label>
          <select
            id="transfer-import-conflict"
            className="select"
            value={conflictPolicy}
            disabled={importBusy}
            onChange={(event) => {
              setConflictPolicy(event.target.value as 'reject' | 'new-ids' | 'replace');
              invalidateImportPreview();
            }}
          >
            <option value="reject">{t('transfer.conflictReject')}</option>
            <option value="new-ids">{t('transfer.conflictNewIds')}</option>
            <option value="replace">{t('transfer.conflictReplace')}</option>
          </select>
        </div>
        {effectiveKind === 'workspace-archive' ? (
          <div className="field">
            <label className="row" htmlFor="transfer-import-attachments">
              <input
                id="transfer-import-attachments"
                type="checkbox"
                checked={includeAttachments}
                disabled={importBusy}
                onChange={(event) => {
                  setIncludeAttachments(event.target.checked);
                  invalidateImportPreview();
                }}
              />
              {t('transfer.includeAttachments')}
            </label>
            <p className="notice">{t('transfer.includeAttachmentsHint')}</p>
          </div>
        ) : null}
        {importError !== null ? (
          <p className="alert" role="alert">
            {t('transfer.failed')} <code>{importError}</code>
          </p>
        ) : null}
        {importStatus !== null ? (
          <p className="status" role="status">
            {importStatus}
          </p>
        ) : null}
        <div className="row">
          <button
            className="button"
            type="button"
            disabled={importBusy || picked === null}
            onClick={() => void handleImportPreview()}
          >
            {t('transfer.importPreview')}
          </button>
          <button
            className="button button-primary"
            type="button"
            disabled={importBusy || importPreview === null || !importPreview.canCommit}
            onClick={() => void handleImportConfirm()}
          >
            {t('transfer.importConfirm')}
          </button>
        </div>
        {importPreview !== null ? <ImportPreviewDetails preview={importPreview} /> : null}
      </section>

      <section className="panel stack" aria-labelledby="transfer-export-title">
        <h2 id="transfer-export-title" className="panel-title">
          {t('transfer.exportSection')}
        </h2>
        <div className="field">
          <label className="field-label" htmlFor="transfer-export-workspace">
            {t('transfer.exportWorkspace')}
          </label>
          <select
            id="transfer-export-workspace"
            className="select"
            value={exportWorkspaceId}
            disabled={exportBusy || workspaces.length === 0}
            onChange={(event) => {
              setExportWorkspaceId(event.target.value);
              invalidateExportPreview();
            }}
          >
            {workspaces.length === 0 ? <option value="">—</option> : null}
            {workspaces.map((workspace) => (
              <option key={workspace.document.workspace_id} value={workspace.document.workspace_id}>
                {workspace.document.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="row" htmlFor="transfer-export-attachments">
            <input
              id="transfer-export-attachments"
              type="checkbox"
              checked={exportIncludeAttachments}
              disabled={exportBusy}
              onChange={(event) => {
                setExportIncludeAttachments(event.target.checked);
                invalidateExportPreview();
              }}
            />
            {t('transfer.includeAttachments')}
          </label>
          <p className="notice">{t('transfer.includeAttachmentsHint')}</p>
        </div>
        {exportError !== null ? (
          <p className="alert" role="alert">
            {t('transfer.failed')} <code>{exportError}</code>
          </p>
        ) : null}
        {exportStatus !== null ? (
          <p className="status" role="status">
            {exportStatus}
          </p>
        ) : null}
        <div className="row">
          <button
            className="button"
            type="button"
            disabled={exportBusy || exportWorkspaceId === ''}
            onClick={() => void handleExportPreview()}
          >
            {t('transfer.exportPreview')}
          </button>
        </div>
        {exportPreview !== null ? (
          <>
            <ExportPreviewDetails preview={exportPreview} />
            <div className="field">
              <label className="row" htmlFor="transfer-export-consent">
                <input
                  id="transfer-export-consent"
                  type="checkbox"
                  checked={exportConsent}
                  disabled={exportBusy}
                  onChange={(event) => {
                    setExportConsent(event.target.checked);
                  }}
                />
                {t('transfer.consentLabel')}
              </label>
            </div>
            <div className="row">
              <button
                className="button button-primary"
                type="button"
                disabled={exportBusy || !exportConsent}
                onClick={() => void handleExportConfirm()}
              >
                {t('transfer.exportConfirm')}
              </button>
            </div>
          </>
        ) : null}
      </section>
    </div>
  );
}
