import { describe, expect, it } from 'vitest';

import type { ModelDocument, ProviderDocument } from '../contracts/index.js';
import {
  capabilityThinkingEncodable,
  resolveCapabilityThinking,
  resolveModelCapabilities,
  resolveRequestThinking,
} from './capabilities.js';
import { capabilitySourceKey, modelCapabilityDisplay, thinkingGating } from './picker.js';
import { capabilityEvidenceEntry } from './model-identity.js';

function provider(patch: Partial<ProviderDocument> = {}): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl: 'https://api.example.com/v1',
    api: 'openai-completions',
    allowLanHttp: false,
    ...patch,
  };
}

function model(patch: Partial<ModelDocument> = {}): ModelDocument {
  return {
    id: 'model-a',
    provider: 'provider-a',
    name: 'Model A',
    input: ['text'],
    contextWindow: 8192,
    maxOutputTokens: 1024,
    source: 'declared',
    ...patch,
  };
}

describe('resolveModelCapabilities', () => {
  it('reports declared/probed/user/unknown evidence honestly and separates unknown limits from app budgets', () => {
    const endpoint = 'https://api.example.com/v1';
    const tuple = { protocol: 'openai-completions' as const, endpoint, model: 'vendor/model' };
    const unknown = model({
      wireId: 'vendor/model',
      contextWindow: 8192,
      maxOutputTokens: 1024,
      source: 'declared',
      capabilityEvidence: [
        capabilityEvidenceEntry(tuple, 'contextWindow', 'unknown'),
        capabilityEvidenceEntry(tuple, 'maxOutputTokens', 'unknown'),
        capabilityEvidenceEntry(tuple, 'input', 'unknown'),
        capabilityEvidenceEntry(tuple, 'thinking', 'unknown'),
      ],
    });
    const result = resolveModelCapabilities(provider(), unknown);
    expect(result.contextWindow).toEqual({ value: null, source: 'unknown' });
    expect(result.maxOutputTokens).toEqual({ value: null, source: 'unknown' });
    expect(result.input.source).toBe('unknown');
    expect(result.thinking.source).toBe('unknown');
    expect(result.thinking.supported).toBe(false);
    // Conservative app request budgets stay distinct from the unknown limits.
    expect(result.requestBudget).toEqual({
      contextWindow: 8192,
      maxOutputTokens: 1024,
      appBudget: true,
    });
    expect(capabilitySourceKey(result.contextWindow.source)).toBe('providers.capabilityUnknown');

    const probed = model({
      wireId: 'vendor/model',
      capabilityEvidence: [
        capabilityEvidenceEntry(tuple, 'contextWindow', 'probed', 16384),
        capabilityEvidenceEntry(tuple, 'maxOutputTokens', 'probed', 2048),
        capabilityEvidenceEntry(tuple, 'input', 'declared', ['text']),
        capabilityEvidenceEntry(tuple, 'thinking', 'user', { high: '4096' }),
      ],
    });
    const known = resolveModelCapabilities(provider(), probed);
    expect(known.contextWindow).toEqual({ value: 16384, source: 'probed' });
    expect(known.maxOutputTokens).toEqual({ value: 2048, source: 'probed' });
    expect(known.thinking.source).toBe('user');
    expect(known.thinking.supported).toBe(true);
    expect(known.requestBudget.appBudget).toBe(false);
  });

  it('offers provider-native choices beyond four levels and hides unsupported features', () => {
    const anthropic = provider({ api: 'anthropic-messages' });
    const nativeModel = model({
      provider: 'provider-a',
      thinking: { low: '1024', high: '4096', max: '8192' },
    });
    const result = resolveModelCapabilities(anthropic, nativeModel);
    expect(result.thinking.choices.map((choice) => choice.id)).toEqual(['low', 'high', 'max']);
    expect(result.thinking.offAvailable).toBe(false);
    expect(result.thinking.defaultAvailable).toBe(true);

    const offModel = model({ thinking: { high: '4096', none: 'none' } });
    const offResult = resolveModelCapabilities(provider(), offModel);
    expect(offResult.thinking.offAvailable).toBe(true);
    expect(offResult.thinking.offChoice).toEqual({ id: 'none', native: 'none', off: true });
    expect(offResult.capabilities.thinking).toBe(true);
    expect(offResult.capabilities.imageInput).toBe(false);

    const noThinking = resolveModelCapabilities(provider(), model());
    expect(noThinking.thinking.supported).toBe(false);
    expect(noThinking.thinking.defaultAvailable).toBe(true);
  });

  it('never infers capabilities from a model name', () => {
    const misleading = model({ name: 'vision-audio-thinking-mega', input: ['text'] });
    const result = resolveModelCapabilities(provider(), misleading);
    expect(result.input.declared).toEqual(['text']);
    expect(result.thinking.supported).toBe(false);
    expect(result.capabilities.imageInput).toBe(false);
  });

  it('drives picker labels from the same result', () => {
    const providerDoc = provider({ api: 'anthropic-messages' });
    const modelDoc = model({ thinking: { low: '1024', max: '8192' } });
    const display = modelCapabilityDisplay(providerDoc, modelDoc);
    const gating = thinkingGating(modelDoc, providerDoc.api);
    expect(display.result.thinking.choices.map((choice) => choice.id)).toEqual(gating.levels);
    expect(display.result.thinking.offAvailable).toBe(gating.offAvailable);
    expect(display.contextSourceKey).toBe('providers.capabilityDeclared');
  });
});

