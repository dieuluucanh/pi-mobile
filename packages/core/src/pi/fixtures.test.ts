import { describe, expect, it } from 'vitest';

import { decodePiSession } from './session.js';

// @ts-expect-error - one test-only Node builtin; the codec itself is I/O-free.
const { readFileSync } = await import('node:fs');

const repositoryRoot = new URL('../../../../', import.meta.url);

function fixture(relativePath: string): string {
  const text: unknown = readFileSync(new URL(relativePath, repositoryRoot), 'utf8');
  if (typeof text !== 'string') {
    throw new Error('expected fixture text');
  }
  return text;
}

function fixtureJson(relativePath: string): Record<string, unknown> {
  return JSON.parse(fixture(relativePath)) as Record<string, unknown>;
}

/**
 * These tests pin the input-only, version-matched sample facts F5 will map.
 * They do not implement import/projection or read any credential.
 */
describe('F5 input-only sample mapping facts', () => {
  it('models.json is a credential-free Pi provider/model sample', () => {
    const text = fixture('fixtures/pi/models.json');
    expect(text).not.toMatch(/apikey|api_key|authorization|bearer/i);
    const models = fixtureJson('fixtures/pi/models.json');
    expect(models['$schema']).toBe('https://pi.dev/schemas/models.schema.json');
    const providers = models['providers'] as Record<string, Record<string, unknown>>;
    expect(providers['ollama']?.['baseUrl']).toBe('http://localhost:11434/v1');
    expect(providers['ollama']?.['api']).toBe('openai-completions');
    const modelsList = providers['ollama']?.['models'] as Array<Record<string, unknown>>;
    expect(modelsList[0]?.['id']).toBe('qwen2.5-coder:7b');
  });

  it('settings.json is the documented defaultTools sample', () => {
    expect(fixtureJson('fixtures/pi/settings.json')).toEqual({ defaultTools: ['+codemode'] });
  });

  it('prompt and profile samples are plain final-LF text without code fences', () => {
    const systemPrompt = fixture('fixtures/pi/prompt-system.md');
    expect(systemPrompt).toContain('speaks like a pirate');
    expect(systemPrompt.endsWith('\n')).toBe(true);
    expect(systemPrompt).not.toContain('```');

    const agents = fixture('fixtures/pi/profile-agents.md');
    expect(agents.startsWith('# Project Guidelines')).toBe(true);
    expect(agents.endsWith('\n')).toBe(true);
    expect(agents).not.toContain('```');

    const template = fixture('fixtures/pi/prompt-template.md');
    expect(template.startsWith('---\n')).toBe(true);
    expect(template).toContain('description: Review staged git changes');
    expect(template).toContain('${1:-correctness, security, and error handling}');
    expect(template.endsWith('\n')).toBe(true);
  });

  it('input-only samples are not session documents', () => {
    expect(decodePiSession(fixture('fixtures/pi/models.json')).ok).toBe(false);
    expect(decodePiSession(fixture('fixtures/pi/prompt-system.md')).ok).toBe(false);
  });
});

describe('accepted Pi fixtures', () => {
  it('the reference session is header version 3 with 17 physical lines', () => {
    const reference = fixture('fixtures/pi/session.jsonl');
    expect(reference.endsWith('\n')).toBe(true);
    const physical = reference.split('\n').filter((line) => line.length > 0);
    expect(physical).toHaveLength(17);
    expect(physical[0]).toContain('"type":"session"');
    expect(physical[0]).toContain('"version":3');
    const decoded = decodePiSession(reference);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.value.header.version).toBe(3);
      expect(decoded.value.header.type).toBe('session');
      expect(decoded.value.entries).toHaveLength(16);
    }
  });

  it('the unsafe-key fixture is a valid header followed by a refused record', () => {
    const text = fixture('fixtures/contracts/session/invalid/unsafe-object-key.jsonl');
    const result = decodePiSession(text);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('UnsafeObjectKey');
      expect(result.error.line).toBe(2);
      expect(result.error.path).toEqual(['constructor']);
    }
  });
});
