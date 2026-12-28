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

  const [running, setRunning] = useState<RunningCheck | null>(null);
  const [testDisplay, setTestDisplay] = useState<CheckDisplay | null>(null);
  const [probeDisplay, setProbeDisplay] = useState<CheckDisplay | null>(null);
  const [testPassedKey, setTestPassedKey] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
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
  const currentSelectionKey = selectionKey(
    providerEditing?.id ?? null,
    selectedModel?.id ?? null,
    providerEditing?.baseUrl ?? '',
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
      setErrorKey(mobileErrorMessageKey(error));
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
      let issued: SecretRef | null = null;
      let nextProvider = provider;
      const previousRefs = providerEditing === null ? [] : providerSecretRefs(providerEditing);
      const secretText = secret.trim();
      if (secretText.length > 0) {
        const bytes = encodeSecretText(secretText);
        try {
          const ref =
            secretMode === 'session'
              ? await storage.secretSources.issueSession(bytes)
              : await storage.secretSources.issuePersistent(bytes);
          issued = ref;
          nextProvider = withProviderSecret(provider, ref);
        } finally {
          bytes.fill(0);
        }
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
      setProviderForm(providerFormValues(nextProvider));
      setSecret('');
      setStatusKey('providers.saved');
      if (creating) {
        onSaved(nextProvider.id);
      }
    });
  }

  async function handleProviderDelete(): Promise<void> {
    if (providerEditing === null) {
      return;
    }
    const refs = providerSecretRefs(providerEditing);
    const providerKey = providerEditing.id;
    await run(async () => {
      await saveCatalog(withoutProvider(catalog, providerKey));
      if (refs.length > 0) {
        await storage.secretSources.revokeProvider(refs);
      }
      setStatusKey('providers.deleted');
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
      await saveCatalog(withProvider(catalog, next));
      if (refs.length > 0) {
        await storage.secretSources.revokeProvider(refs);
      }
      setProviderEditing(next);
      setProviderForm(providerFormValues(next));
      setStatusKey('providers.saved');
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
    if (
      selectedModelId === null &&
      modelById(catalog, providerEditing.id, modelForm.id.trim()) !== undefined
    ) {
      setErrorKey('error.conflict');
      return;
    }
    const built = buildModel(providerEditing.id, modelForm);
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
    if (providerEditing === null) {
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

  const secretConfigured = providerEditing !== null && providerHasSecret(providerEditing);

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
          <Panel>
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
                      patchProvider({ api: protocol });
                      resetChecks();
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
                }}
              />
            </View>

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
                disabled={busy || running !== null || providerEditing === null}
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