describe('capability thinking encoding rules', () => {
  it('resolves Provider default, explicit Off and native choices', () => {
    const openai = provider();
    const modelDoc = model({ thinking: { high: '4096', none: 'none', xhigh: 'xhigh' } });
    const caps = resolveModelCapabilities(openai, modelDoc);
    expect(resolveCapabilityThinking(caps, undefined)).toEqual({
      mode: 'provider-default',
      enabled: false,
      invalid: false,
    });
    expect(resolveCapabilityThinking(caps, { enabled: false })).toEqual({
      mode: 'provider-default',
      enabled: false,
      invalid: false,
    });
    expect(resolveCapabilityThinking(caps, { enabled: true, level: 'none' })).toMatchObject({
      mode: 'off',
      enabled: false,
      native: 'none',
      invalid: false,
    });
    expect(resolveCapabilityThinking(caps, { enabled: true, level: 'xhigh' })).toMatchObject({
      mode: 'enabled',
      enabled: true,
      native: 'xhigh',
      invalid: false,
    });
    expect(resolveCapabilityThinking(caps, { enabled: true, level: 'low' })).toMatchObject({
      mode: 'provider-default',
      invalid: true,
    });
    expect(
      resolveRequestThinking(openai, modelDoc, { enabled: true, level: 'xhigh' }),
    ).toMatchObject({
      mode: 'enabled',
      native: 'xhigh',
    });
  });

  it('enforces Anthropic minimum budgets and output ceilings for encodability', () => {
    const anthropic = provider({ api: 'anthropic-messages' });
    const tooSmall = model({ thinking: { low: '512', high: '4096' } });
    const smallCaps = resolveModelCapabilities(anthropic, tooSmall);
    expect(smallCaps.thinking.choices.map((choice) => choice.id)).toEqual(['high']);
    expect(resolveCapabilityThinking(smallCaps, { enabled: true, level: 'low' }).invalid).toBe(
      true,
    );

    const caps = resolveModelCapabilities(anthropic, model({ thinking: { high: '4096' } }));
    const high = resolveCapabilityThinking(caps, { enabled: true, level: 'high' });
    expect(capabilityThinkingEncodable('anthropic-messages', high, 5000)).toBe(true);
    expect(capabilityThinkingEncodable('anthropic-messages', high, 4096)).toBe(false);

    const offCaps = resolveModelCapabilities(anthropic, model({ thinking: { off: 'disabled' } }));
    const off = resolveCapabilityThinking(offCaps, { enabled: true, level: 'off' });
    expect(off).toMatchObject({ mode: 'off', enabled: false, native: 'disabled' });
    expect(capabilityThinkingEncodable('anthropic-messages', off, 1024)).toBe(true);
  });
});
