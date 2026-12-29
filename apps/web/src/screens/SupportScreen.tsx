/** Preview-first redacted diagnostics and read-only redacted search audit inspection. */
import { useEffect, useState } from 'react';
import {
  exportSupportBundle,
  previewSupportBundle,
  t,
  type MessageKey,
  type SupportBundleInput,
  type SupportBundlePreview,
} from '@pi-mobile/core';
import type { StoredSearchAudit, StoredWorkspace, VaultState } from '@pi-mobile/storage';

import type { WebStorage } from '../lib/storage.js';

export interface SupportScreenProps {
  readonly storage: WebStorage;
  readonly vaultState: VaultState;
  readonly onBack: () => void;
}

function initialInput(vaultState: VaultState): SupportBundleInput {
  return {
    platform: 'web',
    appVersion: '0.0.0',
    locale: 'en',
    storage: 'available',
    vault: vaultState,
    counts: { workspaces: 0, sessions: 0, memories: 0, providers: 0, models: 0 },
  };
}

export function SupportScreen({ storage, vaultState, onBack }: SupportScreenProps) {
  const [input, setInput] = useState<SupportBundleInput>(() => initialInput(vaultState));
  const [preview, setPreview] = useState<SupportBundlePreview | null>(null);
  const [busy, setBusy] = useState(true);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [workspaces, setWorkspaces] = useState<readonly StoredWorkspace[]>([]);
  const [auditWorkspaceId, setAuditWorkspaceId] = useState('');
  const [auditSessionId, setAuditSessionId] = useState('');
  const [auditSessions, setAuditSessions] = useState<readonly { id: string; title: string }[]>([]);
  const [audits, setAudits] = useState<readonly StoredSearchAudit[] | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditErrorKey, setAuditErrorKey] = useState<MessageKey | null>(null);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    void (async () => {
      const [loadedWorkspaces, memories, catalog] = await Promise.all([
        storage.store.list(),
        storage.store.listMemoryRefs(),
        storage.store.providerCatalog.get(),
      ]);
      let sessions = 0;
      for (const workspace of loadedWorkspaces) {
        sessions += (await storage.store.listSessions(workspace.document.workspace_id)).length;
      }
      if (!cancelled) {
        setInput({
          ...initialInput(vaultState),
          counts: {
            workspaces: loadedWorkspaces.length,
            sessions,
            memories: memories.length,
            providers: catalog?.catalog.providers.length ?? 0,
            models: catalog?.catalog.models.length ?? 0,
          },
        });
        setWorkspaces(loadedWorkspaces);
        setAuditWorkspaceId((current) =>
          current !== '' || loadedWorkspaces.length === 0
            ? current
            : loadedWorkspaces[0]!.document.workspace_id,
        );
        setPreview(null);
      }
    })()
      .catch(() => {
        if (!cancelled) {
          setErrorKey('support.failed');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBusy(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [storage, vaultState]);

  useEffect(() => {
    let cancelled = false;
    if (auditWorkspaceId === '') {
      setAuditSessions([]);
      return () => {
        cancelled = true;
      };
    }
    void storage.store
      .listSessions(auditWorkspaceId)
      .then((entries) => {
        if (!cancelled) {
          setAuditSessions(entries.map((entry) => ({ id: entry.id, title: entry.title })));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAuditSessions([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [storage, auditWorkspaceId]);

  function showPreview(): void {
    const result = previewSupportBundle(input);
    if (result.ok) {
      setPreview(result.value);
      setErrorKey(null);
    } else {
      setPreview(null);
      setErrorKey('support.failed');
    }
  }

  function exportBundle(): void {
    if (preview === null) {
      return;
    }
    const result = exportSupportBundle(input);
    if (!result.ok) {
      setErrorKey('support.failed');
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
    setErrorKey(null);
  }

  async function loadAudits(): Promise<void> {
    if (auditWorkspaceId === '') {
      return;
    }
    setAuditBusy(true);
    setAuditErrorKey(null);
    try {
      const rows = await storage.store.searchAudits.listSearchAudits(
        auditWorkspaceId,
        auditSessionId === '' ? undefined : auditSessionId,
      );
      setAudits(rows);
    } catch {
      setAudits(null);
      setAuditErrorKey('webSearch.auditError');
    } finally {
      setAuditBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="row-between">
        <h2 className="panel-title">{t('support.title')}</h2>
        <button className="button button-small" type="button" onClick={onBack}>
          {t('memory.back')}
        </button>
      </div>
      <p className="notice">{t('privacy.localOnly')}</p>
      {errorKey !== null ? (
        <p className="alert" role="alert">
          {t(errorKey)}
        </p>
      ) : null}
      <div className="row">
        <button className="button" type="button" disabled={busy} onClick={showPreview}>
          {t('support.preview')}
        </button>
        <button
          className="button button-primary"
          type="button"
          disabled={busy || preview === null}
          onClick={exportBundle}
        >
          {t('support.export')}
        </button>
      </div>
      {preview !== null ? (
        <section className="panel stack" aria-label={t('support.clean')}>
          <p className="notice">{t('support.clean')}</p>
          <ul>
            {preview.files.map((file) => (
              <li key={file.path}>{file.path}</li>
            ))}
          </ul>
          <pre className="memory-body">{preview.diagnostics}</pre>
        </section>
      ) : null}

      <section className="panel stack" aria-labelledby="search-audit-title">
        <h3 id="search-audit-title" className="panel-title">
          {t('webSearch.auditSection')}
        </h3>
        <p className="notice">{t('webSearch.auditIntro')}</p>
        <div className="field">
          <label className="field-label" htmlFor="search-audit-workspace">
            {t('webSearch.auditWorkspace')}
          </label>
          <select
            id="search-audit-workspace"
            value={auditWorkspaceId}
            disabled={auditBusy || workspaces.length === 0}
            onChange={(event) => {
              setAuditWorkspaceId(event.target.value);
              setAuditSessionId('');
              setAudits(null);
            }}
          >
            {workspaces.map((workspace) => (
              <option key={workspace.document.workspace_id} value={workspace.document.workspace_id}>
                {workspace.document.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="search-audit-session">
            {t('webSearch.auditSession')}
          </label>
          <select
            id="search-audit-session"
            value={auditSessionId}
            disabled={auditBusy}
            onChange={(event) => {
              setAuditSessionId(event.target.value);
              setAudits(null);
            }}
          >
            <option value="">{t('webSearch.auditAllSessions')}</option>
            {auditSessions.map((session) => (
              <option key={session.id} value={session.id}>
                {session.id}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <button
            className="button"
            type="button"
            disabled={auditBusy || auditWorkspaceId === ''}
            onClick={() => void loadAudits()}
          >
            {t('webSearch.auditLoad')}
          </button>
        </div>
        {auditErrorKey !== null ? (
          <p className="alert" role="alert">
            {t(auditErrorKey)}
          </p>
        ) : null}
        {audits !== null && audits.length === 0 ? (
          <p className="notice">{t('webSearch.auditEmpty')}</p>
        ) : null}
        {audits !== null && audits.length > 0 ? (
          <ul className="search-audit-list" aria-label={t('webSearch.auditSection')}>
            {audits.map((row, index) => {
              const event = row.event;
              return (
                <li key={`${event.sessionRef}-${event.turnRef}-${String(index)}`}>
                  <dl className="search-audit-row" data-search-audit-row>
                    <dt>{t('webSearch.auditSessionRef')}</dt>
                    <dd>{event.sessionRef}</dd>
                    <dt>{t('webSearch.auditTurnRef')}</dt>
                    <dd>{event.turnRef}</dd>
                    <dt>{t('webSearch.auditProvider')}</dt>
                    <dd>{event.providerId}</dd>
                    <dt>{t('webSearch.auditTool')}</dt>
                    <dd>
                      {event.toolId} v{String(event.toolVersion)}
                    </dd>
                    <dt>{t('webSearch.auditTimestamp')}</dt>
                    <dd>{event.timestamp}</dd>
                    <dt>{t('webSearch.auditOutcome')}</dt>
                    <dd>{event.outcome}</dd>
                    <dt>{t('webSearch.auditCounts')}</dt>
                    <dd>
                      {String(event.counts.toolCalls)} calls · {String(event.counts.sources)}{' '}
                      sources
                    </dd>
                    <dt>{t('webSearch.auditCost')}</dt>
                    <dd>{event.costBucket}</dd>
                  </dl>
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
