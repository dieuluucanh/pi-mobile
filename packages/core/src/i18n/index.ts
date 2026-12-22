/**
 * F1 i18n surface: the closed typed message keys, the English and
 * deterministic test catalogs, and the locale-aware renderer.
 *
 * Shells import from here (and from the package root) instead of
 * hard-coding user-visible strings.
 */
export {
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
  type MessageKey,
} from './messages.js';
