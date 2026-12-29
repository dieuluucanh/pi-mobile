/**
 * Thinking settings (Web).
 *
 * Renders choices from the ONE unified capability result
 * (`resolveModelCapabilities`): Provider default (omission) is always offered
 * when thinking is supported, explicit Off only when the model declares a
 * native Off, and every declared provider-native choice (including ids beyond
 * the four canonical levels) with its exact native label. An unsupported model
 * hides the controls; a saved selection the model cannot encode is shown as a
 * visible reset, never silently guessed.
 */
import {
  capabilityThinkingEncodable,
  resolveCapabilityThinking,
  resolveModelCapabilities,
  t,
  thinkingLevelLabel,
  type ModelDocument,
  type ProviderDocument,
  type ThinkingConfig,
} from '@pi-mobile/core';

export interface ThinkingSettingsProps {
  readonly provider?: ProviderDocument | null;
  readonly model: ModelDocument | null;
  readonly value: ThinkingConfig | undefined;
  readonly disabled?: boolean;
  readonly onChange: (thinking: ThinkingConfig) => void;
}

function selectionValue(
  value: ThinkingConfig | undefined,
  resolution: ReturnType<typeof resolveCapabilityThinking>,
): string {
  if (resolution.invalid) {
    return '';
  }
  if (resolution.mode === 'off') {
    return `off:${resolution.level ?? ''}`;
  }
  if (resolution.mode === 'enabled') {
    return `choice:${resolution.level ?? ''}`;
  }
  return value?.enabled === true && value.level !== undefined ? `choice:${value.level}` : '';
}

export function ThinkingSettings({
  provider = null,
  model,
  value,
  disabled = false,
  onChange,
}: ThinkingSettingsProps) {
  const result = model === null ? null : resolveModelCapabilities(provider, model);
  if (result === null || !result.thinking.supported) {
    return (
      <fieldset className="field" aria-describedby="thinking-settings-hint">
        <legend className="field-label">{t('picker.thinkingTitle')}</legend>
        <p id="thinking-settings-hint" className="small muted" role="status">
          {t('picker.thinkingUnavailable')}
        </p>
      </fieldset>
    );
  }

  const resolution = resolveCapabilityThinking(result, value);
  const encodable =
    resolution.mode === 'provider-default'
      ? true
      : capabilityThinkingEncodable(
          result.protocol,
          resolution,
          result.requestBudget.maxOutputTokens,
        );
  const invalid = resolution.invalid || !encodable;
  const current = selectionValue(value, resolution);

  return (
    <fieldset className="field" aria-describedby="thinking-settings-hint">
      <legend className="field-label">{t('picker.thinkingTitle')}</legend>
      <select
        id="thinking-choice"
        className="input"
        aria-label={t('picker.thinkingLevel')}
        value={current}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          if (next === '') {
            onChange({ enabled: false });
            return;
          }
          const separator = next.indexOf(':');
          const level = separator === -1 ? '' : next.slice(separator + 1);
          if (level.length > 0) {
            onChange({ enabled: true, level });
          }
        }}
      >
        <option value="">{t('picker.thinkingProviderDefault')}</option>
        {result.thinking.offChoice === null ? null : (
          <option value={`off:${result.thinking.offChoice.id}`}>{t('picker.thinkingOff')}</option>
        )}
        {result.thinking.choices.map((choice) => (
          <option key={choice.id} value={`choice:${choice.id}`}>
            {thinkingLevelLabel(choice.id)}
            {choice.native !== choice.id ? ` (${choice.native})` : ''}
          </option>
        ))}
      </select>
      {invalid ? (
        <p id="thinking-settings-hint" className="notice" role="status">
          {t('picker.thinkingResetNotice')}
        </p>
      ) : (
        <p id="thinking-settings-hint" className="small muted">
          {t('providers.capabilitySourceLabel')}:{' '}
          {t(capabilitySourceKeyFor(result.thinking.source))}
          {result.requestBudget.appBudget ? ` · ${t('providers.listUnknownLimits')}` : ''}
        </p>
      )}
    </fieldset>
  );
}

function capabilitySourceKeyFor(
  source: 'declared' | 'probed' | 'user' | 'unknown',
): Parameters<typeof t>[0] {
  switch (source) {
    case 'user':
      return 'providers.capabilityUser';
    case 'probed':
      return 'providers.capabilityProbed';
    case 'declared':
      return 'providers.capabilityDeclared';
    default:
      return 'providers.capabilityUnknown';
  }
}
