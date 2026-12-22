/**
 * Thinking settings (Web).
 *
 * Renders the `thinkingGating` decision from `providers/picker.ts`: with no
 * declared thinking map there are no controls at all, and the level list is
 * exactly the declared levels in contract order. The caller persists a change
 * through the config layer; this component never edits the model.
 */
import {
  thinkingGating,
  thinkingLevelKey,
  t,
  type ModelDocument,
  type ThinkingConfig,
  type ThinkingLevel,
} from '@pi-mobile/core';

export interface ThinkingSettingsProps {
  readonly model: ModelDocument | null;
  readonly value: ThinkingConfig | undefined;
  readonly disabled?: boolean;
  readonly onChange: (thinking: ThinkingConfig) => void;
}

export function ThinkingSettings({
  model,
  value,
  disabled = false,
  onChange,
}: ThinkingSettingsProps) {
  const gating = thinkingGating(model ?? {});
  const enabled = value?.enabled === true && gating.supported;
  const level: ThinkingLevel | '' =
    value?.level !== undefined && gating.levels.includes(value.level) ? value.level : '';

  return (
    <fieldset className="field" aria-describedby="thinking-settings-hint">
      <legend className="field-label">{t('picker.thinkingTitle')}</legend>
      {gating.supported ? (
        <div className="row">
          <label className="row small">
            <input
              type="checkbox"
              checked={enabled}
              disabled={disabled}
              onChange={(event) => {
                const checked = event.target.checked;
                if (!checked) {
                  onChange(
                    value?.level === undefined
                      ? { enabled: false }
                      : { enabled: false, level: value.level },
                  );
                  return;
                }
                const nextLevel = level === '' ? gating.levels[0] : level;
                onChange(
                  nextLevel === undefined
                    ? { enabled: false }
                    : { enabled: true, level: nextLevel },
                );
              }}
            />
            {t('picker.thinkingEnabled')}
          </label>
          <label className="row small">
            {t('picker.thinkingLevel')}
            <select
              className="input"
              aria-label={t('picker.thinkingLevel')}
              value={level}
              disabled={disabled || !enabled}
              onChange={(event) => {
                const next = event.target.value as ThinkingLevel;
                if (gating.levels.includes(next)) {
                  onChange({ enabled: true, level: next });
                }
              }}
            >
              {level === '' ? <option value="">-</option> : null}
              {gating.levels.map((option) => (
                <option key={option} value={option}>
                  {t(thinkingLevelKey(option))}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : (
        <p id="thinking-settings-hint" className="small muted" role="status">
          {t('picker.thinkingUnavailable')}
        </p>
      )}
    </fieldset>
  );
}
