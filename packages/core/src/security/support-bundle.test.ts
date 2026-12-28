import { describe, expect, it } from 'vitest';

import {
  exportSupportBundle,
  previewSupportBundle,
  type SupportBundleInput,
} from './support-bundle.js';

const INPUT: SupportBundleInput = {
  platform: 'web',
  appVersion: '1.2.3',
  locale: 'en',
  storage: 'available',
  vault: 'locked',
  counts: { workspaces: 2, sessions: 3, memories: 4, providers: 1, models: 2 },
};

describe('redacted support bundle', () => {
  it('previews only fixed diagnostics and recovery guidance with an empty secret scan', () => {
    const result = previewSupportBundle(INPUT);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.filename).toBe('support-bundle.zip');
    expect(result.value.files.map((file) => file.path)).toEqual(['diagnostics.json', 'README.md']);
    expect(result.value.diagnostics).toContain('"platform":"web"');
    expect(result.value.diagnostics).not.toContain('prompt');
    expect(result.value.diagnostics).not.toContain('transcript');
    expect(result.value.diagnostics).not.toContain('memory body');
  });

  it.each(['android', 'ios'] as const)(
    'previews an empty clean diagnostics bundle for %s',
    (platform) => {
      const result = previewSupportBundle({
        ...INPUT,
        platform,
        counts: { workspaces: 0, sessions: 0, memories: 0, providers: 0, models: 0 },
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.files).toHaveLength(2);
        expect(result.value.diagnostics).toContain(`"platform":"${platform}"`);
      }
    },
  );

  it('projects input so private content and raw errors cannot enter diagnostics', () => {
    const result = previewSupportBundle({
      ...INPUT,
      prompt: 'synthetic private prompt',
      transcript: 'synthetic private transcript',
      providerError: 'raw provider failure',
      privatePath: 'C:\\private\\user\\data',
    } as SupportBundleInput);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const serialized = JSON.stringify(result.value);
    expect(serialized).not.toContain('synthetic private prompt');
    expect(serialized).not.toContain('synthetic private transcript');
    expect(serialized).not.toContain('raw provider failure');
    expect(serialized).not.toContain('C:\\private');
  });

  it('refuses a synthetic credential instead of exporting a bundle', () => {
    const result = exportSupportBundle({
      ...INPUT,
      appVersion: 'sk-abcdefghijklmnop1234',
    });
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected a redacted export refusal');
    }
    expect(result.error.code).toMatch(/invalid-input|secret-detected/);
    expect(JSON.stringify(result.error)).not.toContain('sk-abcdefghijklmnop1234');
  });

  it('exports a real ZIP only after the preview and final artifact scans are clean', () => {
    const result = exportSupportBundle(INPUT);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.filename).toBe('support-bundle.zip');
    expect(result.value.bytes.length).toBeGreaterThan(100);
    expect(result.value.preview.files.length).toBe(2);
    const bytes = new TextDecoder().decode(result.value.bytes);
    expect(bytes).toContain('diagnostics.json');
    expect(bytes).toContain('README.md');
  });
});
