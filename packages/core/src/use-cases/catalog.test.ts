import { describe, expect, it } from 'vitest';

import { parseProfileDocument } from '../contracts/index.js';
import * as coreApi from '../index.js';
import {
  BUILT_IN_USE_CASES,
  USE_CASE_IDS,
  USE_CASE_REFUSAL_CODE,
  resolveUseCase,
  type ResolveUseCaseResult,
  type UseCase,
} from './catalog.js';
import * as useCasesApi from './index.js';

const EXPECTED_IDS = ['general', 'researcher', 'personal-assistant'] as const;

function resolved(id: string): UseCase {
  const result = resolveUseCase(id);
  if (!result.ok) {
    throw new Error(`unexpected refusal for a built-in id: ${result.error.code}`);
  }
  return result.value;
}

function refusalOf(result: ResolveUseCaseResult) {
  if (result.ok) {
    throw new Error('expected a use-case refusal');
  }
  return result.error;
}

describe('built-in use-case catalog', () => {
  it('ships exactly the three built-ins in stable order', () => {
    expect(USE_CASE_IDS).toEqual(EXPECTED_IDS);
    expect(BUILT_IN_USE_CASES.map((useCase) => useCase.id)).toEqual(EXPECTED_IDS);
    expect(BUILT_IN_USE_CASES).toHaveLength(3);
  });

  it('validates every built-in profile through parseProfileDocument', () => {
    for (const useCase of BUILT_IN_USE_CASES) {
      const parsed = parseProfileDocument(useCase.profile);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) {
        continue;
      }
      expect(parsed.value).toEqual(useCase.profile);
      expect(parsed.value.profile_id).toBe(useCase.id);
      // F1: memory is off, no model is selected, tools stay disabled.
      expect(parsed.value.memory).toBe('off');
      expect(parsed.value.model).toBeNull();
      expect(parsed.value.fallbackModels).toEqual([]);
      expect(parsed.value.tools).toEqual({ enabled: false });
      expect(parsed.value.preprocessing).toEqual({ enabled: false, label: null });
      // A stable, non-empty prompt that is a fixed catalog string.
      expect(typeof parsed.value.systemPrompt).toBe('string');
      expect(parsed.value.systemPrompt?.trim().length).toBeGreaterThan(0);
      expect(parsed.value.systemPrompt).toBe(resolved(useCase.id).profile.systemPrompt);
    }
  });

  it('keeps ids, labels and profile names unique', () => {
    const ids = BUILT_IN_USE_CASES.map((useCase) => useCase.id);
    const labels = BUILT_IN_USE_CASES.map((useCase) => useCase.label);
    const names = BUILT_IN_USE_CASES.map((useCase) => useCase.profile.name);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(labels).size).toBe(labels.length);
    expect(new Set(names).size).toBe(names.length);
    for (const value of [...ids, ...labels, ...names]) {
      expect(value.trim().length).toBeGreaterThan(0);
    }
  });

  it('resolves every built-in id to its frozen catalog entry', () => {
    expect(Object.isFrozen(BUILT_IN_USE_CASES)).toBe(true);
    for (const useCase of BUILT_IN_USE_CASES) {
      expect(Object.isFrozen(useCase)).toBe(true);
      expect(Object.isFrozen(useCase.profile)).toBe(true);
      expect(resolved(useCase.id)).toBe(useCase);
      expect(resolved(useCase.id).label).toBe(useCase.label);
    }
  });

  it('refuses unknown ids with a typed, value-free error', () => {
    const unknownIds = [
      '',
      'unknown',
      'General',
      'general ',
      ' general',
      '__proto__',
      'constructor',
      'x'.repeat(200),
    ];
    for (const id of unknownIds) {
      const result = resolveUseCase(id);
      const error = refusalOf(result);
      expect(error.code).toBe(USE_CASE_REFUSAL_CODE);
      expect(error.code).toBe('UnknownUseCase');
      expect(Object.keys(error)).toEqual(['code']);
      // The refusal never echoes the requested value.
      expect(JSON.stringify(result)).not.toContain(id === '' ? '""' : id);
    }
  });

  it('is exported from the use-cases and core package surfaces', () => {
    expect(useCasesApi.resolveUseCase).toBe(resolveUseCase);
    expect(useCasesApi.BUILT_IN_USE_CASES).toBe(BUILT_IN_USE_CASES);
    expect(coreApi.resolveUseCase).toBe(resolveUseCase);
    expect(coreApi.USE_CASE_IDS).toEqual(USE_CASE_IDS);
  });
});
