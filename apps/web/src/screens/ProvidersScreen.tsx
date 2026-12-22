/**
 * Provider settings: list, create, edit and delete providers and models, enter
 * a key, and run the explicit Test/Probe checks.
 *
 * Every mutation goes through `ProviderCatalogRepository` and the secret
 * sources; the screen never touches IndexedDB, the vault envelope or a network
 * global. Test/Probe call the core use cases with the composed Web transport,
 * so endpoint preflight, credential resolution, caps and the success rule are
 * the product's, not this component's.
 *
 * A secret is write-only: the input is cleared after saving and the screen only
 * ever reports that a key is configured. No plaintext key is rendered back.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CONFIG_EXPORT_FILENAME,
  isProbeRequiresTest,
  probeProvider,
  t,
  testProvider,
  type ConfigCatalog,
  type MessageKey,
  type ProviderDocument,
  type ProviderProtocol,
  type SecretRef,
} from '@pi-mobile/core';
import { createConfigExportService } from '@pi-mobile/storage';

import {
  MODEL_INPUT_LABELS,
  MODEL_INPUT_MODALITIES,
  PROVIDER_PROTOCOL_LABELS,
} from '../lib/labels.js';
import {
  EMPTY_CATALOG,
  EMPTY_MODEL_FORM,
  EMPTY_PROVIDER_FORM,
  buildModel,
  buildProvider,
  capabilitySourceKey,
  endpointFor,
  modelById,
  modelFormValues,
  modelsOf,
  providerById,
  providerFormValues,
  providerHasSecret,
  providerSecretRefs,
  resolveProviderSelection,
  withModel,
  withProvider,
  withProviderSecret,
  withoutModel,
  withoutProvider,
  withoutProviderSecret,
  type ModelFormValues,
  type ProviderFormValues,
} from '../lib/providers.js';
import { errorMessageKey } from '../lib/errors.js';
import type { WebStorage } from '../lib/storage.js';

export interface ProvidersScreenProps {
  readonly storage: WebStorage;
  readonly onBack: () => void;
}

type SecretMode = 'session' | 'encrypted';
type RunningCheck = 'test' | 'probe';

interface CheckDisplay {
  readonly kind: RunningCheck;
  readonly ok: boolean;
  readonly origin: string | null;
  readonly latencyMs: number;
  readonly status: number | null;
  readonly errorCode: string | null;
  readonly requiresTest: boolean;
  readonly reportedModels: number | null;
  readonly updatedModels: readonly string[];
}

function selectionKey(providerId: string | null, modelId: string | null, baseUrl: string): string {
  return `${providerId ?? ''}|${modelId ?? ''}|${baseUrl}`;
}

function checkSummary(display: CheckDisplay): string {
  const parts = [
    `${t('providers.resultOrigin')}: ${display.origin ?? '-'}`,
    `${t('providers.resultStatus')}: ${display.status === null ? '-' : String(display.status)}`,
    `${t('providers.resultLatency')}: ${String(display.latencyMs)} ms`,
  ];
  if (display.errorCode !== null) {
    parts.push(`${t('providers.resultError')}: ${display.errorCode}`);
  }
  if (display.reportedModels !== null) {
    parts.push(`${t('providers.resultUpdatedModels')}: ${String(display.reportedModels)}`);
  }
  return parts.join(' · ');
}

export function ProvidersScreen({ storage, onBack }: ProvidersScreenProps) {
  const [catalog, setCatalog] = useState<ConfigCatalog>(EMPTY_CATALOG);
  const [revision, setRevision] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [statusKey, setStatusKey] = useState<MessageKey | null>(null);

  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);
  const [providerEditing, setProviderEditing] = useState<ProviderDocument | null>(null);
  const [providerForm, setProviderForm] = useState<ProviderFormValues>(EMPTY_PROVIDER_FORM);
  const [confirmingProviderDelete, setConfirmingProviderDelete] = useState(false);

  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [modelForm, setModelForm] = useState<ModelFormValues>(EMPTY_MODEL_FORM);
  const [confirmingModelDelete, setConfirmingModelDelete] = useState(false);

  const [secret, setSecret] = useState('');
  const [secretMode, setSecretMode] = useState<SecretMode>('session');

  const [running, setRunning] = useState<RunningCheck | null>(null);
  const [testDisplay, setTestDisplay] = useState<CheckDisplay | null>(null);
  const [probeDisplay, setProbeDisplay] = useState<CheckDisplay | null>(null);
  const [testPassedKey, setTestPassedKey] = useState<string | null>(null);
  const [exportedText, setExportedText] = useState<string | null>(null);
  const [exportErrorKey, setExportErrorKey] = useState<MessageKey | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const reload = useCallback(async (): Promise<void> => {
    const stored = await storage.store.providerCatalog.get();
    if (stored === null) {
      setCatalog(EMPTY_CATALOG);
      setRevision(null);
      return;
    }
    setCatalog(stored.catalog);
    setRevision(stored.revision);
  }, [storage]);

  useEffect(() => {
    let disposed = false;
    reload()
      .catch(() => {
        if (!disposed) {
          setErrorKey('error.generic');
        }
      })
      .finally(() => {
        if (!disposed) {
          setLoading(false);
        }
      });
    return () => {
      disposed = true;
    };
  }, [reload]);

  const selectedProvider =
    selectedProviderId === null ? null : (providerById(catalog, selectedProviderId) ?? null);
  const selectedModel =
    selectedProvider === null || selectedModelId === null
      ? null
      : (modelById(catalog, selectedProvider.id, selectedModelId) ?? null);
  const providerModels = selectedProvider === null ? [] : modelsOf(catalog, selectedProvider.id);

  const formEndpoint =
    providerForm.baseUrl.trim().length === 0
      ? null
      : endpointFor({
          id: 'preview',
          name: 'preview',
          baseUrl: providerForm.baseUrl,
          api: providerForm.api,
          allowLanHttp: providerForm.allowLanHttp,
        });
  const savedEndpoint = selectedProvider === null ? null : endpointFor(selectedProvider);
  const currentSelectionKey = selectionKey(
    selectedProvider?.id ?? null,
    selectedModel?.id ?? null,
    selectedProvider?.baseUrl ?? '',
  );
  const probeAllowed =
    testPassedKey !== null && testPassedKey === currentSelectionKey && running === null;

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setErrorKey(null);
    setStatusKey(null);
    try {
      await action();
    } catch (error) {
      setErrorKey(errorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function saveCatalog(next: ConfigCatalog): Promise<void> {
    const stored = await storage.store.providerCatalog.put(next, revision);
    setCatalog(stored.catalog);
    setRevision(stored.revision);
  }

  function resetChecks(): void {
    abortRef.current?.abort();
    setTestDisplay(null);
    setProbeDisplay(null);
    setTestPassedKey(null);
  }

  function selectProvider(provider: ProviderDocument | null): void {
    resetChecks();
    setSelectedProviderId(provider?.id ?? null);
    setProviderEditing(provider);
    setProviderForm(provider === null ? EMPTY_PROVIDER_FORM : providerFormValues(provider));
    setSelectedModelId(null);
    setModelForm(EMPTY_MODEL_FORM);
    setConfirmingProviderDelete(false);
    setConfirmingModelDelete(false);
    setSecret('');
  }

  function patchProvider(values: Partial<ProviderFormValues>): void {
    setProviderForm((current) => ({ ...current, ...values }));
  }

  function patchModel(values: Partial<ModelFormValues>): void {
    setModelForm((current) => ({ ...current, ...values }));
  }

  function handleEndpointChange(value: string): void {
    // Consent belongs to one endpoint: editing the URL always clears it, and
    // the core update rule enforces the same decision on save.
    patchProvider({ baseUrl: value, allowLanHttp: false });
    resetChecks();
  }

  function validateProviderForm(): boolean {
    if (providerForm.id.trim().length === 0 || providerForm.name.trim().length === 0) {
      setErrorKey('providers.idRequired');
      return false;
    }
    if (providerEditing === null && providerById(catalog, providerForm.id.trim()) !== undefined) {
      setErrorKey('error.conflict');
      return false;
    }
    if (providerForm.baseUrl.trim().length === 0) {
      setErrorKey('providers.endpointInvalid');
      return false;
    }
    return true;
  }

  async function handleProviderSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!validateProviderForm()) {
      return;
    }
    const built = buildProvider(providerForm, providerEditing ?? undefined);
    if (!built.ok) {
      setErrorKey('providers.endpointInvalid');
      return;
    }
    const provider = built.value;
    await run(async () => {
      let issued: SecretRef | null = null;
      let nextProvider = provider;
      const previousRefs = providerEditing === null ? [] : providerSecretRefs(providerEditing);
      const secretText = secret.trim();
      if (secretText.length > 0) {
        const bytes = new TextEncoder().encode(secretText);
        try {
          issued =
            secretMode === 'session'
              ? await storage.secretSources.issueSession(bytes)
              : await storage.secretSources.issuePersistent(bytes);
        } finally {
          bytes.fill(0);
        }
        nextProvider = withProviderSecret(provider, issued);
      }
      try {
        await saveCatalog(withProvider(catalog, nextProvider));
      } catch (error) {
        if (issued !== null) {
          await storage.secretSources.revoke(issued);
        }
        throw error;
      }
      const kept = new Set(providerSecretRefs(nextProvider));
      const replaced = previousRefs.filter((ref) => !kept.has(ref));
      if (replaced.length > 0) {
        await storage.secretSources.revokeProvider(replaced);
      }
      setProviderEditing(nextProvider);
      setSelectedProviderId(nextProvider.id);
      setProviderForm(providerFormValues(nextProvider));
      setSecret('');
      setStatusKey('providers.saved');
    });
  }

  async function handleProviderDelete(): Promise<void> {
    if (providerEditing === null) {
      return;
    }
    const refs = providerSecretRefs(providerEditing);
    const providerId = providerEditing.id;
    await run(async () => {
      await saveCatalog(withoutProvider(catalog, providerId));
      if (refs.length > 0) {
        await storage.secretSources.revokeProvider(refs);
      }
      selectProvider(null);
      setStatusKey('providers.deleted');
    });
  }

  async function handleRemoveSecret(): Promise<void> {
    if (providerEditing === null) {
      return;
    }
    const refs = providerSecretRefs(providerEditing);
    const next = withoutProviderSecret(providerEditing);
    await run(async () => {
      await saveCatalog(withProvider(catalog, next));
      if (refs.length > 0) {
        await storage.secretSources.revokeProvider(refs);
      }
      setProviderEditing(next);
      setProviderForm(providerFormValues(next));
      setStatusKey('providers.saved');
    });
  }

  async function handleModelSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (selectedProvider === null) {
      return;
    }
    if (modelForm.id.trim().length === 0) {
      setErrorKey('providers.idRequired');
      return;
    }
    if (
      selectedModelId === null &&
      modelById(catalog, selectedProvider.id, modelForm.id.trim()) !== undefined
    ) {
      setErrorKey('error.conflict');
      return;
    }
    const built = buildModel(selectedProvider.id, modelForm);
    if (!built.ok) {
      setErrorKey('providers.numberInvalid');
      return;
    }
    const model = built.value;
    await run(async () => {
      await saveCatalog(withModel(catalog, model));
      setSelectedModelId(model.id);
      setModelForm(modelFormValues(model));
      setConfirmingModelDelete(false);
      resetChecks();
      setStatusKey('providers.modelSaved');
    });
  }

  async function handleModelDelete(): Promise<void> {
    if (selectedProvider === null || selectedModel === null) {
      return;
    }
    const target = selectedModel;
    await run(async () => {
      await saveCatalog(withoutModel(catalog, target));
      setSelectedModelId(null);
      setModelForm(EMPTY_MODEL_FORM);
      setConfirmingModelDelete(false);
      resetChecks();
      setStatusKey('providers.modelDeleted');
    });
  }

  async function runCheck(kind: RunningCheck): Promise<void> {
    if (selectedProvider === null) {
      return;
    }
    if (selectedModel === null) {
      setErrorKey('providers.modelRequired');
      return;
    }
    if (!providerHasSecret(selectedProvider)) {
      setErrorKey('providers.secretRequired');
      return;
    }
    const resolved = resolveProviderSelection(catalog, selectedProvider.id, selectedModel.id);
    if (!resolved.ok || resolved.value.provider === null || resolved.value.model === null) {
      setErrorKey('error.generic');
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(kind);
    setErrorKey(null);
    if (kind === 'test') {
      setTestDisplay(null);
      setProbeDisplay(null);
      setTestPassedKey(null);
    } else {
      setProbeDisplay(null);
    }
    try {
      if (kind === 'test') {
        const result = await testProvider({
          config: resolved.value,
          model: resolved.value.model,
          secretSource: storage.secretSources,
          transport: storage.transport.check,
          signal: controller.signal,
          now: () => Date.now(),
        });
        if (result.ok) {
          setTestDisplay({
            kind,
            ok: true,
            origin: result.origin,
            latencyMs: result.latencyMs,
            status: result.status,
            errorCode: null,
            requiresTest: false,
            reportedModels: null,
            updatedModels: [],
          });
          setTestPassedKey(currentSelectionKey);
        } else {
          setTestDisplay({
            kind,
            ok: false,
            origin: result.origin,
            latencyMs: result.latencyMs,
            status: null,
            errorCode: result.error.code,
            requiresTest: false,
            reportedModels: null,
            updatedModels: [],
          });
        }
        return;
      }
      const result = await probeProvider({
        config: resolved.value,
        secretSource: storage.secretSources,
        metadata: storage.transport.metadata,
        catalog: storage.store.providerCatalog,
        signal: controller.signal,
        now: () => Date.now(),
        testPassed: probeAllowed,
      });
      if (result.ok) {
        setProbeDisplay({
          kind,
          ok: true,
          origin: result.origin,
          latencyMs: result.latencyMs,
          status: result.status,
          errorCode: null,
          requiresTest: false,
          reportedModels: result.reportedModels,
          updatedModels: result.updatedModels,
        });
        await reload();
      } else {
        setProbeDisplay({
          kind,
          ok: false,
          origin: result.origin,
          latencyMs: result.latencyMs,
          status: null,
          errorCode: result.error.code,
          requiresTest: isProbeRequiresTest(result.error),
          reportedModels: null,
          updatedModels: [],
        });
      }
    } finally {
      abortRef.current = null;
      setRunning(null);
    }
  }

  /**
   * Export the default `config.json` through the storage service: it reads the
   * encrypted catalog only, so a secret row or the vault envelope can never
   * enter the document. A refusal is shown as a typed failure, never as a
   * partial file.
   */
  async function handleExport(): Promise<void> {
    setExportErrorKey(null);
    await run(async () => {
      const service = createConfigExportService({ catalog: storage.store.providerCatalog });
      const result = await service.exportConfig();
      if (!result.ok) {
        setExportedText(null);
        setExportErrorKey('providers.exportFailed');
        return;
      }
      setExportedText(result.value.text);
    });
  }

  const providerListEmpty = catalog.providers.length === 0;
  const secretConfigured = providerEditing !== null && providerHasSecret(providerEditing);

  return (
    <div className="stack">
      <div className="row-between">
        <h2 id="providers-title" className="panel-title">
          {t('providers.title')}
        </h2>
        <button className="button" type="button" onClick={onBack}>
          {t('providers.back')}
        </button>
      </div>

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

      <div className="layout-split">
        <section className="panel stack" aria-labelledby="provider-list-title">
          <div className="row-between">
            <h3 id="provider-list-title" className="panel-title">
              {t('providers.selectProvider')}
            </h3>
            <button
              className="button button-small"
              type="button"
              onClick={() => {
                selectProvider(null);
              }}
            >
              {t('providers.create')}
            </button>
          </div>
          {loading ? (
            <div className="centered" aria-busy="true" />
          ) : providerListEmpty ? (
            <p className="muted">{t('providers.empty')}</p>
          ) : (
            <ul className="list">
              {catalog.providers.map((provider) => {
                const active = provider.id === selectedProviderId;
                return (
                  <li key={provider.id} className="list-item" data-active={active}>
                    <button
                      className="list-item-button"
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        selectProvider(provider);
                      }}
                    >
                      <span className="list-item-title">{provider.name}</span>
                      <span className="row small muted">
                        {PROVIDER_PROTOCOL_LABELS[provider.api]}
                        {' · '}
                        {provider.id}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="panel stack" aria-labelledby="provider-form-title">
          <h3 id="provider-form-title" className="panel-title">
            {providerEditing === null ? t('providers.create') : t('providers.edit')}
          </h3>

          <form className="stack" onSubmit={(event) => void handleProviderSubmit(event)} noValidate>
            <div className="field">
              <label className="field-label" htmlFor="provider-id">
                {t('providers.idLabel')}
              </label>
              <input
                id="provider-id"
                className="input"
                value={providerForm.id}
                disabled={busy || providerEditing !== null}
                onChange={(event) => {
                  patchProvider({ id: event.target.value });
                }}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="provider-name">
                {t('providers.nameLabel')}
              </label>
              <input
                id="provider-name"
                className="input"
                value={providerForm.name}
                disabled={busy}
                onChange={(event) => {
                  patchProvider({ name: event.target.value });
                }}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="provider-api">
                {t('providers.protocolLabel')}
              </label>
              <select
                id="provider-api"
                className="select"
                value={providerForm.api}
                disabled={busy}
                onChange={(event) => {
                  patchProvider({ api: event.target.value as ProviderProtocol });
                }}
              >
                {(Object.keys(PROVIDER_PROTOCOL_LABELS) as readonly ProviderProtocol[]).map(
                  (protocol) => (
                    <option key={protocol} value={protocol}>
                      {PROVIDER_PROTOCOL_LABELS[protocol]}
                    </option>
                  ),
                )}
              </select>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="provider-endpoint">
                {t('providers.endpointLabel')}
              </label>
              <input
                id="provider-endpoint"
                className="input"
                inputMode="url"
                value={providerForm.baseUrl}
                disabled={busy}
                aria-invalid={formEndpoint !== null && formEndpoint.decision === 'deny'}
                onChange={(event) => {
                  handleEndpointChange(event.target.value);
                }}
              />
              <p id="provider-origin" className="small muted">
                {t('providers.endpointOrigin')}:{' '}
                {formEndpoint?.origin ?? t('providers.endpointDenied')}
              </p>
            </div>

            <div className="field">
              <label className="row" htmlFor="provider-allow-lan">
                <input
                  id="provider-allow-lan"
                  type="checkbox"
                  checked={providerForm.allowLanHttp}
                  disabled={busy}
                  onChange={(event) => {
                    patchProvider({ allowLanHttp: event.target.checked });
                    resetChecks();
                  }}
                />
                {t('providers.allowLan')}
              </label>
              {formEndpoint?.warning === 'lan-http' ? (
                <p className="alert" role="alert">
                  {t('providers.lanWarning')}
                </p>
              ) : null}
            </div>

            <fieldset className="field fieldset-reset">
              <legend className="field-label">{t('providers.secretLabel')}</legend>
              <label className="row">
                <input
                  type="radio"
                  name="provider-secret-mode"
                  id="provider-secret-mode-session"
                  checked={secretMode === 'session'}
                  disabled={busy}
                  onChange={() => {
                    setSecretMode('session');
                  }}
                />
                {t('providers.secretSessionOnly')}
              </label>
              <label className="row">
                <input
                  type="radio"
                  name="provider-secret-mode"
                  id="provider-secret-mode-encrypted"
                  checked={secretMode === 'encrypted'}
                  disabled={busy}
                  onChange={() => {
                    setSecretMode('encrypted');
                  }}
                />
                {t('providers.secretSaveEncrypted')}
              </label>
              <input
                id="provider-secret"
                className="input"
                type="password"
                autoComplete="off"
                value={secret}
                disabled={busy}
                aria-describedby="provider-secret-help"
                onChange={(event) => {
                  setSecret(event.target.value);
                }}
              />
              <p id="provider-secret-help" className="small muted">
                {secretMode === 'session'
                  ? t('providers.secretSessionHint')
                  : t('providers.secretEncryptedHint')}
              </p>
              {secretConfigured ? (
                <div className="row">
                  <p className="small muted">{t('providers.secretStored')}</p>
                  <button
                    className="button button-small button-ghost"
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRemoveSecret()}
                  >
                    {t('providers.secretRemove')}
                  </button>
                </div>
              ) : null}
            </fieldset>

            <div className="row">
              <button className="button button-primary" type="submit" disabled={busy}>
                {t('common.save')}
              </button>
              {providerEditing === null ? null : confirmingProviderDelete ? (
                <span className="row" role="group" aria-label={t('providers.delete')}>
                  <span className="small muted">{t('providers.deleteConfirm')}</span>
                  <button
                    className="button button-danger button-small"
                    type="button"
                    disabled={busy}
                    onClick={() => void handleProviderDelete()}
                  >
                    {t('common.confirm')}
                  </button>
                  <button
                    className="button button-small"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setConfirmingProviderDelete(false);
                    }}
                  >
                    {t('common.cancel')}
                  </button>
                </span>
              ) : (
                <button
                  className="button button-danger button-small"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirmingProviderDelete(true);
                  }}
                >
                  {t('providers.delete')}
                </button>
              )}
            </div>
          </form>

          <hr className="divider" />

          <div className="row-between">
            <h4 id="provider-models-title" className="panel-title">
              {t('providers.modelsTitle')}
            </h4>
            <button
              className="button button-small"
              type="button"
              disabled={selectedProvider === null}
              onClick={() => {
                setSelectedModelId(null);
                setModelForm(EMPTY_MODEL_FORM);
                setConfirmingModelDelete(false);
              }}
            >
              {t('providers.modelCreate')}
            </button>
          </div>

          {selectedProvider === null ? (
            <p className="muted">{t('providers.selectProvider')}</p>
          ) : providerModels.length === 0 ? (
            <p className="muted">{t('providers.modelsEmpty')}</p>
          ) : (
            <ul className="list" aria-labelledby="provider-models-title">
              {providerModels.map((model) => {
                const active = model.id === selectedModelId;
                return (
                  <li key={model.id} className="list-item" data-active={active}>
                    <button
                      className="list-item-button"
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedModelId(model.id);
                        setModelForm(modelFormValues(model));
                        setConfirmingModelDelete(false);
                        resetChecks();
                      }}
                    >
                      <span className="list-item-title">{model.name ?? model.id}</span>
                      <span className="row small muted">
                        <span className="badge">{t(capabilitySourceKey(model.source))}</span>
                        {`${String(model.contextWindow)} / ${String(model.maxOutputTokens)}`}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <form className="stack" onSubmit={(event) => void handleModelSubmit(event)} noValidate>
            <h4 className="panel-title">
              {selectedModelId === null ? t('providers.modelCreate') : t('providers.modelEdit')}
            </h4>
            <div className="field">
              <label className="field-label" htmlFor="model-id">
                {t('providers.modelIdLabel')}
              </label>
              <input
                id="model-id"
                className="input"
                value={modelForm.id}
                disabled={busy || selectedModelId !== null}
                onChange={(event) => {
                  patchModel({ id: event.target.value });
                }}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="model-name">
                {t('providers.modelNameLabel')}
              </label>
              <input
                id="model-name"
                className="input"
                value={modelForm.name}
                disabled={busy}
                onChange={(event) => {
                  patchModel({ name: event.target.value });
                }}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="model-context">
                {t('providers.modelContextLabel')}
              </label>
              <input
                id="model-context"
                className="input"
                inputMode="numeric"
                value={modelForm.contextWindow}
                disabled={busy}
                aria-describedby="model-capability-hint"
                onChange={(event) => {
                  patchModel({ contextWindow: event.target.value });
                }}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="model-output">
                {t('providers.modelOutputLabel')}
              </label>
              <input
                id="model-output"
                className="input"
                inputMode="numeric"
                value={modelForm.maxOutputTokens}
                disabled={busy}
                aria-describedby="model-capability-hint"
                onChange={(event) => {
                  patchModel({ maxOutputTokens: event.target.value });
                }}
              />
            </div>
            <p id="model-capability-hint" className="small muted">
              {selectedModel === null
                ? t('providers.modelCapabilityUnknown')
                : t('providers.capabilityHint')}
            </p>
            <fieldset className="field fieldset-reset">
              <legend className="field-label">{t('providers.modelInputLabel')}</legend>
              <div className="row">
                {MODEL_INPUT_MODALITIES.map((modality) => (
                  <label key={modality} className="row" htmlFor={`model-input-${modality}`}>
                    <input
                      id={`model-input-${modality}`}
                      type="checkbox"
                      checked={modelForm.input.includes(modality)}
                      disabled={busy}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...modelForm.input, modality]
                          : modelForm.input.filter((candidate) => candidate !== modality);
                        patchModel({ input: next });
                      }}
                    />
                    {MODEL_INPUT_LABELS[modality]}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="row">
              <button
                className="button button-primary"
                type="submit"
                disabled={busy || selectedProvider === null}
              >
                {t('common.save')}
              </button>
              {selectedModel === null ? null : confirmingModelDelete ? (
                <span className="row" role="group" aria-label={t('providers.modelDelete')}>
                  <span className="small muted">{t('providers.modelDeleteConfirm')}</span>
                  <button
                    className="button button-danger button-small"
                    type="button"
                    disabled={busy}
                    onClick={() => void handleModelDelete()}
                  >
                    {t('common.confirm')}
                  </button>
                  <button
                    className="button button-small"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setConfirmingModelDelete(false);
                    }}
                  >
                    {t('common.cancel')}
                  </button>
                </span>
              ) : (
                <button
                  className="button button-danger button-small"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirmingModelDelete(true);
                  }}
                >
                  {t('providers.modelDelete')}
                </button>
              )}
            </div>
          </form>

          <hr className="divider" />

          <section className="stack" aria-labelledby="provider-check-title">
            <h4 id="provider-check-title" className="panel-title">
              {t('providers.test')} / {t('providers.probe')}
            </h4>
            <p className="small muted" id="provider-check-summary">
              {`${t('providers.resultOrigin')}: ${savedEndpoint?.origin ?? t('providers.endpointDenied')}`}
              {' · '}
              {`${t('providers.resultModel')}: ${selectedModel?.id ?? '-'}`}
            </p>
            <div className="row">
              <button
                className="button"
                type="button"
                disabled={busy || running !== null || selectedProvider === null}
                onClick={() => void runCheck('test')}
              >
                {running === 'test' ? t('providers.testing') : t('providers.test')}
              </button>
              <button
                className="button"
                type="button"
                disabled={busy || !probeAllowed}
                onClick={() => void runCheck('probe')}
              >
                {running === 'probe' ? t('providers.probing') : t('providers.probe')}
              </button>
              {running === null ? null : (
                <button
                  className="button button-danger"
                  type="button"
                  onClick={() => {
                    abortRef.current?.abort();
                  }}
                >
                  {t('providers.abort')}
                </button>
              )}
            </div>
            {!probeAllowed && running === null ? (
              <p className="small muted">{t('providers.probeRequiresTest')}</p>
            ) : null}
            {testDisplay === null ? null : (
              <p
                id="provider-test-result"
                className={testDisplay.ok ? 'status' : 'alert'}
                role="status"
                aria-live="polite"
              >
                {t(testDisplay.ok ? 'providers.testPassed' : 'providers.testFailed')}
                {' · '}
                {checkSummary(testDisplay)}
              </p>
            )}
            {probeDisplay === null ? null : (
              <p
                id="provider-probe-result"
                className={probeDisplay.ok ? 'status' : 'alert'}
                role="status"
                aria-live="polite"
              >
                {t(probeDisplay.ok ? 'providers.probePassed' : 'providers.probeFailed')}
                {' · '}
                {checkSummary(probeDisplay)}
              </p>
            )}
          </section>

          <hr className="divider" />

          <section className="stack" aria-labelledby="provider-export-title">
            <h4 id="provider-export-title" className="panel-title">
              {t('providers.exportTitle')}
            </h4>
            <p className="small muted">{t('providers.exportHint')}</p>
            <div className="row">
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => void handleExport()}
              >
                {t('providers.export')}
              </button>
              {exportedText === null ? null : (
                <a
                  className="button button-small"
                  download={CONFIG_EXPORT_FILENAME}
                  href={`data:application/json;charset=utf-8,${encodeURIComponent(exportedText)}`}
                >
                  {t('providers.exportDownload')}
                </a>
              )}
            </div>
            {exportErrorKey === null ? null : (
              <p className="alert" role="alert">
                {t(exportErrorKey)}
              </p>
            )}
            {exportedText === null ? null : (
              <pre
                id="provider-export"
                className="export-preview"
                aria-label={CONFIG_EXPORT_FILENAME}
              >
                {exportedText}
              </pre>
            )}
          </section>
        </section>
      </div>
    </div>
  );
}
