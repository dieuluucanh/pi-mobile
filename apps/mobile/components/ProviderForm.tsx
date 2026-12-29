/**
 * Provider settings form: edit one provider, its key and its models, and run
 * the explicit Test/Probe checks.
 *
 * Every mutation goes through `ProviderCatalogRepository` and the secret
 * sources; the form never touches SecureStore, the vault envelope or a network
 * global. Test/Probe call the core use cases with the composed mobile
 * transport, so endpoint preflight, credential resolution, caps and the
 * success rule are the product's, not this component's.
 *
 * A secret is write-only: the input is cleared after saving and the form only
 * ever reports that a key is configured. No plaintext key is rendered back.
 * Saved keys are encrypted rows in the step-13 `provider_secrets` repository;
 * session-only keys stay in the in-memory vault. SecureStore keeps only the
 * durable vault data key.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import {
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
import type { StoredProviderCatalog } from '@pi-mobile/storage';

import { mobileErrorMessageKey } from './Errors';
import { useStorageContext } from './StorageProvider';
import {
  AlertText,
  AppTextInput,
  BodyText,
  Field,
  Heading,
  Loading,
  Panel,
  PrimaryButton,
  Screen,
  SecondaryButton,
  StatusText,
  useAccessibilityFocus,
  usePaletteStyles,
} from './Ui';
import type { MobileStorage } from '../lib/storage';
import {
  EMPTY_CATALOG,
  EMPTY_MODEL_FORM,
  EMPTY_PROVIDER_FORM,
  MODEL_INPUT_LABELS,
  MODEL_INPUT_MODALITIES,
  PROVIDER_PROTOCOL_LABELS,
  buildModel,
  buildProvider,
  capabilitySourceKey,
  encodeSecretText,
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
} from '../lib/providers';
import { tokens, type Palette } from '../tokens';

export interface ProviderFormProps {
  /** The composed mobile ports. */
  readonly storage: MobileStorage;
  /** Stored provider id, or `null` to create one. */
  readonly providerId: string | null;
  readonly onBack: () => void;
  readonly onSaved: (providerId: string) => void;
  readonly onDeleted: () => void;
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

