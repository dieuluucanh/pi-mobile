/**
 * Use-case selector with a visible active-label chip.
 *
 * The built-in catalog is the only source of ids; the labels come from the
 * externalized message catalog so no user-visible string is hard-coded here.
 */
import { BUILT_IN_USE_CASES, t, type UseCaseId } from '@pi-mobile/core';

import { useCaseLabel } from '../lib/labels.js';

/** The visible chip naming the currently active use case. */
export function ActiveUseCaseChip({ label }: { readonly label: string }) {
  return (
    <span className="chip" aria-live="polite">
      {t('useCase.activeLabel')}: {label}
    </span>
  );
}

export interface UseCaseSelectorProps {
  readonly value: UseCaseId;
  readonly onChange: (id: UseCaseId) => void;
  readonly disabled?: boolean;
  readonly id?: string;
}

/** A labelled select over the three built-ins, plus the active chip. */
export function UseCaseSelector({
  value,
  onChange,
  disabled = false,
  id = 'use-case',
}: UseCaseSelectorProps) {
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {t('useCase.selectLabel')}
      </label>
      <div className="row">
        <select
          id={id}
          className="select"
          value={value}
          disabled={disabled}
          onChange={(event) => {
            const next = BUILT_IN_USE_CASES.find((useCase) => useCase.id === event.target.value);
            if (next !== undefined) {
              onChange(next.id);
            }
          }}
        >
          {BUILT_IN_USE_CASES.map((useCase) => (
            <option key={useCase.id} value={useCase.id}>
              {useCaseLabel(useCase.id)}
            </option>
          ))}
        </select>
        <ActiveUseCaseChip label={useCaseLabel(value)} />
      </div>
    </div>
  );
}
