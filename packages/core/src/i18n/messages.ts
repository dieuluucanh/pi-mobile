/**
 * F1 message catalog: every user-visible shell string is externalized here.
 *
 * Keys are one closed, ordered union (`MessageKey`). A catalog is a mapped
 * record over that union, so a missing key is a compile-time error rather
 * than an `undefined` at runtime. `t(key, locale)` accepts any locale tag and
 * falls back to English explicitly for one that is not supported.
 *
 * Pure and I/O-free: no platform APIs, no locale database, no clock.
 */

/** Locale rendered when the caller asks for nothing or an unknown tag. */
export const DEFAULT_LOCALE = 'en' as const;

/** Every locale this package ships, in stable order. */
export const SUPPORTED_LOCALES = ['en', 'test'] as const;

/** One shipped locale. */
export type Locale = (typeof SUPPORTED_LOCALES)[number];

/**
 * The closed message-key union, grouped by F1 UI area:
 * common, workspace, session, chat, vault, use case and errors.
 */
export const MESSAGE_KEYS = [
  // common
  'common.cancel',
  'common.confirm',
  'common.delete',
  'common.save',
  'common.retry',
  // workspace
  'workspace.create',
  'workspace.defaultName',
  'workspace.empty',
  'workspace.nameLabel',
  'workspace.nameRequired',
  'workspace.select',
  'workspace.rename',
  'workspace.delete',
  'workspace.deleteConfirm',
  'workspace.useCaseLabel',
  'workspace.thinkingLabel',
  'workspace.memoryScopeLabel',
  'workspace.systemPromptLabel',
  'workspace.agentsMdLabel',
  'workspace.notesLabel',
  'workspace.saved',
  'workspace.deleted',
  // session
  'session.create',
  'session.empty',
  'session.untitled',
  'session.titleLabel',
  'session.rename',
  'session.archive',
  'session.unarchive',
  'session.archivedBadge',
  'session.delete',
  'session.deleteConfirm',
  'session.listLabel',
  'session.updatedAt',
  // chat
  'chat.empty',
  'chat.inputLabel',
  'chat.placeholder',
  'chat.send',
  'chat.userRole',
  'chat.noProviderNotice',
  'chat.activeUseCaseLabel',
  'chat.messageSent',
  'chat.originLabel',
  'chat.stop',
  'chat.retry',
  'chat.streaming',
  'chat.partial',
  'chat.retryUnavailable',
  'chat.stopped',
  'chat.noModelNotice',
  'chat.errorEndpointDenied',
  'chat.errorPeerUnverifiable',
  'chat.errorRedirectRefused',
  'chat.errorMixedContent',
  'chat.errorPlatformBlocked',
  'chat.errorTimeout',
  'chat.errorHttpStatus',
  'chat.errorMalformedStream',
  'chat.errorResponseTooLarge',
  'chat.errorNetwork',
  'chat.errorMissingSecret',
  'chat.errorUnsupportedProtocol',
  'chat.errorStreamingUnsupported',
  // vault
  'vault.createTitle',
  'vault.unlockTitle',
  'vault.passphraseLabel',
  'vault.confirmPassphraseLabel',
  'vault.create',
  'vault.unlock',
  'vault.locked',
  'vault.unavailable',
  'vault.wrongPassphrase',
  'vault.passphraseMismatch',
  'vault.passphraseTooShort',
  'vault.reset',
  'vault.resetConfirm',
  'vault.secureKeyMissing',
  // use case
  'useCase.general',
  'useCase.researcher',
  'useCase.personalAssistant',
  'useCase.custom',
  'useCase.activeLabel',
  'useCase.selectLabel',
  'useCase.unknown',
  // providers
  'providers.title',
  'providers.open',
  'providers.back',
  'providers.empty',
  'providers.selectProvider',
  'providers.create',
  'providers.edit',
  'providers.saved',
  'providers.deleted',
  'providers.delete',
  'providers.deleteConfirm',
  'providers.nameLabel',
  'providers.idLabel',
  'providers.protocolLabel',
  'providers.endpointLabel',
  'providers.endpointInvalid',
  'providers.endpointOrigin',
  'providers.endpointDenied',
  'providers.allowLan',
  'providers.lanWarning',
  'providers.secretLabel',
  'providers.secretSessionOnly',
  'providers.secretSaveEncrypted',
  'providers.secretStored',
  'providers.secretReplace',
  'providers.secretRemove',
  'providers.secretSessionHint',
  'providers.secretEncryptedHint',
  'providers.modelsTitle',
  'providers.modelsEmpty',
  'providers.modelCreate',
  'providers.modelEdit',
  'providers.modelSelect',
  'providers.modelIdLabel',
  'providers.modelNameLabel',
  'providers.modelContextLabel',
  'providers.modelOutputLabel',
  'providers.modelInputLabel',
  'providers.modelSaved',
  'providers.modelDeleted',
  'providers.modelDelete',
  'providers.modelDeleteConfirm',
  'providers.modelCapabilityUnknown',
  'providers.capabilitySourceLabel',
  'providers.capabilityUser',
  'providers.capabilityProbed',
  'providers.capabilityDeclared',
  'providers.capabilityHint',
  'providers.test',
  'providers.testing',
  'providers.probe',
  'providers.probing',
  'providers.abort',
  'providers.testPassed',
  'providers.testFailed',
  'providers.probePassed',
  'providers.probeFailed',
  'providers.probeRequiresTest',
  'providers.resultOrigin',
  'providers.resultModel',
  'providers.resultLatency',
  'providers.resultStatus',
  'providers.resultError',
  'providers.resultUpdatedModels',
  'providers.modelRequired',
  'providers.secretRequired',
  'providers.idRequired',
  'providers.numberInvalid',
  'providers.exportTitle',
  'providers.exportHint',
  'providers.export',
  'providers.exportDownload',
  'providers.exportFailed',
  // model picker and thinking settings
  'picker.modelLabel',
  'picker.inputGated',
  'picker.thinkingTitle',
  'picker.thinkingEnabled',
  'picker.thinkingLevel',
  'picker.thinkingUnavailable',
  'picker.saved',
  'thinking.level.minimal',
  'thinking.level.low',
  'thinking.level.medium',
  'thinking.level.high',
  // errors
  'error.generic',
  'error.conflict',
  'error.notFound',
  'error.unsupportedSchemaVersion',
  'error.vaultLocked',
  'error.wrongPassphrase',
  'error.recordAuthenticationFailed',
  'error.vaultCorrupted',
  'error.vaultUnavailable',
  'error.storageUnavailable',
] as const;

