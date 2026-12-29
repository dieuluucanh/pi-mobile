/**
 * Model picker (Web).
 *
 * Renders the pure decisions from `providers/picker.ts`: provider grouping,
 * the capability-source badge, the unknown-capability probe hint and the input
 * mode gate. It owns no product rule and never edits the catalog; a selection
 * is reported to the caller, which persists it through the config layer.
 */
import {
  groupModelsByProvider,
  inputModeGate,
  modelCapabilityDisplay,
  t,
  type ConfigCatalog,
  type ModelDocument,
  type ModelReference,
} from '@pi-mobile/core';

export interface ModelPickerProps {
  readonly catalog: ConfigCatalog;
  readonly selected: ModelReference | null;
  readonly disabled?: boolean;
  readonly onSelect: (model: ModelDocument) => void;
}

function selectionValue(reference: ModelReference | null): string {
  return reference === null ? '' : `${reference.provider}\u0000${reference.model}`;
}

export function ModelPicker({ catalog, selected, disabled = false, onSelect }: ModelPickerProps) {
  const groups = groupModelsByProvider(catalog);
  const selectedModel =
    selected === null
      ? null
      : (catalog.models.find(
          (model) => model.provider === selected.provider && model.id === selected.model,
        ) ?? null);
  const selectedProvider =
    selectedModel === null
      ? null
      : (catalog.providers.find((provider) => provider.id === selectedModel.provider) ?? null);
  const capability =
    selectedModel === null ? null : modelCapabilityDisplay(selectedProvider, selectedModel);
  const inputGate = selectedModel === null ? null : inputModeGate(selectedModel);

  return (
    <fieldset className="field" aria-describedby="model-picker-capability">
      <legend className="field-label">{t('picker.modelLabel')}</legend>
      <select
        id="model-picker"
        className="input"
        aria-label={t('picker.modelLabel')}
        value={selectionValue(selected)}
        disabled={disabled}
        onChange={(event) => {
          const [provider, modelId] = event.target.value.split('\u0000');
          const model = catalog.models.find(
            (candidate) => candidate.provider === provider && candidate.id === modelId,
          );
          if (model !== undefined) {
            onSelect(model);
          }
        }}
      >
        {selected === null ? <option value="">{t('providers.modelSelect')}</option> : null}
        {groups.map((group) => (
          <optgroup key={group.providerId} label={group.providerName}>
            {group.models.map((model) => (
              <option
                key={`${model.provider}\u0000${model.id}`}
                value={`${model.provider}\u0000${model.id}`}
              >
                {model.name ?? model.id}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {capability === null ? null : (
        <p id="model-picker-capability" className="small muted" role="status">
          <span className="badge" data-capability-source={capability.result.contextWindow.source}>
            {t(capability.sourceKey)}
          </span>{' '}
          {t('providers.modelContextLabel')}: {capability.contextWindow ?? '-'}{' '}
          <span className="badge" data-capability-source={capability.result.contextWindow.source}>
            {t(capability.contextSourceKey)}
          </span>{' '}
          · {t('providers.modelOutputLabel')}: {capability.maxOutputTokens ?? '-'}{' '}
          <span className="badge" data-capability-source={capability.result.maxOutputTokens.source}>
            {t(capability.outputSourceKey)}
          </span>
          {capability.hintKey === null ? null : <> · {t(capability.hintKey)}</>}
          {capability.usesAppBudget ? <> · {t('providers.listUnknownLimits')}</> : null}
        </p>
      )}
      {inputGate === null || inputGate.gated.length === 0 ? null : (
        <p className="small muted">{t('picker.inputGated')}</p>
      )}
    </fieldset>
  );
}
