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
  PROVIDER_SETUP_OPTIONS,
  PROVIDER_SETUP_STEPS,
  buildProviderSetup,
  buildProviderSetupDisclosure,
  buildSetupModel,
  cleanupProviderSecretsAfterCommit,
  isCredentialFailureError,
  isProbeRequiresTest,
  listProviderModels,
  matchedSetupOption,
  mergeModelListCandidates,
  probeProvider,
  providerListErrorKey,
  providerCheckKey,
  providerEndpointHintKey,
  providerLocationKey,
  providerOptionKindKey,
  providerRouteMessageKey,
  providerSetupOption,
  sameProviderLocation,
  saveProviderWithCredential,
  t,
  testProvider,
  validateProviderSetupEndpoint,
  type ConfigCatalog,
  type MessageKey,
  type ProviderDocument,
  type ProviderModelListCandidate,
  type ProviderPreset,
  type ProviderProtocol,
  type ProviderSetupDisclosure,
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
  providerCredentialStatus,
  providerFormValues,
  providerHasSecret,
  providerSecretRefs,
  resolveProviderSelection,
  withModel,
  withProvider,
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

function ProviderDisclosurePanel({
  id,
  disclosure,
}: {
  readonly id: string;
  readonly disclosure: ProviderSetupDisclosure;
}) {
  return (
    <section id={id} className="stack" aria-labelledby={`${id}-title`}>
      <h4 id={`${id}-title`} className="panel-title">
        {t('providers.disclosureTitle')}
      </h4>
      <p className="small" data-disclosure="base-url">
        {t('providers.disclosureBaseUrl')}:{' '}
        {disclosure.baseUrl.length > 0 ? disclosure.baseUrl : '-'}
      </p>
      <p className="small" data-disclosure="destination">
        {t('providers.disclosureDestination')}: {disclosure.destination ?? '-'}
      </p>
      <p className="small" data-disclosure="masked-key">
        {t('providers.disclosureMaskedKey')}: {t(disclosure.maskedKeyKey)}
      </p>
      <p className="small" data-disclosure="key-lifetime">
        {t('providers.disclosureKeyLifetime')}: {t(disclosure.keyLifetimeKey)}
      </p>
      <p className="small" data-disclosure="test-cost">
        {t('providers.disclosureTestCost')}: {t(disclosure.testCostKey)}
      </p>
      <p className="small" data-disclosure="next-action">
        {t('providers.disclosureNextAction')}: {t(disclosure.nextActionKey)}
      </p>
      {disclosure.routeKey === null ? null : (
        <p className="notice" data-disclosure="route">
          {t(disclosure.routeKey)}
        </p>
      )}
      {disclosure.endpointChangedFromPreset ? (
        <p className="alert">{t('providers.paidEndpointHint')}</p>
      ) : null}
    </section>
  );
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

interface ModelListDisplay {
  readonly status: 'idle' | 'loading' | 'done' | 'error';
  readonly destinationKey: string | null;
  readonly models: readonly ProviderModelListCandidate[];
  readonly truncated: boolean;
  readonly errorKey: MessageKey | null;
  readonly reportedModels: number;
  readonly duplicatesRemoved: number;
  readonly invalidEntries: number;
  readonly origin: string | null;
  readonly latencyMs: number;
  readonly pages: number;
}

const EMPTY_MODEL_LIST: ModelListDisplay = Object.freeze({
  status: 'idle',
  destinationKey: null,
  models: [],
  truncated: false,
  errorKey: null,
  reportedModels: 0,
  duplicatesRemoved: 0,
  invalidEntries: 0,
  origin: null,
  latencyMs: 0,
  pages: 0,
});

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
  const [setupOptionId, setSetupOptionId] = useState<string | null>(null);
  const [setupModelId, setSetupModelId] = useState('');
  const [setupModelName, setSetupModelName] = useState('');

  const [running, setRunning] = useState<RunningCheck | null>(null);
  const [testDisplay, setTestDisplay] = useState<CheckDisplay | null>(null);
  const [probeDisplay, setProbeDisplay] = useState<CheckDisplay | null>(null);
  const [testPassedKey, setTestPassedKey] = useState<string | null>(null);
  const [modelList, setModelList] = useState<ModelListDisplay>(EMPTY_MODEL_LIST);
  const [exportedText, setExportedText] = useState<string | null>(null);
  const [exportErrorKey, setExportErrorKey] = useState<MessageKey | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const checkEpochRef = useRef(0);
  const currentCheckKeyRef = useRef<string | null>(null);
  const listAbortRef = useRef<AbortController | null>(null);
  const listEpochRef = useRef(0);
  const currentListingKeyRef = useRef<string | null>(null);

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
  const formLocationMatchesSaved =
    selectedProvider !== null &&
    providerForm.baseUrl.trim().length > 0 &&
    sameProviderLocation(selectedProvider, {
      ...selectedProvider,
      name: providerForm.name.trim().length > 0 ? providerForm.name.trim() : selectedProvider.name,
      baseUrl: providerForm.baseUrl.trim(),
      api: providerForm.api,
      allowLanHttp: providerForm.allowLanHttp,
    });
  const checkKeyResult =
    selectedProvider === null ? null : providerCheckKey(selectedProvider, selectedModel);
  const currentSelectionKey =
    checkKeyResult !== null && checkKeyResult.ok ? checkKeyResult.value : null;
  currentCheckKeyRef.current = currentSelectionKey;
  const setupPreviewResult =
    providerEditing !== null || setupOptionId === null
      ? null
      : buildProviderSetup({
          optionId: setupOptionId,
          ...(providerForm.name.trim().length === 0 ? {} : { name: providerForm.name }),
          baseUrl: providerForm.baseUrl,
          protocol: providerForm.api,
          allowLanHttp: providerForm.allowLanHttp,
          ...(providerForm.headers === undefined ? {} : { headers: providerForm.headers }),
          existingProviderIds: catalog.providers.map((provider) => provider.id),
        });
  const setupPreviewProvider =
    setupPreviewResult !== null && setupPreviewResult.ok ? setupPreviewResult.provider : null;
  const setupListingKeyResult =
    setupPreviewProvider === null ? null : providerCheckKey(setupPreviewProvider, null);
  const currentListingKey =
    setupListingKeyResult !== null && setupListingKeyResult.ok ? setupListingKeyResult.value : null;
  currentListingKeyRef.current = currentListingKey;
  const probeAllowed =
    formLocationMatchesSaved &&
    testPassedKey !== null &&
    currentSelectionKey !== null &&
    testPassedKey === currentSelectionKey &&
    running === null;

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

  async function saveCatalog(next: ConfigCatalog) {
    const stored = await storage.store.providerCatalog.put(next, revision);
    setCatalog(stored.catalog);
    setRevision(stored.revision);
    return stored;
  }

  function resetChecks(): void {
    checkEpochRef.current += 1;
    const controller = abortRef.current;
    abortRef.current = null;
    controller?.abort();
    setTestDisplay(null);
    setProbeDisplay(null);
    setTestPassedKey(null);
    setRunning(null);
  }

  function resetModelList(): void {
    listEpochRef.current += 1;
    const controller = listAbortRef.current;
    listAbortRef.current = null;
    controller?.abort();
    setModelList(EMPTY_MODEL_LIST);
  }

  function cancelModelListing(): void {
    listEpochRef.current += 1;
    const controller = listAbortRef.current;
    listAbortRef.current = null;
    controller?.abort();
    setModelList((previous) =>
      previous.status === 'loading'
        ? {
            ...previous,
            status: previous.models.length > 0 ? 'done' : 'idle',
            errorKey: 'providers.listCancelled',
            truncated: false,
          }
        : previous,
    );
  }

  async function handleListModels(): Promise<void> {
    if (setupOptionId === null) {
      setErrorKey('providers.chooseRequired');
      return;
    }
    const endpointCheck = validateProviderSetupEndpoint({
      optionId: setupOptionId,
      baseUrl: providerForm.baseUrl,
      allowLanHttp: providerForm.allowLanHttp,
    });
    if (!endpointCheck.ok) {
      setErrorKey(endpointCheck.errorKey);
      return;
    }
    if (secret.trim().length === 0) {
      setErrorKey('providers.secretRequired');
      return;
    }
    const built = setupPreviewProvider;
    if (built === null) {
      setErrorKey('providers.endpointInvalid');
      return;
    }
    const listingKey = providerCheckKey(built, null);
    if (!listingKey.ok) {
      setErrorKey('providers.endpointInvalid');
      return;
    }
    const capturedKey = listingKey.value;
    const destinationKey = providerLocationKey(built);
    const destination = destinationKey.ok ? destinationKey.value : null;
    const epoch = (listEpochRef.current += 1);
    const previousController = listAbortRef.current;
    previousController?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    setModelList((previous) => ({
      ...previous,
      status: 'loading',
      destinationKey: destination,
      errorKey: null,
      truncated: false,
      models: previous.destinationKey === destination ? previous.models : [],
    }));
    setErrorKey(null);
    setStatusKey(null);
    const isCurrent = (): boolean =>
      epoch === listEpochRef.current &&
      !controller.signal.aborted &&
      currentListingKeyRef.current === capturedKey;
    try {
      const bytes = new TextEncoder().encode(secret.trim());
      let result;
      try {
        result = await listProviderModels({
          provider: built,
          ephemeralSecret: bytes,
          listing: storage.transport.list,
          signal: controller.signal,
          now: () => Date.now(),
          expectedCheckKey: capturedKey,
          isCurrent,
          existingModels: modelsOf(catalog, built.id),
        });
      } finally {
        bytes.fill(0);
      }
      if (!isCurrent()) {
        return;
      }
      if (result.ok) {
        setModelList((previous) => {
          const prior = previous.destinationKey === destination ? previous.models : [];
          return {
            status: 'done',
            destinationKey: destination,
            models: [...mergeModelListCandidates(prior, result.models)],
            truncated: result.truncated,
            errorKey: null,
            reportedModels: result.reportedModels,
            duplicatesRemoved: result.duplicatesRemoved,
            invalidEntries: result.invalidEntries,
            origin: result.origin,
            latencyMs: result.latencyMs,
            pages: result.pages,
          };
        });
        setStatusKey('providers.listLoaded');
      } else {
        const cancelled = result.error.code === 'Aborted' || result.error.code === 'StaleResult';
        setModelList((previous) => ({
          ...previous,
          status: cancelled ? (previous.models.length > 0 ? 'done' : 'idle') : 'error',
          errorKey: providerListErrorKey(result.error),
          truncated: false,
          origin: result.origin,
          latencyMs: result.latencyMs,
          models: previous.destinationKey === destination ? previous.models : [],
        }));
      }
    } catch {
      if (isCurrent()) {
        setModelList((previous) => ({
          ...previous,
          status: 'error',
          errorKey: 'providers.listFailed',
        }));
      }
    } finally {
      if (epoch === listEpochRef.current) {
        if (listAbortRef.current === controller) {
          listAbortRef.current = null;
        }
        setModelList((previous) =>
          previous.status === 'loading'
            ? { ...previous, status: previous.models.length > 0 ? 'done' : 'idle' }
            : previous,
        );
      }
    }
  }

  function selectProvider(provider: ProviderDocument | null): void {
    resetChecks();
    resetModelList();
    setSelectedProviderId(provider?.id ?? null);
    setProviderEditing(provider);
    setProviderForm(provider === null ? EMPTY_PROVIDER_FORM : providerFormValues(provider));
    setSelectedModelId(null);
    setModelForm(EMPTY_MODEL_FORM);
    setConfirmingProviderDelete(false);
    setConfirmingModelDelete(false);
    setSecret('');
    setSetupOptionId(null);
    setSetupModelId('');
    setSetupModelName('');
  }

  function chooseSetupOption(option: ProviderPreset): void {
    setSetupOptionId(option.optionId);
    setSecret('');
    setSetupModelId('');
    setSetupModelName('');
    resetChecks();
    resetModelList();
    setProviderForm({
      id: '',
      name: option.safeName,
      baseUrl: option.baseUrl,
      api: option.protocol,
      allowLanHttp: false,
      ...(option.defaultHeaders === undefined ? {} : { headers: option.defaultHeaders }),
    });
  }

  function clearProviderStatus(provider: ProviderDocument): void {
    const location = providerLocationKey(provider);
    if (location.ok) {
      providerCredentialStatus.clear(location.value);
    }
  }

  function patchProvider(values: Partial<ProviderFormValues>): void {
    setProviderForm((current) => ({ ...current, ...values }));
  }

  function patchModel(values: Partial<ModelFormValues>): void {
    setModelForm((current) => ({ ...current, ...values }));
  }

  function handleEndpointChange(value: string): void {
    const reference =
      providerEditing ??
      ({
        id: providerForm.id.trim().length > 0 ? providerForm.id.trim() : 'preview',
        name: providerForm.name.trim().length > 0 ? providerForm.name.trim() : 'preview',
        baseUrl: providerForm.baseUrl.trim(),
        api: providerForm.api,
        allowLanHttp: providerForm.allowLanHttp,
      } satisfies ProviderDocument);
    const candidate: ProviderDocument = { ...reference, baseUrl: value.trim() };
    // Equivalent spellings of the same canonical destination may reuse
    // consent and check state; anything else is a new destination.
    if (sameProviderLocation(reference, candidate)) {
      patchProvider({ baseUrl: value });
      return;
    }
    patchProvider({ baseUrl: value, allowLanHttp: false });
    resetChecks();
    resetModelList();
  }

  function handleProtocolChange(nextApi: ProviderProtocol): void {
    if (nextApi === providerForm.api) {
      return;
    }
    patchProvider({ api: nextApi, allowLanHttp: false });
    resetChecks();
    resetModelList();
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
      const creating = providerEditing === null;
      const secretText = secret.trim();
      const bytes = secretText.length > 0 ? new TextEncoder().encode(secretText) : null;
      try {
        const result = await saveProviderWithCredential({
          catalog,
          expectedRevision: revision,
          currentProvider: providerEditing,
          nextProvider: provider,
          secret: bytes === null ? null : { bytes, mode: secretMode },
          store: storage.store.providerCatalog,
          secrets: storage.secretSources,
        });
        if (!result.ok) {
          setErrorKey(
            result.recovery.status === 'failed'
              ? result.recovery.messageKey
              : errorMessageKey(result.error),
          );
          return;
        }
        setCatalog(result.catalog);
        setRevision(result.revision);
        setProviderEditing(result.provider);
        setSelectedProviderId(result.provider.id);
        setProviderForm(providerFormValues(result.provider));
        setSecret('');
        clearProviderStatus(result.provider);
        resetChecks();
        setStatusKey('providers.saved');
        if (result.recovery.status === 'failed') {
          setErrorKey(result.recovery.messageKey);
        }
        if (creating) {
          setSelectedProviderId(result.provider.id);
        }
      } finally {
        bytes?.fill(0);
      }
    });
  }

  async function handleProviderDelete(): Promise<void> {
    if (providerEditing === null) {
      return;
    }
    const refs = providerSecretRefs(providerEditing);
    const providerId = providerEditing.id;
    const removed = providerEditing;
    await run(async () => {
      const stored = await saveCatalog(withoutProvider(catalog, providerId));
      const recovery =
        refs.length > 0
          ? await cleanupProviderSecretsAfterCommit(stored.catalog, refs, storage.secretSources)
          : ({ status: 'clean' } as const);
      clearProviderStatus(removed);
      selectProvider(null);
      setStatusKey('providers.deleted');
      if (recovery.status === 'failed') {
        setErrorKey(recovery.messageKey);
      }
    });
  }

  async function handleRemoveSecret(): Promise<void> {
    if (providerEditing === null) {
      return;
    }
    const refs = providerSecretRefs(providerEditing);
    const next = withoutProviderSecret(providerEditing);
    await run(async () => {
      const stored = await saveCatalog(withProvider(catalog, next));
      const recovery =
        refs.length > 0
          ? await cleanupProviderSecretsAfterCommit(stored.catalog, refs, storage.secretSources)
          : ({ status: 'clean' } as const);
      setProviderEditing(next);
      setProviderForm(providerFormValues(next));
      clearProviderStatus(next);
      setStatusKey('providers.saved');
      if (recovery.status === 'failed') {
        setErrorKey(recovery.messageKey);
      }
    });
  }

  async function handleSetupConnect(): Promise<void> {
    if (setupOptionId === null) {
      setErrorKey('providers.chooseRequired');
      return;
    }
    const endpointCheck = validateProviderSetupEndpoint({
      optionId: setupOptionId,
      baseUrl: providerForm.baseUrl,
      allowLanHttp: providerForm.allowLanHttp,
    });
    if (!endpointCheck.ok) {
      setErrorKey(endpointCheck.errorKey);
      return;
    }
    if (secret.trim().length === 0) {
      setErrorKey('providers.secretRequired');
      return;
    }
    const built = buildProviderSetup({
      optionId: setupOptionId,
      name: providerForm.name,
      baseUrl: providerForm.baseUrl,
      protocol: providerForm.api,
      allowLanHttp: providerForm.allowLanHttp,
      ...(providerForm.headers === undefined ? {} : { headers: providerForm.headers }),
      existingProviderIds: catalog.providers.map((provider) => provider.id),
    });
    if (!built.ok) {
      setErrorKey(built.errorKey);
      return;
    }
    const selectedWireId = setupModelId.trim();
    const listed = modelList.models.find((candidate) => candidate.wireId === selectedWireId);
    const builtModel =
      listed === undefined
        ? buildSetupModel(built.provider.id, {
            modelId: setupModelId,
            ...(setupModelName.trim().length === 0 ? {} : { name: setupModelName }),
            protocol: built.provider.api,
            endpoint: built.provider.baseUrl,
            existingIds: modelsOf(catalog, built.provider.id).map((model) => model.id),
          })
        : (() => {
            const rest = { ...listed.model };
            delete rest.name;
            const trimmedName = setupModelName.trim();
            return {
              ok: true as const,
              model: {
                ...rest,
                provider: built.provider.id,
                ...(trimmedName.length === 0 ? {} : { name: trimmedName }),
              },
            };
          })();
    if (!builtModel.ok) {
      setErrorKey(builtModel.errorKey);
      return;
    }
    await run(async () => {
      const bytes = new TextEncoder().encode(secret.trim());
      try {
        const result = await saveProviderWithCredential({
          catalog,
          expectedRevision: revision,
          currentProvider: null,
          nextProvider: built.provider,
          secret: { bytes, mode: secretMode },
          store: storage.store.providerCatalog,
          secrets: storage.secretSources,
        });
        if (!result.ok) {
          setErrorKey(
            result.recovery.status === 'failed'
              ? result.recovery.messageKey
              : errorMessageKey(result.error),
          );
          return;
        }
        try {
          const stored = await storage.store.providerCatalog.put(
            withModel(result.catalog, builtModel.model),
            result.revision,
          );
          setCatalog(stored.catalog);
          setRevision(stored.revision);
        } catch (error) {
          setCatalog(result.catalog);
          setRevision(result.revision);
          setErrorKey(errorMessageKey(error));
          return;
        }
        clearProviderStatus(result.provider);
        setProviderEditing(result.provider);
        setSelectedProviderId(result.provider.id);
        setProviderForm(providerFormValues(result.provider));
        setSelectedModelId(builtModel.model.id);
        setModelForm(modelFormValues(builtModel.model));
        setSetupModelId('');
        setSetupModelName('');
        setSecret('');
        setStatusKey('providers.saved');
        resetChecks();
        resetModelList();
        if (result.recovery.status === 'failed') {
          setErrorKey(result.recovery.messageKey);
        }
      } finally {
        bytes.fill(0);
      }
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
    const enteredModelId = modelForm.id.trim();
    if (
      selectedModelId === null &&
      modelsOf(catalog, selectedProvider.id).some(
        (model) => (model.wireId ?? model.id) === enteredModelId,
      )
    ) {
      setErrorKey('error.conflict');
      return;
    }
    const built = buildModel(selectedProvider.id, modelForm, {
      existingIds: modelsOf(catalog, selectedProvider.id).map((model) => model.id),
      protocol: selectedProvider.api,
      endpoint: selectedProvider.baseUrl,
    });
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
    if (selectedProvider === null || !formLocationMatchesSaved) {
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
    const checkKeyResult = providerCheckKey(selectedProvider, selectedModel);
    if (!checkKeyResult.ok) {
      setErrorKey('error.generic');
      return;
    }
    const checkKey = checkKeyResult.value;
    const locationResult = providerLocationKey(selectedProvider);
    const statusLocation = locationResult.ok ? locationResult.value : null;
    const epoch = (checkEpochRef.current += 1);
    const controller = new AbortController();
    abortRef.current = controller;
    if (kind === 'test' && statusLocation !== null) {
      providerCredentialStatus.set(statusLocation, 'pending');
    }
    setRunning(kind);
    setErrorKey(null);
    if (kind === 'test') {
      setTestDisplay(null);
      setProbeDisplay(null);
      setTestPassedKey(null);
    } else {
      setProbeDisplay(null);
    }
    const isCurrent = (): boolean =>
      epoch === checkEpochRef.current &&
      !controller.signal.aborted &&
      currentCheckKeyRef.current === checkKey;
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
        if (!isCurrent()) {
          return;
        }
        if (result.ok) {
          if (statusLocation !== null) {
            providerCredentialStatus.set(statusLocation, 'verified');
          }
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
          setTestPassedKey(checkKey);
        } else {
          if (statusLocation !== null) {
            providerCredentialStatus.set(
              statusLocation,
              isCredentialFailureError(result.error) ? 'failed' : 'unverified',
            );
          }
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
      const testedKey = testPassedKey;
      if (testedKey === null || testedKey !== checkKey) {
        if (isCurrent()) {
          setProbeDisplay({
            kind,
            ok: false,
            origin: null,
            latencyMs: 0,
            status: null,
            errorCode: 'ProbeRequiresTest',
            requiresTest: true,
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
        testPassed: true,
        testedCheckKey: testedKey,
      });
      if (!isCurrent()) {
        return;
      }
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
      if (
        kind === 'test' &&
        statusLocation !== null &&
        providerCredentialStatus.get(statusLocation) === 'pending'
      ) {
        providerCredentialStatus.set(statusLocation, 'unverified');
      }
      if (epoch === checkEpochRef.current) {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setRunning(null);
      }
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
  const setupOption = providerSetupOption(setupOptionId);
  const setupEndpointCheck = validateProviderSetupEndpoint({
    optionId: setupOptionId,
    baseUrl: providerForm.baseUrl,
    allowLanHttp: providerForm.allowLanHttp,
  });
  const setupDisclosure = buildProviderSetupDisclosure({
    optionId: setupOptionId,
    baseUrl: providerForm.baseUrl,
    allowLanHttp: providerForm.allowLanHttp,
    secretMode,
    hasEndpoint: setupEndpointCheck.ok,
    hasKey: secret.trim().length > 0,
    hasModel: setupModelId.trim().length > 0,
    platform: 'web',
  });
  const editSetupOption =
    selectedProvider === null
      ? null
      : (matchedSetupOption(selectedProvider) ??
        providerSetupOption(
          selectedProvider.api === 'anthropic-messages'
            ? 'advanced-anthropic-compatible'
            : 'custom-openai-compatible',
        ));
  const editDisclosure = buildProviderSetupDisclosure({
    optionId: editSetupOption?.optionId ?? null,
    baseUrl: providerForm.baseUrl,
    allowLanHttp: providerForm.allowLanHttp,
    secretMode,
    hasEndpoint: formEndpoint?.decision === 'allow',
    hasKey: secretConfigured || secret.trim().length > 0,
    hasModel: selectedModel !== null,
    platform: 'web',
    existingProvider: true,
  });
  const manualDisclosure = buildProviderSetupDisclosure({
    optionId: setupOptionId,
    baseUrl: providerForm.baseUrl,
    allowLanHttp: providerForm.allowLanHttp,
    secretMode,
    hasEndpoint: formEndpoint?.decision === 'allow',
    hasKey: secretConfigured || secret.trim().length > 0,
    hasModel: selectedModel !== null,
    platform: 'web',
    existingProvider: true,
  });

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

          {providerEditing === null ? (
            <section id="provider-setup" className="stack" aria-labelledby="provider-setup-title">
              <h4 id="provider-setup-title" className="panel-title">
                {t('providers.chooseProvider')}
              </h4>
              <ol className="small muted">
                {PROVIDER_SETUP_STEPS.map((step) => (
                  <li key={step.id}>{t(step.labelKey)}</li>
                ))}
              </ol>
              <div
                id="provider-setup-options"
                className="row"
                role="radiogroup"
                aria-label={t('providers.chooseProvider')}
              >
                {PROVIDER_SETUP_OPTIONS.map((option) => {
                  const selected = setupOptionId === option.optionId;
                  return (
                    <button
                      key={option.optionId}
                      id={`provider-setup-option-${option.optionId}`}
                      className={
                        selected ? 'button button-primary button-small' : 'button button-small'
                      }
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={busy}
                      onClick={() => {
                        chooseSetupOption(option);
                      }}
                    >
                      {option.displayName} · {t(providerOptionKindKey(option))}
                    </button>
                  );
                })}
              </div>
              {setupOption === null ? null : (
                <div id="provider-setup-details" className="stack">
                  <p className="small muted">
                    {t('providers.presetVersion')}: {String(setupOption.version)} ·{' '}
                    {t('providers.presetBasePath')}:{' '}
                    {setupOption.basePath.length > 0 ? setupOption.basePath : '-'}
                  </p>
                  <p className="small muted">
                    {t('providers.presetRequiredHeaders')}: {setupOption.requiredHeaders.join(', ')}
                  </p>
                  <p className="small muted">
                    {t('providers.presetSupportedClients')}: {t('providers.clientsWeb')} —{' '}
                    {t(providerRouteMessageKey(setupOption, 'web'))}; {t('providers.clientsNative')}{' '}
                    — {t(providerRouteMessageKey(setupOption, 'native'))}
                  </p>
                  <p className="small muted">
                    {t('providers.presetLimits')}:{' '}
                    {setupOption.documentedLimits.contextWindow === null &&
                    setupOption.documentedLimits.maxOutputTokens === null
                      ? t('providers.presetLimitsUnknown')
                      : `${String(setupOption.documentedLimits.contextWindow ?? '-')} / ${String(setupOption.documentedLimits.maxOutputTokens ?? '-')}`}
                  </p>
                  <p id="provider-setup-route" className="notice">
                    {t(providerRouteMessageKey(setupOption, 'web'))}
                  </p>
                </div>
              )}
              <div className="field">
                <label className="field-label" htmlFor="provider-setup-endpoint">
                  {t('providers.stepEndpoint')}
                </label>
                <input
                  id="provider-setup-endpoint"
                  className="input"
                  inputMode="url"
                  value={providerForm.baseUrl}
                  disabled={busy || setupOptionId === null}
                  aria-invalid={setupEndpointCheck.ok ? false : true}
                  onChange={(event) => {
                    handleEndpointChange(event.target.value);
                  }}
                />
                {setupOption === null ? null : (
                  <p className="small muted">{t(providerEndpointHintKey(setupOption))}</p>
                )}
                <p className="small muted">
                  {t('providers.endpointOrigin')}:{' '}
                  {formEndpoint?.origin ?? t('providers.endpointDenied')}
                </p>
              </div>
              {setupOptionId === null ? null : (
                <ProviderDisclosurePanel
                  id="provider-setup-disclosure"
                  disclosure={setupDisclosure}
                />
              )}
              <div className="field">
                <label className="field-label" htmlFor="provider-setup-secret">
                  {t('providers.stepKey')}
                </label>
                <div className="row">
                  <label className="row" htmlFor="provider-setup-secret-mode-session">
                    <input
                      type="radio"
                      name="provider-setup-secret-mode"
                      id="provider-setup-secret-mode-session"
                      checked={secretMode === 'session'}
                      disabled={busy || setupOptionId === null}
                      onChange={() => {
                        setSecretMode('session');
                      }}
                    />
                    {t('providers.secretSessionOnly')}
                  </label>
                  <label className="row" htmlFor="provider-setup-secret-mode-encrypted">
                    <input
                      type="radio"
                      name="provider-setup-secret-mode"
                      id="provider-setup-secret-mode-encrypted"
                      checked={secretMode === 'encrypted'}
                      disabled={busy || setupOptionId === null}
                      onChange={() => {
                        setSecretMode('encrypted');
                      }}
                    />
                    {t('providers.secretSaveEncrypted')}
                  </label>
                </div>
                <input
                  id="provider-setup-secret"
                  className="input"
                  type="password"
                  autoComplete="off"
                  placeholder={t('providers.secretPlaceholder')}
                  value={secret}
                  disabled={busy || setupOptionId === null}
                  onChange={(event) => {
                    setSecret(event.target.value);
                  }}
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="provider-setup-model-id">
                  {t('providers.stepModel')}
                </label>
                <div className="row">
                  <button
                    id="provider-setup-list-models"
                    className="button button-small"
                    type="button"
                    disabled={
                      busy ||
                      setupOptionId === null ||
                      !setupEndpointCheck.ok ||
                      secret.trim().length === 0 ||
                      modelList.status === 'loading'
                    }
                    onClick={() => void handleListModels()}
                  >
                    {modelList.status === 'loading'
                      ? t('providers.listing')
                      : t('providers.listModels')}
                  </button>
                  {modelList.status === 'loading' ? (
                    <button
                      id="provider-setup-list-cancel"
                      className="button button-small button-danger"
                      type="button"
                      onClick={cancelModelListing}
                    >
                      {t('providers.listCancel')}
                    </button>
                  ) : null}
                </div>
                <p id="provider-setup-list-hint" className="small muted">
                  {t('providers.listManualHint')}
                </p>
                {modelList.status === 'loading' ? (
                  <p id="provider-setup-list-loading" className="status" role="status">
                    {t('providers.listing')}
                  </p>
                ) : null}
                {modelList.errorKey === null ? null : (
                  <p
                    id="provider-setup-list-state"
                    className={modelList.status === 'error' ? 'alert' : 'notice'}
                    role={modelList.status === 'error' ? 'alert' : 'status'}
                  >
                    {t(modelList.errorKey)}
                  </p>
                )}
                {modelList.status === 'done' &&
                modelList.models.length === 0 &&
                !modelList.truncated ? (
                  <p id="provider-setup-list-empty" className="muted">
                    {t('providers.listEmpty')}
                  </p>
                ) : null}
                {modelList.truncated ? (
                  <p id="provider-setup-list-truncated" className="notice">
                    {t('providers.listTruncated')}
                  </p>
                ) : null}
                {modelList.models.length === 0 ? null : (
                  <div id="provider-setup-list-results" className="stack">
                    <p className="small muted">{t('providers.listTitle')}</p>
                    <ul className="list" aria-label={t('providers.listTitle')}>
                      {modelList.models.map((candidate) => {
                        const selected = setupModelId.trim() === candidate.wireId;
                        const unknownLimits =
                          candidate.reported.contextWindow === null ||
                          candidate.reported.maxOutputTokens === null;
                        return (
                          <li
                            key={candidate.wireId}
                            className="list-item"
                            data-active={selected}
                            data-wire-id={candidate.wireId}
                          >
                            <button
                              className="list-item-button"
                              type="button"
                              aria-pressed={selected}
                              onClick={() => {
                                setSetupModelId(candidate.wireId);
                                setSetupModelName(candidate.displayName ?? '');
                              }}
                            >
                              <span className="list-item-title">
                                {candidate.displayName ?? candidate.wireId}
                              </span>
                              <span className="row small muted">
                                {t('providers.listWireId')}: {candidate.wireId} ·{' '}
                                {t('providers.listInternalId')}: {candidate.internalId}
                              </span>
                              <span className="row small muted">
                                {unknownLimits
                                  ? t('providers.listUnknownLimits')
                                  : `${String(candidate.reported.contextWindow ?? '-')} / ${String(candidate.reported.maxOutputTokens ?? '-')}`}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    {modelList.duplicatesRemoved > 0 ? (
                      <p id="provider-setup-list-duplicates" className="small muted">
                        {t('providers.listDuplicates')}: {String(modelList.duplicatesRemoved)}
                      </p>
                    ) : null}
                    {modelList.invalidEntries > 0 ? (
                      <p id="provider-setup-list-invalid" className="small muted">
                        {t('providers.listInvalid')}: {String(modelList.invalidEntries)}
                      </p>
                    ) : null}
                  </div>
                )}
                <input
                  id="provider-setup-model-id"
                  className="input"
                  autoComplete="off"
                  placeholder={t('providers.modelIdLabel')}
                  value={setupModelId}
                  disabled={busy || setupOptionId === null}
                  onChange={(event) => {
                    setSetupModelId(event.target.value);
                  }}
                />
                <label className="field-label" htmlFor="provider-setup-model-name">
                  {t('providers.modelNameLabel')}
                </label>
                <input
                  id="provider-setup-model-name"
                  className="input"
                  autoComplete="off"
                  value={setupModelName}
                  disabled={busy || setupOptionId === null}
                  onChange={(event) => {
                    setSetupModelName(event.target.value);
                  }}
                />
              </div>
              <div className="row">
                <button
                  id="provider-setup-connect"
                  className="button button-primary"
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSetupConnect()}
                >
                  {busy ? t('providers.connecting') : t('providers.connect')}
                </button>
              </div>
            </section>
          ) : (
            <ProviderDisclosurePanel id="provider-disclosure" disclosure={editDisclosure} />
          )}

          <h4 className="panel-title">{t('providers.manualSetup')}</h4>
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
                  handleProtocolChange(event.target.value as ProviderProtocol);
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
                    resetModelList();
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

            {providerEditing === null ? (
              <ProviderDisclosurePanel
                id="provider-manual-disclosure"
                disclosure={manualDisclosure}
              />
            ) : null}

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
            <div className="field">
              <label className="field-label" htmlFor="model-thinking">
                {t('providers.modelThinkingLabel')}
              </label>
              <input
                id="model-thinking"
                className="input"
                value={modelForm.thinking}
                disabled={busy}
                placeholder="low=1024, high=4096"
                onChange={(event) => {
                  patchModel({ thinking: event.target.value });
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
                disabled={
                  busy || running !== null || selectedProvider === null || !formLocationMatchesSaved
                }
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
