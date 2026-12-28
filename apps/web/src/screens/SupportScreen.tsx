/** Preview-first redacted diagnostics. No transcript or memory body is read. */
import { useEffect, useState } from 'react';
import {
  exportSupportBundle,
  previewSupportBundle,
  t,
  type MessageKey,
  type SupportBundleInput,
  type SupportBundlePreview,
} from '@pi-mobile/core';
import type { VaultState } from '@pi-mobile/storage';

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

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    void (async () => {
      const [workspaces, memories, catalog] = await Promise.all([
        storage.store.list(),
        storage.store.listMemoryRefs(),
        storage.store.providerCatalog.get(),
      ]);
      let sessions = 0;
      for (const workspace of workspaces) {
        sessions += (await storage.store.listSessions(workspace.document.workspace_id)).length;
      }
      if (!cancelled) {
        setInput({
          ...initialInput(vaultState),
          counts: {
            workspaces: workspaces.length,
            sessions,
            memories: memories.length,
            providers: catalog?.catalog.providers.length ?? 0,
            models: catalog?.catalog.models.length ?? 0,
          },
        });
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
    </div>
  );
}