/** One member of the closed key union. */
export type MessageKey = (typeof MESSAGE_KEYS)[number];

/** A complete catalog: the mapped type makes every key mandatory. */
export type MessageCatalog = { readonly [K in MessageKey]: string };

/** One complete catalog per shipped locale. */
export type MessageCatalogs = { readonly [L in Locale]: MessageCatalog };

/** English copy, the product default. */
export const EN_MESSAGES: MessageCatalog = Object.freeze({
  // common
  'common.cancel': 'Cancel',
  'common.confirm': 'Confirm',
  'common.delete': 'Delete',
  'common.save': 'Save',
  'common.retry': 'Try again',
  // workspace
  'workspace.create': 'New workspace',
  'workspace.defaultName': 'Untitled workspace',
  'workspace.empty': 'No workspaces yet.',
  'workspace.nameLabel': 'Workspace name',
  'workspace.nameRequired': 'Enter a workspace name.',
  'workspace.select': 'Select workspace',
  'workspace.rename': 'Rename workspace',
  'workspace.delete': 'Delete workspace',
  'workspace.deleteConfirm':
    'Delete this workspace and all of its sessions? This cannot be undone.',
  'workspace.useCaseLabel': 'Use case',
  'workspace.thinkingLabel': 'Thinking',
  'workspace.memoryScopeLabel': 'Memory scope',
  'workspace.systemPromptLabel': 'System prompt',
  'workspace.agentsMdLabel': 'AGENTS.md',
  'workspace.notesLabel': 'Notes',
  'workspace.saved': 'Workspace saved.',
  'workspace.deleted': 'Workspace deleted.',
  // session
  'session.create': 'New session',
  'session.empty': 'No sessions yet.',
  'session.untitled': 'Untitled session',
  'session.titleLabel': 'Session title',
  'session.rename': 'Rename session',
  'session.archive': 'Archive session',
  'session.unarchive': 'Unarchive session',
  'session.archivedBadge': 'Archived',
  'session.delete': 'Delete session',
  'session.deleteConfirm': 'Delete this session? This cannot be undone.',
  'session.listLabel': 'Sessions',
  'session.updatedAt': 'Last updated',
  // chat
  'chat.empty': 'Start the conversation by sending a message.',
  'chat.inputLabel': 'Message',
  'chat.placeholder': 'Write a message...',
  'chat.send': 'Send',
  'chat.userRole': 'You',
  'chat.noProviderNotice': 'No provider is configured, so the assistant cannot reply yet.',
  'chat.activeUseCaseLabel': 'Active use case',
  'chat.messageSent': 'Message sent.',
  'chat.originLabel': 'Sending to',
  'chat.stop': 'Stop',
  'chat.retry': 'Retry',
  'chat.streaming': 'The assistant is responding...',
  'chat.partial': 'The reply was interrupted. Only part of it was saved.',
  'chat.retryUnavailable': 'Retry is unavailable because part of the reply was saved.',
  'chat.stopped': 'Stopped.',
  'chat.noModelNotice': 'Add a model in Providers before sending a message.',
  'chat.errorEndpointDenied': 'This endpoint is not allowed.',
  'chat.errorPeerUnverifiable': 'The provider could not be verified on this device.',
  'chat.errorRedirectRefused': 'The provider redirected the request, which is refused.',
  'chat.errorMixedContent': 'A secure page cannot send to a plaintext endpoint.',
  'chat.errorPlatformBlocked': 'This device blocked the connection.',
  'chat.errorTimeout': 'The request timed out.',
  'chat.errorHttpStatus': 'The provider returned an HTTP error.',
  'chat.errorMalformedStream': 'The provider stream was malformed.',
  'chat.errorResponseTooLarge': 'The reply exceeded the allowed size.',
  'chat.errorNetwork': 'The network request failed.',
  'chat.errorMissingSecret': 'The provider key is missing.',
  'chat.errorUnsupportedProtocol': 'This provider protocol is not supported.',
  'chat.errorStreamingUnsupported': 'Streaming is not supported on this device.',
  // vault
  'vault.createTitle': 'Create your vault',
  'vault.unlockTitle': 'Unlock your vault',
  'vault.passphraseLabel': 'Passphrase',
  'vault.confirmPassphraseLabel': 'Confirm passphrase',
  'vault.create': 'Create vault',
  'vault.unlock': 'Unlock',
  'vault.locked': 'The vault is locked.',
  'vault.unavailable': 'The vault is unavailable on this device.',
  'vault.wrongPassphrase': 'That passphrase is not correct.',
  'vault.passphraseMismatch': 'The passphrases do not match.',
  'vault.passphraseTooShort': 'Use at least 12 characters.',
  'vault.reset': 'Reset vault',
  'vault.resetConfirm': 'Reset the vault and delete every protected record? This cannot be undone.',
  'vault.secureKeyMissing':
    'The secure key for this vault is missing. Reset the vault to continue.',
  // use case
  'useCase.general': 'General',
  'useCase.researcher': 'Researcher',
  'useCase.personalAssistant': 'Personal assistant',
  'useCase.custom': 'Custom',
  'useCase.activeLabel': 'Active',
  'useCase.selectLabel': 'Choose a use case',
  'useCase.unknown': 'Unknown use case',
  // providers
  'providers.title': 'Providers',
  'providers.open': 'Providers',
  'providers.back': 'Back to workspaces',
  'providers.empty': 'No providers yet.',
  'providers.selectProvider': 'Select provider',
  'providers.create': 'New provider',
  'providers.edit': 'Edit provider',
  'providers.saved': 'Provider saved.',
  'providers.deleted': 'Provider deleted.',
  'providers.delete': 'Delete provider',
  'providers.deleteConfirm':
    'Delete this provider, its models and its stored keys? This cannot be undone.',
  'providers.nameLabel': 'Provider name',
  'providers.idLabel': 'Provider id',
  'providers.protocolLabel': 'Protocol',
  'providers.endpointLabel': 'Endpoint URL',
  'providers.endpointInvalid': 'Enter a valid absolute http(s) URL.',
  'providers.endpointOrigin': 'Origin',
  'providers.endpointDenied': 'This endpoint is not allowed.',
  'providers.allowLan': 'Allow plain HTTP on the local network',
  'providers.lanWarning':
    'Plain HTTP sends your key unencrypted over the local network. Only allow it for an endpoint you trust.',
  'providers.secretLabel': 'API key',
  'providers.secretSessionOnly': 'Keep for this session only',
  'providers.secretSaveEncrypted': 'Save encrypted in the vault',
  'providers.secretStored': 'A key is configured. It is never displayed.',
  'providers.secretReplace': 'Replace key',
  'providers.secretRemove': 'Remove key',
  'providers.secretSessionHint': 'Kept in memory; it disappears when the app closes.',
  'providers.secretEncryptedHint': 'Stored encrypted in the vault.',
  'providers.modelsTitle': 'Models',
  'providers.modelsEmpty': 'No models for this provider.',
  'providers.modelCreate': 'New model',
  'providers.modelEdit': 'Edit model',
  'providers.modelSelect': 'Select model',
  'providers.modelIdLabel': 'Model id',
  'providers.modelNameLabel': 'Model name',
  'providers.modelContextLabel': 'Context window',
  'providers.modelOutputLabel': 'Max output tokens',
  'providers.modelInputLabel': 'Input types',
  'providers.modelSaved': 'Model saved.',
  'providers.modelDeleted': 'Model deleted.',
  'providers.modelDelete': 'Delete model',
  'providers.modelDeleteConfirm': 'Delete this model? This cannot be undone.',
  'providers.modelCapabilityUnknown': 'Unknown. Probe the endpoint to discover it.',
  'providers.capabilitySourceLabel': 'Capability source',
  'providers.capabilityUser': 'User',
  'providers.capabilityProbed': 'Probed',
  'providers.capabilityDeclared': 'Declared',
  'providers.capabilityHint':
    'Declared values are not verified. Probe the endpoint to refresh them.',
  'picker.modelLabel': 'Model',
  'picker.inputGated': 'Only text input is available in this shell.',
  'picker.thinkingTitle': 'Thinking',
  'picker.thinkingEnabled': 'Enable thinking',
  'picker.thinkingLevel': 'Thinking level',
  'picker.thinkingUnavailable': 'This model declares no thinking levels.',
  'picker.saved': 'Model selection saved.',
  'thinking.level.minimal': 'Minimal',
  'thinking.level.low': 'Low',
  'thinking.level.medium': 'Medium',
  'thinking.level.high': 'High',
  'providers.test': 'Test',
  'providers.testing': 'Testing...',
  'providers.probe': 'Probe',
  'providers.probing': 'Probing...',
  'providers.abort': 'Stop',
  'providers.testPassed': 'Test passed.',
  'providers.testFailed': 'Test failed.',
  'providers.probePassed': 'Probe finished.',
  'providers.probeFailed': 'Probe failed.',
  'providers.probeRequiresTest': 'Run a successful Test before probing.',
  'providers.resultOrigin': 'Origin',
  'providers.resultModel': 'Model',
  'providers.resultLatency': 'Latency',
  'providers.resultStatus': 'Status',
  'providers.resultError': 'Error',
  'providers.resultUpdatedModels': 'Updated models',
  'providers.modelRequired': 'Choose a model before testing.',
  'providers.secretRequired': 'Add an API key before testing.',
  'providers.idRequired': 'Enter an id.',
  'providers.numberInvalid': 'Enter a positive whole number.',
  'providers.exportTitle': 'Export configuration',
  'providers.exportHint':
    'The default config.json holds provider and model settings, never a secret value.',
  'providers.export': 'Export config.json',
  'providers.exportDownload': 'Download config.json',
  'providers.exportFailed': 'The catalog could not be exported safely.',
  // errors
  'error.generic': 'Something went wrong. Try again.',
  'error.conflict': 'This item changed elsewhere. Reload and try again.',
  'error.notFound': 'The requested item no longer exists.',
  'error.unsupportedSchemaVersion':
    'This data was written by a newer version and cannot be opened.',
  'error.vaultLocked': 'Unlock the vault first.',
  'error.wrongPassphrase': 'That passphrase is not correct.',
  'error.recordAuthenticationFailed': 'A stored record could not be verified.',
  'error.vaultCorrupted': 'The vault data is damaged.',
  'error.vaultUnavailable': 'The vault is unavailable on this device.',
  'error.storageUnavailable': 'Local storage is unavailable.',
});

