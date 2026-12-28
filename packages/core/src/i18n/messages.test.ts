import { describe, expect, it } from 'vitest';

import * as coreApi from '../index.js';
import * as i18nApi from './index.js';
import {
  DEFAULT_LOCALE,
  EN_MESSAGES,
  MESSAGE_CATALOGS,
  MESSAGE_KEYS,
  SUPPORTED_LOCALES,
  TEST_LOCALE_PREFIX,
  TEST_MESSAGES,
  isLocale,
  resolveLocale,
  t,
  type Locale,
  type MessageCatalog,
  type MessageCatalogs,
} from './messages.js';

describe('F1 message catalog', () => {
  it('declares one unique, non-empty key union', () => {
    expect(MESSAGE_KEYS.length).toBeGreaterThan(0);
    expect(new Set(MESSAGE_KEYS).size).toBe(MESSAGE_KEYS.length);
    for (const key of MESSAGE_KEYS) {
      expect(key).toBe(key.trim());
      expect(key.length).toBeGreaterThan(0);
      expect(key).toContain('.');
    }
  });

  it('has every key in both locales', () => {
    const expected = [...MESSAGE_KEYS].sort();
    expect(Object.keys(EN_MESSAGES).sort()).toEqual(expected);
    expect(Object.keys(TEST_MESSAGES).sort()).toEqual(expected);
    for (const key of MESSAGE_KEYS) {
      expect(EN_MESSAGES[key].trim().length).toBeGreaterThan(0);
      expect(TEST_MESSAGES[key]).toBe(`${TEST_LOCALE_PREFIX}${key}`);
    }
  });

  it('freezes the catalogs so a shell cannot mutate them', () => {
    expect(Object.isFrozen(EN_MESSAGES)).toBe(true);
    expect(Object.isFrozen(TEST_MESSAGES)).toBe(true);
    expect(Object.isFrozen(MESSAGE_CATALOGS)).toBe(true);
  });

  it('renders every key from the requested locale', () => {
    for (const key of MESSAGE_KEYS) {
      expect(t(key, 'en')).toBe(EN_MESSAGES[key]);
      expect(t(key, 'test')).toBe(TEST_MESSAGES[key]);
      expect(t(key)).toBe(EN_MESSAGES[key]);
    }
  });

  it('falls back to en explicitly for an unknown locale', () => {
    expect(DEFAULT_LOCALE).toBe('en');
    expect(resolveLocale(undefined)).toBe('en');
    expect(resolveLocale('')).toBe('en');
    expect(resolveLocale('fr')).toBe('en');
    expect(resolveLocale('en-US')).toBe('en');
    expect(resolveLocale('TEST')).toBe('en');
    for (const key of MESSAGE_KEYS) {
      expect(t(key, 'fr')).toBe(EN_MESSAGES[key]);
      expect(t(key, 'en-US')).toBe(EN_MESSAGES[key]);
    }
  });

  it('recognises exactly the shipped locales', () => {
    expect(SUPPORTED_LOCALES).toEqual(['en', 'test']);
    for (const locale of SUPPORTED_LOCALES) {
      expect(isLocale(locale)).toBe(true);
      expect(resolveLocale(locale)).toBe(locale);
      expect(MESSAGE_CATALOGS[locale]).toBe(locale === 'en' ? EN_MESSAGES : TEST_MESSAGES);
    }
    expect(isLocale('fr')).toBe(false);
    expect(Object.keys(MESSAGE_CATALOGS).sort()).toEqual([...SUPPORTED_LOCALES].sort());
  });

  it('keeps the test locale deterministic', () => {
    expect(TEST_MESSAGES['workspace.create']).toBe('test:workspace.create');
    expect(t('workspace.create', 'test')).toBe(t('workspace.create', 'test'));
    expect(t('workspace.create', 'test')).not.toBe(t('workspace.create', 'en'));
  });

  it('ships every provider settings string in both locales', () => {
    const providerKeys = MESSAGE_KEYS.filter((key) => key.startsWith('providers.'));
    expect(providerKeys.length).toBeGreaterThan(0);
    for (const key of providerKeys) {
      expect(EN_MESSAGES[key].trim().length).toBeGreaterThan(0);
      expect(TEST_MESSAGES[key]).toBe(`${TEST_LOCALE_PREFIX}${key}`);
    }
    expect(providerKeys).toContain('providers.secretSessionOnly');
    expect(providerKeys).toContain('providers.secretSaveEncrypted');
    expect(providerKeys).toContain('providers.probeRequiresTest');
  });

  it('ships every memory and incognito string in both locales', () => {
    const expectedKeys = [
      'memory.title',
      'memory.empty',
      'memory.count',
      'memory.truncated',
      'memory.unreadable',
      'memory.search',
      'memory.scope.workspace',
      'memory.scope.global',
      'memory.scope.off',
      'memory.pinned',
      'memory.pin',
      'memory.unpin',
      'memory.view',
      'memory.edit',
      'memory.delete',
      'memory.deleteConfirm',
      'memory.deleteAllUnpinned',
      'memory.deleteAllConfirm',
      'memory.remember',
      'memory.rememberTitle',
      'memory.rememberPreview',
      'memory.rememberSave',
      'memory.rememberCancel',
      'memory.includeGlobal',
      'memory.globalDisabled',
      'memory.back',
      'memory.snapshotScope',
      'memory.snapshotDeleteWarning',
      'memory.retentionHint',
      'memory.previewExport',
      'memory.exportMarkdown',
      'memory.exportFailed',
      'workspace.allowGlobalMemoryLabel',
      'workspace.allowGlobalMemoryHint',
      'chat.incognito',
      'chat.incognitoNew',
      'chat.incognitoEnded',
      'chat.incognitoHint',
      'chat.incognitoExit',
      'chat.incognitoDiscardConfirm',
      'chat.memoryIncluded',
      'chat.memoryOff',
      'chat.memoryTruncated',
    ] as const;
    for (const key of expectedKeys) {
      expect(MESSAGE_KEYS).toContain(key);
      expect(EN_MESSAGES[key].trim().length).toBeGreaterThan(0);
      expect(TEST_MESSAGES[key]).toBe(`${TEST_LOCALE_PREFIX}${key}`);
    }
    const catalogKeys = MESSAGE_KEYS.filter(
      (key) =>
        key.startsWith('memory.') ||
        key.startsWith('chat.incognito') ||
        key.startsWith('chat.memory') ||
        key.startsWith('workspace.allowGlobalMemory'),
    );
    expect(catalogKeys.sort()).toEqual([...expectedKeys].sort());
  });

  it('exposes the surface through the i18n and package entry points', () => {
    expect(i18nApi.t).toBe(t);
    expect(i18nApi.EN_MESSAGES).toBe(EN_MESSAGES);
    expect(coreApi.t).toBe(t);
    expect(coreApi.MESSAGE_KEYS).toBe(MESSAGE_KEYS);
  });

  it('makes a missing key or locale a type error', () => {
    const missingKey = (): string => {
      // @ts-expect-error - 'workspace.missing' is not a member of MessageKey.
      return t('workspace.missing', 'en');
    };
    const incompleteCatalog = (): MessageCatalog => {
      // @ts-expect-error - a catalog must define every MessageKey.
      return { 'workspace.create': 'New workspace' };
    };
    const incompleteLocales = (): MessageCatalogs => {
      // @ts-expect-error - every Locale must have a catalog.
      return { en: EN_MESSAGES };
    };
    const localeSwitch = (locale: Locale): string => {
      switch (locale) {
        case 'en':
          return t('chat.send', locale);
        case 'test':
          return t('chat.send', locale);
      }
    };

    expect(missingKey).toBeTypeOf('function');
    expect(incompleteCatalog).toBeTypeOf('function');
    expect(incompleteLocales).toBeTypeOf('function');
    expect(localeSwitch('en')).toBe(EN_MESSAGES['chat.send']);
    expect(localeSwitch('test')).toBe(TEST_MESSAGES['chat.send']);
  });
});