function DisclosureSummary({
  id,
  disclosure,
}: {
  readonly id: string;
  readonly disclosure: ProviderSetupDisclosure;
}) {
  return (
    <View style={{ gap: 4 }} accessibilityLabel={t('providers.disclosureTitle')} nativeID={id}>
      <BodyText>{t('providers.disclosureTitle')}</BodyText>
      <BodyText muted>
        {t('providers.disclosureBaseUrl')}:{' '}
        {disclosure.baseUrl.length > 0 ? disclosure.baseUrl : '-'}
      </BodyText>
      <BodyText muted>
        {t('providers.disclosureDestination')}: {disclosure.destination ?? '-'}
      </BodyText>
      <BodyText muted>
        {t('providers.disclosureMaskedKey')}: {t(disclosure.maskedKeyKey)}
      </BodyText>
      <BodyText muted>
        {t('providers.disclosureKeyLifetime')}: {t(disclosure.keyLifetimeKey)}
      </BodyText>
      <BodyText muted>
        {t('providers.disclosureTestCost')}: {t(disclosure.testCostKey)}
      </BodyText>
      <BodyText muted>
        {t('providers.disclosureNextAction')}: {t(disclosure.nextActionKey)}
      </BodyText>
      {disclosure.routeKey === null ? null : <BodyText muted>{t(disclosure.routeKey)}</BodyText>}
      {disclosure.endpointChangedFromPreset ? (
        <AlertText>{t('providers.paidEndpointHint')}</AlertText>
      ) : null}
    </View>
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

interface ChoiceProps {
  readonly label: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly role: 'radio' | 'checkbox';
  readonly onPress: () => void;
}

/** One selectable option in a native radio/checkbox group. */
function Choice({ label, selected, disabled, role, onPress }: ChoiceProps) {
  const styles = usePaletteStyles(buildStyles);
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={
        role === 'radio' ? { selected, disabled } : { checked: selected, disabled }
      }
      disabled={disabled}
      onPress={onPress}
      style={[styles.choice, selected ? styles.choiceSelected : null]}
    >
      <Text style={styles.choiceText}>{label}</Text>
    </Pressable>
  );
}

export function ProviderForm({
  storage,
  providerId,
  onBack,
  onSaved,
  onDeleted,
}: ProviderFormProps) {
  const styles = usePaletteStyles(buildStyles);
  const { vaultState } = useStorageContext();
  const [catalog, setCatalog] = useState<ConfigCatalog>(EMPTY_CATALOG);
  const [revision, setRevision] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [statusKey, setStatusKey] = useState<MessageKey | null>(null);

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
  const abortRef = useRef<AbortController | null>(null);
  const checkEpochRef = useRef(0);
  const currentCheckKeyRef = useRef<string | null>(null);
  const listAbortRef = useRef<AbortController | null>(null);
  const listEpochRef = useRef(0);
  const currentListingKeyRef = useRef<string | null>(null);
  const headingRef = useAccessibilityFocus<View>(
    `providers:${providerId ?? 'new'}:${errorKey ?? 'ok'}`,
  );

  const applyCatalog = useCallback((stored: StoredProviderCatalog | null): void => {
    setCatalog(stored?.catalog ?? EMPTY_CATALOG);
    setRevision(stored?.revision ?? null);
  }, []);

  const reload = useCallback(async (): Promise<void> => {
    applyCatalog(await storage.store.providerCatalog.get());
  }, [storage, applyCatalog]);

  useEffect(() => {
    let disposed = false;
    void (async () => {
      try {
        const stored = await storage.store.providerCatalog.get();
        if (disposed) {
          return;
        }
        applyCatalog(stored);
        if (providerId !== null) {
          const provider = providerById(stored?.catalog ?? EMPTY_CATALOG, providerId);
          if (provider === undefined) {
            setErrorKey('error.notFound');
          } else {
            setProviderEditing(provider);
            setProviderForm(providerFormValues(provider));
          }
        }
      } catch {
        if (!disposed) {
          setErrorKey('error.generic');
        }
      } finally {
        if (!disposed) {
          setLoading(false);
        }
      }
    })();
    return () => {
      disposed = true;
    };
  }, [storage, providerId, applyCatalog]);

  const selectedModel =
    providerEditing === null || selectedModelId === null
      ? null
      : (modelById(catalog, providerEditing.id, selectedModelId) ?? null);
  const providerModels = providerEditing === null ? [] : modelsOf(catalog, providerEditing.id);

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
  const savedEndpoint = providerEditing === null ? null : endpointFor(providerEditing);
  const formLocationMatchesSaved =
    providerEditing !== null &&
    providerForm.baseUrl.trim().length > 0 &&
    sameProviderLocation(providerEditing, {
      ...providerEditing,
      name: providerForm.name.trim().length > 0 ? providerForm.name.trim() : providerEditing.name,
      baseUrl: providerForm.baseUrl.trim(),
      api: providerForm.api,
      allowLanHttp: providerForm.allowLanHttp,
    });
  const checkKeyResult =
    providerEditing === null ? null : providerCheckKey(providerEditing, selectedModel);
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
      setErrorKey(mobileErrorMessageKey(error));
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
    listAbortRef.current?.abort();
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
      const bytes = encodeSecretText(secret.trim());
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

  function patchProvider(values: Partial<ProviderFormValues>): void {
    setProviderForm((current) => ({ ...current, ...values }));
  }

  function clearProviderStatus(provider: ProviderDocument): void {
    const location = providerLocationKey(provider);
    if (location.ok) {
      providerCredentialStatus.clear(location.value);
    }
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

  function patchModel(values: Partial<ModelFormValues>): void {
    setModelForm((current) => ({ ...current, ...values }));
  }

  function handleEndpointChange(value: string): void {
    const reference: ProviderDocument =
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

  async function handleProviderSubmit(): Promise<void> {
    if (!validateProviderForm()) {
      return;
    }
    const built = buildProvider(providerForm, providerEditing ?? undefined);
    if (!built.ok) {
      setErrorKey('providers.endpointInvalid');
      return;
    }
    const provider = built.value;
    const creating = providerEditing === null;
    await run(async () => {
      const secretText = secret.trim();
      const bytes = secretText.length > 0 ? encodeSecretText(secretText) : null;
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
              : mobileErrorMessageKey(result.error),
          );
          return;
        }
        setCatalog(result.catalog);
        setRevision(result.revision);
        setProviderEditing(result.provider);
        setProviderForm(providerFormValues(result.provider));
        setSecret('');
        clearProviderStatus(result.provider);
        resetChecks();
        setStatusKey('providers.saved');
        if (result.recovery.status === 'failed') {
          setErrorKey(result.recovery.messageKey);
        }
        if (creating) {
          onSaved(result.provider.id);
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
    const providerKey = providerEditing.id;
    const removed = providerEditing;
    await run(async () => {
      const stored = await saveCatalog(withoutProvider(catalog, providerKey));
      const recovery =
        refs.length > 0
          ? await cleanupProviderSecretsAfterCommit(stored.catalog, refs, storage.secretSources)
          : ({ status: 'clean' } as const);
      clearProviderStatus(removed);
      setStatusKey('providers.deleted');
      if (recovery.status === 'failed') {
        setErrorKey(recovery.messageKey);
      }
      onDeleted();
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
      const bytes = encodeSecretText(secret.trim());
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
              : mobileErrorMessageKey(result.error),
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
          setErrorKey(mobileErrorMessageKey(error));
          return;
        }
        clearProviderStatus(result.provider);
        setProviderEditing(result.provider);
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
        onSaved(result.provider.id);
      } finally {
        bytes.fill(0);
      }
    });
  }

  async function handleModelSubmit(): Promise<void> {
    if (providerEditing === null) {
      return;
    }
    if (modelForm.id.trim().length === 0) {
      setErrorKey('providers.idRequired');
      return;
    }
    const enteredModelId = modelForm.id.trim();
    if (
      selectedModelId === null &&
      modelsOf(catalog, providerEditing.id).some(
        (model) => (model.wireId ?? model.id) === enteredModelId,
      )
    ) {
      setErrorKey('error.conflict');
      return;
    }
    const built = buildModel(providerEditing.id, modelForm, {
      existingIds: modelsOf(catalog, providerEditing.id).map((model) => model.id),
      protocol: providerEditing.api,
      endpoint: providerEditing.baseUrl,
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
    if (providerEditing === null || selectedModel === null) {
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
    if (providerEditing === null || !formLocationMatchesSaved) {
      return;
    }
    if (selectedModel === null) {
      setErrorKey('providers.modelRequired');
      return;
    }
    if (!providerHasSecret(providerEditing)) {
      setErrorKey('providers.secretRequired');
      return;
    }
    const resolved = resolveProviderSelection(catalog, providerEditing.id, selectedModel.id);
    if (!resolved.ok || resolved.value.provider === null || resolved.value.model === null) {
      setErrorKey('error.generic');
      return;
    }
    const checkKeyResult = providerCheckKey(providerEditing, selectedModel);
    if (!checkKeyResult.ok) {
      setErrorKey('error.generic');
      return;
    }
    const checkKey = checkKeyResult.value;
    const locationResult = providerLocationKey(providerEditing);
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
    platform: 'native',
  });
  const editSetupOption =
    providerEditing === null
      ? null
      : (matchedSetupOption(providerEditing) ??
        providerSetupOption(
          providerEditing.api === 'anthropic-messages'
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
    platform: 'native',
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
    platform: 'native',
    existingProvider: true,
  });

  if (vaultState !== 'unlocked') {
    return (
      <Screen>
        <Loading label={t('vault.unlockTitle')} />
      </Screen>
    );
  }

  return (
    <Screen scroll>
      <View style={styles.header}>
        <View ref={headingRef} accessible accessibilityRole="header">
          <Heading level={1}>
            {providerEditing === null ? t('providers.create') : t('providers.edit')}
          </Heading>
        </View>
        <SecondaryButton label={t('providers.back')} onPress={onBack} />
      </View>

      {errorKey === null ? null : <AlertText>{t(errorKey)}</AlertText>}
      {statusKey === null ? null : <StatusText>{t(statusKey)}</StatusText>}

      {loading ? (
        <Loading label={t('providers.title')} />
      ) : (
        <>
          {providerEditing === null ? (
            <Panel>
              <Heading level={2}>{t('providers.chooseProvider')}</Heading>
              <View style={styles.fieldGroup}>
                {PROVIDER_SETUP_STEPS.map((step) => (
                  <BodyText key={step.id} muted>
                    {t(step.labelKey)}
                  </BodyText>
                ))}
              </View>
              <View style={styles.row} accessibilityRole="radiogroup">
                {PROVIDER_SETUP_OPTIONS.map((option) => (
                  <Choice
                    key={option.optionId}
                    role="radio"
                    label={`${option.displayName} · ${t(providerOptionKindKey(option))}`}
                    selected={setupOptionId === option.optionId}
                    disabled={busy}
                    onPress={() => {
                      chooseSetupOption(option);
                    }}
                  />
                ))}
              </View>
              {setupOption === null ? null : (
                <View style={styles.fieldGroup} nativeID="provider-setup-details">
                  <BodyText muted>
                    {t('providers.presetVersion')}: {String(setupOption.version)} ·{' '}
                    {t('providers.presetBasePath')}:{' '}
                    {setupOption.basePath.length > 0 ? setupOption.basePath : '-'}
                  </BodyText>
                  <BodyText muted>
                    {t('providers.presetRequiredHeaders')}: {setupOption.requiredHeaders.join(', ')}
                  </BodyText>
                  <BodyText muted>
                    {t('providers.presetSupportedClients')}: {t('providers.clientsWeb')} —{' '}
                    {t(providerRouteMessageKey(setupOption, 'web'))}; {t('providers.clientsNative')}{' '}
                    — {t(providerRouteMessageKey(setupOption, 'native'))}
                  </BodyText>
                  <BodyText muted>
                    {t('providers.presetLimits')}:{' '}
                    {setupOption.documentedLimits.contextWindow === null &&
                    setupOption.documentedLimits.maxOutputTokens === null
                      ? t('providers.presetLimitsUnknown')
                      : `${String(setupOption.documentedLimits.contextWindow ?? '-')} / ${String(setupOption.documentedLimits.maxOutputTokens ?? '-')}`}
                  </BodyText>
                  <BodyText muted>{t(providerRouteMessageKey(setupOption, 'native'))}</BodyText>
                </View>
              )}
              <Field label={t('providers.stepEndpoint')}>
                <AppTextInput
                  label={t('providers.stepEndpoint')}
                  value={providerForm.baseUrl}
                  editable={!busy && setupOptionId !== null}
                  autoCapitalize="none"
                  keyboardType="url"
                  onChangeText={handleEndpointChange}
                />
                {setupOption === null ? null : (
                  <BodyText muted>{t(providerEndpointHintKey(setupOption))}</BodyText>
                )}
                <BodyText muted>
                  {t('providers.endpointOrigin')}:{' '}
                  {formEndpoint?.origin ?? t('providers.endpointDenied')}
                </BodyText>
              </Field>
              {setupOptionId === null ? null : (
                <DisclosureSummary id="provider-setup-disclosure" disclosure={setupDisclosure} />
              )}
              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>{t('providers.stepKey')}</Text>
                <View style={styles.row} accessibilityRole="radiogroup">
                  <Choice
                    role="radio"
                    label={t('providers.secretSessionOnly')}
                    selected={secretMode === 'session'}
                    disabled={busy || setupOptionId === null}
                    onPress={() => {
                      setSecretMode('session');
                    }}
                  />
                  <Choice
                    role="radio"
                    label={t('providers.secretSaveEncrypted')}
                    selected={secretMode === 'encrypted'}
                    disabled={busy || setupOptionId === null}
                    onPress={() => {
                      setSecretMode('encrypted');
                    }}
                  />
                </View>
                <AppTextInput
                  label={t('providers.stepKey')}
                  value={secret}
                  editable={!busy && setupOptionId !== null}
                  secureTextEntry
                  autoCapitalize="none"
                  autoComplete="off"
                  onChangeText={setSecret}
                />
              </View>
              <Field label={t('providers.stepModel')}>
                <View style={styles.row}>
                  <SecondaryButton
                    label={
                      modelList.status === 'loading'
                        ? t('providers.listing')
                        : t('providers.listModels')
                    }
                    disabled={
                      busy ||
                      setupOptionId === null ||
                      !setupEndpointCheck.ok ||
                      secret.trim().length === 0 ||
                      modelList.status === 'loading'
                    }
                    onPress={() => {
                      void handleListModels();
                    }}
                  />
                  {modelList.status === 'loading' ? (
                    <SecondaryButton
                      label={t('providers.listCancel')}
                      onPress={cancelModelListing}
                    />
                  ) : null}
                </View>
                <BodyText muted>{t('providers.listManualHint')}</BodyText>
                {modelList.status === 'loading' ? (
                  <BodyText>{t('providers.listing')}</BodyText>
                ) : null}
                {modelList.errorKey === null ? null : (
                  <View nativeID="provider-setup-list-state">
                    {modelList.status === 'error' ? (
                      <AlertText>{t(modelList.errorKey)}</AlertText>
                    ) : (
                      <StatusText>{t(modelList.errorKey)}</StatusText>
                    )}
                  </View>
                )}
                {modelList.status === 'done' &&
                modelList.models.length === 0 &&
                !modelList.truncated ? (
                  <BodyText muted>{t('providers.listEmpty')}</BodyText>
                ) : null}
                {modelList.truncated ? <AlertText>{t('providers.listTruncated')}</AlertText> : null}
                {modelList.models.length === 0 ? null : (
                  <View nativeID="provider-setup-list-results" style={styles.fieldGroup}>
                    <BodyText muted>{t('providers.listTitle')}</BodyText>
                    <View accessibilityRole="radiogroup">
                      {modelList.models.map((candidate) => {
                        const unknownLimits =
                          candidate.reported.contextWindow === null ||
                          candidate.reported.maxOutputTokens === null;
                        const detail = unknownLimits
                          ? t('providers.listUnknownLimits')
                          : `${String(candidate.reported.contextWindow ?? '-')} / ${String(candidate.reported.maxOutputTokens ?? '-')}`;
                        return (
                          <Choice
                            key={candidate.wireId}
                            role="radio"
                            label={`${candidate.displayName ?? candidate.wireId} · ${t('providers.listWireId')}: ${candidate.wireId} · ${t('providers.listInternalId')}: ${candidate.internalId} · ${detail}`}
                            selected={setupModelId.trim() === candidate.wireId}
                            disabled={busy}
                            onPress={() => {
                              setSetupModelId(candidate.wireId);
                              setSetupModelName(candidate.displayName ?? '');
                            }}
                          />
                        );
                      })}
                    </View>
                    {modelList.duplicatesRemoved > 0 ? (
                      <BodyText muted>
                        {t('providers.listDuplicates')}: {String(modelList.duplicatesRemoved)}
                      </BodyText>
                    ) : null}
                    {modelList.invalidEntries > 0 ? (
                      <BodyText muted>
                        {t('providers.listInvalid')}: {String(modelList.invalidEntries)}
                      </BodyText>
                    ) : null}
                  </View>
                )}
                <AppTextInput
                  label={t('providers.modelIdLabel')}
                  value={setupModelId}
                  editable={!busy && setupOptionId !== null}
                  autoCapitalize="none"
                  onChangeText={setSetupModelId}
                />
                <AppTextInput
                  label={t('providers.modelNameLabel')}
                  value={setupModelName}
                  editable={!busy && setupOptionId !== null}
                  onChangeText={setSetupModelName}
                />
              </Field>
              <PrimaryButton
                label={busy ? t('providers.connecting') : t('providers.connect')}
                busy={busy}
                onPress={() => {
                  void handleSetupConnect();
                }}
              />
            </Panel>
          ) : (
            <Panel>
              <DisclosureSummary id="provider-disclosure" disclosure={editDisclosure} />
            </Panel>
          )}
          <Panel>
            <Heading level={2}>{t('providers.manualSetup')}</Heading>
            <Field label={t('providers.idLabel')}>
              <AppTextInput
                label={t('providers.idLabel')}
                value={providerForm.id}
                editable={!busy && providerEditing === null}
                autoCapitalize="none"
                onChangeText={(id) => {
                  patchProvider({ id });
                }}
              />
            </Field>

            <Field label={t('providers.nameLabel')}>
              <AppTextInput
                label={t('providers.nameLabel')}
                value={providerForm.name}
                editable={!busy}
                onChangeText={(name) => {
                  patchProvider({ name });
                }}
              />
            </Field>

            <View style={styles.fieldGroup}>
              <Text style={styles.fieldLabel}>{t('providers.protocolLabel')}</Text>
              <View style={styles.row} accessibilityRole="radiogroup">
                {(Object.keys(PROVIDER_PROTOCOL_LABELS) as ProviderProtocol[]).map((protocol) => (
                  <Choice
                    key={protocol}
                    role="radio"
                    label={PROVIDER_PROTOCOL_LABELS[protocol]}
                    selected={providerForm.api === protocol}
                    disabled={busy}
                    onPress={() => {
                      handleProtocolChange(protocol);
                    }}
                  />
                ))}
              </View>
            </View>

            <Field label={t('providers.endpointLabel')}>
              <AppTextInput
                label={t('providers.endpointLabel')}
                value={providerForm.baseUrl}
                editable={!busy}
                autoCapitalize="none"
                keyboardType="url"
                onChangeText={handleEndpointChange}
              />
              <BodyText muted>
                {t('providers.endpointOrigin')}:{' '}
                {formEndpoint?.origin ?? t('providers.endpointDenied')}
              </BodyText>
              {formEndpoint?.warning === 'lan-http' ? (
                <AlertText>{t('providers.lanWarning')}</AlertText>
              ) : null}
            </Field>

            <View style={styles.inline}>
              <BodyText>{t('providers.allowLan')}</BodyText>
              <Switch
                accessibilityLabel={t('providers.allowLan')}
                value={providerForm.allowLanHttp}
                disabled={busy}
                onValueChange={(allowLanHttp) => {
                  patchProvider({ allowLanHttp });
                  resetChecks();
                  resetModelList();
                }}
              />
            </View>

            {providerEditing === null ? (
              <DisclosureSummary id="provider-manual-disclosure" disclosure={manualDisclosure} />
            ) : null}

            <View style={styles.fieldGroup}>
              <Text style={styles.fieldLabel}>{t('providers.secretLabel')}</Text>
              <View style={styles.row} accessibilityRole="radiogroup">
                <Choice
                  role="radio"
                  label={t('providers.secretSessionOnly')}
                  selected={secretMode === 'session'}
                  disabled={busy}
                  onPress={() => {
                    setSecretMode('session');
                  }}
                />
                <Choice
                  role="radio"
                  label={t('providers.secretSaveEncrypted')}
                  selected={secretMode === 'encrypted'}
                  disabled={busy}
                  onPress={() => {
                    setSecretMode('encrypted');
                  }}
                />
              </View>
              <AppTextInput
                label={t('providers.secretLabel')}
                value={secret}
                editable={!busy}
                secureTextEntry
                autoCapitalize="none"
                autoComplete="off"
                onChangeText={setSecret}
              />
              <BodyText muted>
                {secretMode === 'session'
                  ? t('providers.secretSessionHint')
                  : t('providers.secretEncryptedHint')}
              </BodyText>
              {secretConfigured ? (
                <View style={styles.row}>
                  <BodyText muted>{t('providers.secretStored')}</BodyText>
                  <SecondaryButton
                    label={t('providers.secretRemove')}
                    disabled={busy}
                    onPress={() => {
                      void handleRemoveSecret();
                    }}
                  />
                </View>
              ) : null}
            </View>

            <View style={styles.row}>
              <PrimaryButton
                label={t('common.save')}
                busy={busy}
                onPress={() => {
                  void handleProviderSubmit();
                }}
              />
              {providerEditing === null ? null : confirmingProviderDelete ? (
                <View style={styles.row} accessibilityLabel={t('providers.delete')}>
                  <BodyText muted>{t('providers.deleteConfirm')}</BodyText>
                  <PrimaryButton
                    label={t('common.confirm')}
                    disabled={busy}
                    onPress={() => {
                      void handleProviderDelete();
                    }}
                  />
                  <SecondaryButton
                    label={t('common.cancel')}
                    disabled={busy}
                    onPress={() => {
                      setConfirmingProviderDelete(false);
                    }}
                  />
                </View>
              ) : (
                <SecondaryButton
                  label={t('providers.delete')}
                  disabled={busy}
                  onPress={() => {
                    setConfirmingProviderDelete(true);
                  }}
                />
              )}
            </View>
          </Panel>

          <Panel>
            <View style={styles.header}>
              <Heading level={2}>{t('providers.modelsTitle')}</Heading>
              <SecondaryButton
                label={t('providers.modelCreate')}
                disabled={providerEditing === null}
                onPress={() => {
                  setSelectedModelId(null);
                  setModelForm(EMPTY_MODEL_FORM);
                  setConfirmingModelDelete(false);
                }}
              />
            </View>

            {providerEditing === null ? (
              <BodyText muted>{t('providers.selectProvider')}</BodyText>
            ) : providerModels.length === 0 ? (
              <BodyText muted>{t('providers.modelsEmpty')}</BodyText>
            ) : (
              <View style={styles.list} accessibilityRole="list">
                {providerModels.map((model) => {
                  const active = model.id === selectedModelId;
                  return (
                    <Pressable
                      key={model.id}
                      accessibilityRole="button"
                      accessibilityLabel={model.name ?? model.id}
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        setSelectedModelId(model.id);
                        setModelForm(modelFormValues(model));
                        setConfirmingModelDelete(false);
                        resetChecks();
                      }}
                      style={[styles.listItem, active ? styles.listItemActive : null]}
                    >
                      <Text style={styles.listTitle}>{model.name ?? model.id}</Text>
                      <Text style={styles.listMeta}>
                        {t(capabilitySourceKey(model.source))}
                        {' · '}
                        {`${String(model.contextWindow)} / ${String(model.maxOutputTokens)}`}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}

            <Field label={t('providers.modelIdLabel')}>
              <AppTextInput
                label={t('providers.modelIdLabel')}
                value={modelForm.id}
                editable={!busy && selectedModelId === null}
                autoCapitalize="none"
                onChangeText={(id) => {
                  patchModel({ id });
                }}
              />
            </Field>
            <Field label={t('providers.modelNameLabel')}>
              <AppTextInput
                label={t('providers.modelNameLabel')}
                value={modelForm.name}
                editable={!busy}
                onChangeText={(name) => {
                  patchModel({ name });
                }}
              />
            </Field>
            <Field label={t('providers.modelContextLabel')}>
              <AppTextInput
                label={t('providers.modelContextLabel')}
                value={modelForm.contextWindow}
                editable={!busy}
                keyboardType="numeric"
                onChangeText={(contextWindow) => {
                  patchModel({ contextWindow });
                }}
              />
            </Field>
            <Field label={t('providers.modelOutputLabel')}>
              <AppTextInput
                label={t('providers.modelOutputLabel')}
                value={modelForm.maxOutputTokens}
                editable={!busy}
                keyboardType="numeric"
                onChangeText={(maxOutputTokens) => {
                  patchModel({ maxOutputTokens });
                }}
              />
            </Field>
            <Field label={t('providers.modelThinkingLabel')}>
              <AppTextInput
                label={t('providers.modelThinkingLabel')}
                value={modelForm.thinking}
                editable={!busy}
                autoCapitalize="none"
                placeholder="low=1024, high=4096"
                onChangeText={(thinking) => {
                  patchModel({ thinking });
                }}
              />
            </Field>
            <BodyText muted>
              {selectedModel === null
                ? t('providers.modelCapabilityUnknown')
                : t('providers.capabilityHint')}
            </BodyText>

            <View style={styles.fieldGroup}>
              <Text style={styles.fieldLabel}>{t('providers.modelInputLabel')}</Text>
              <View style={styles.row}>
                {MODEL_INPUT_MODALITIES.map((modality) => (
                  <Choice
                    key={modality}
                    role="checkbox"
                    label={MODEL_INPUT_LABELS[modality]}
                    selected={modelForm.input.includes(modality)}
                    disabled={busy}
                    onPress={() => {
                      const next = modelForm.input.includes(modality)
                        ? modelForm.input.filter((candidate) => candidate !== modality)
                        : [...modelForm.input, modality];
                      patchModel({ input: next });
                    }}
                  />
                ))}
              </View>
            </View>

            <View style={styles.row}>
              <PrimaryButton
                label={t('common.save')}
                busy={busy}
                disabled={providerEditing === null}
                onPress={() => {
                  void handleModelSubmit();
                }}
              />
              {selectedModel === null ? null : confirmingModelDelete ? (
                <View style={styles.row} accessibilityLabel={t('providers.modelDelete')}>
                  <BodyText muted>{t('providers.modelDeleteConfirm')}</BodyText>
                  <PrimaryButton
                    label={t('common.confirm')}
                    disabled={busy}
                    onPress={() => {
                      void handleModelDelete();
                    }}
                  />
                  <SecondaryButton
                    label={t('common.cancel')}
                    disabled={busy}
                    onPress={() => {
                      setConfirmingModelDelete(false);
                    }}
                  />
                </View>
              ) : (
                <SecondaryButton
                  label={t('providers.modelDelete')}
                  disabled={busy}
                  onPress={() => {
                    setConfirmingModelDelete(true);
                  }}
                />
              )}
            </View>
          </Panel>

          <Panel>
            <Heading level={2}>
              {t('providers.test')} / {t('providers.probe')}
            </Heading>
            <BodyText muted>
              {`${t('providers.resultOrigin')}: ${savedEndpoint?.origin ?? t('providers.endpointDenied')}`}
              {' · '}
              {`${t('providers.resultModel')}: ${selectedModel?.id ?? '-'}`}
            </BodyText>
            <View style={styles.row}>
              <SecondaryButton
                label={running === 'test' ? t('providers.testing') : t('providers.test')}
                disabled={
                  busy || running !== null || providerEditing === null || !formLocationMatchesSaved
                }
                onPress={() => {
                  void runCheck('test');
                }}
              />
              <SecondaryButton
                label={running === 'probe' ? t('providers.probing') : t('providers.probe')}
                disabled={busy || !probeAllowed}
                onPress={() => {
                  void runCheck('probe');
                }}
              />
              {running === null ? null : (
                <SecondaryButton
                  label={t('providers.abort')}
                  onPress={() => {
                    abortRef.current?.abort();
                  }}
                />
              )}
            </View>
            {!probeAllowed && running === null ? (
              <BodyText muted>{t('providers.probeRequiresTest')}</BodyText>
            ) : null}
            {testDisplay === null ? null : (
              <View accessibilityLiveRegion="polite">
                <Text style={testDisplay.ok ? styles.status : styles.alert}>
                  {t(testDisplay.ok ? 'providers.testPassed' : 'providers.testFailed')}
                  {' · '}
                  {checkSummary(testDisplay)}
                </Text>
              </View>
            )}
            {probeDisplay === null ? null : (
              <View accessibilityLiveRegion="polite">
                <Text style={probeDisplay.ok ? styles.status : styles.alert}>
                  {t(probeDisplay.ok ? 'providers.probePassed' : 'providers.probeFailed')}
                  {' · '}
                  {checkSummary(probeDisplay)}
                </Text>
              </View>
            )}
          </Panel>
        </>
      )}
    </Screen>
  );
}

const buildStyles = (color: Palette) =>
  StyleSheet.create({
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tokens.space.md,
    },
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: tokens.space.sm,
    },
    inline: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tokens.space.md,
    },
    fieldGroup: {
      gap: tokens.space.xs,
    },
    fieldLabel: {
      color: color.textMuted,
      fontSize: tokens.font.sizeSm,
      fontWeight: '600',
      textTransform: 'uppercase',
    },
    choice: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: tokens.space.md,
      paddingVertical: tokens.space.sm,
      borderRadius: tokens.radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.border,
      backgroundColor: color.background,
    },
    choiceSelected: {
      borderColor: color.accent,
    },
    choiceText: {
      color: color.text,
      fontSize: tokens.font.sizeMd,
    },
    list: {
      gap: tokens.space.sm,
    },
    listItem: {
      gap: 2,
      padding: tokens.space.md,
      borderRadius: tokens.radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.border,
      backgroundColor: color.background,
    },
    listItemActive: {
      borderColor: color.accent,
    },
    listTitle: {
      color: color.text,
      fontSize: tokens.font.sizeMd,
      fontWeight: '600',
    },
    listMeta: {
      color: color.textMuted,
      fontSize: tokens.font.sizeSm,
    },
    alert: {
      color: color.danger,
      fontSize: tokens.font.sizeMd,
    },
    status: {
      color: color.success,
      fontSize: tokens.font.sizeMd,
    },
  });