/** Prefix every value of the deterministic test locale carries. */
export const TEST_LOCALE_PREFIX = 'test:';

/**
 * Deterministic test locale: each value is the fixed prefix plus its own key,
 * so a shell test can assert exactly which key was rendered.
 */
export const TEST_MESSAGES: MessageCatalog = Object.freeze(
  Object.fromEntries(
    MESSAGE_KEYS.map((key) => [key, `${TEST_LOCALE_PREFIX}${key}`] as const),
  ) as Record<MessageKey, string>,
);

/** Every shipped catalog, indexed by locale. */
export const MESSAGE_CATALOGS: MessageCatalogs = Object.freeze({
  en: EN_MESSAGES,
  test: TEST_MESSAGES,
});

/** Whether a tag names a shipped locale. */
export function isLocale(value: string): value is Locale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * Narrow an arbitrary locale tag to a shipped locale. An unknown (or absent)
 * tag resolves to English explicitly; nothing is guessed from its prefix.
 */
export function resolveLocale(locale: string | undefined): Locale {
  return locale !== undefined && isLocale(locale) ? locale : DEFAULT_LOCALE;
}

/**
 * Render one key in one locale. `key` is the closed union, so a missing key is
 * a compile-time error; an unknown locale tag falls back to English.
 */
export function t(key: MessageKey, locale: string = DEFAULT_LOCALE): string {
  return MESSAGE_CATALOGS[resolveLocale(locale)][key];
}
