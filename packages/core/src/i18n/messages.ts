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

  'common.close',

  // persistent chat shell (task 3.2)

  'shell.settings',

  'shell.searchChats',

  'shell.searchUnavailable',

  'shell.openMenu',

  'shell.closeMenu',

  'shell.hideRail',

  'shell.showRail',

  'shell.workspaces',

  'shell.appearance',

  'shell.appearanceSystem',

  'shell.importsExportsPending',

  'shell.navLabel',

  // production PWA shell update prompt (plan step 26)

  'pwa.updateReady',

  'pwa.updateReload',

  // local chat search (task 3.3)

  'search.localOnly',

  'search.notSearched',

  'search.noResults',

  'search.searching',

  'search.queryLabel',

  'search.run',

  'search.cancel',

  'search.scopeLabel',

  'search.scopeCurrentOption',

  'search.scopeAllOption',

  'search.scopeThisWorkspace',

  'search.scopeAllWorkspaces',

  'search.archivedIncluded',

  'search.archivedExcluded',

  'search.includeArchived',

  'search.matchTitle',

  'search.matchBody',

  'search.matchArchiveState',

  'search.matchDeletedRecoverable',

  'search.partial',

  'search.truncated',

  'search.notFullySearched',

  'search.refusedTooLong',

  'search.refusedControlCharacters',

  'search.refusedEmpty',

  'search.openResult',

  'search.incognitoBlocked',

  'search.resultsLabel',

  'search.resultLimitLabel',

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

  'workspace.allowGlobalMemoryLabel',

  'workspace.allowGlobalMemoryHint',

  'workspace.systemPromptLabel',

  'workspace.agentsMdLabel',

  'workspace.notesLabel',

  'workspace.saved',

  'workspace.deleted',

  // projects inside a workspace (plan step 12)

  'project.create',

  'project.created',

  'project.nameLabel',

  'project.nameRequired',

  'project.select',

  'project.listLabel',

  'project.archivedGroup',

  'project.activeBadge',

  'project.archivedBadge',

  'project.rename',

  'project.archive',

  'project.restore',

  'project.delete',

  'project.deleteConfirmEmpty',

  'project.deleteConfirmWithChats',

  'project.deleteScopeMove',

  'project.deleteScopeDelete',

  'project.chatCount',

  'project.moveChatsTo',

  'project.chooseDestination',

  'project.moveAndDelete',

  'project.deleteWithChats',

  'project.moveSession',

  'project.moveSessionAction',

  'project.sessionMoveHint',

  'project.moveSessionSaved',

  'project.saved',

  'project.deleted',

  'project.archivedCannotSelect',

  'project.lastProject',

  'project.destinationRequired',

  'project.destinationInvalid',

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

  'chat.replyNotSaved',

  'chat.saveReply',

  'chat.retryUnavailable',

  'chat.stopped',

  'chat.noModelNotice',

  'chat.errorEndpointDenied',

  'chat.reconnectNotice',

  'chat.destinationBlockedNotice',

  'chat.lanConsentNotice',

  'chat.catalogReadFailed',

  'chat.errorPeerUnverifiable',

  'chat.errorRedirectRefused',

  'chat.errorMixedContent',

  'chat.errorPlatformBlocked',

  'chat.errorTimeout',

  'chat.errorHttpStatus',

  'chat.errorMalformedStream',

  'chat.errorResponseTooLarge',

  'chat.errorRequestTooLarge',

  'chat.errorInvalidRequest',

  'chat.errorNetwork',

  'chat.errorMissingSecret',

  'chat.errorUnsupportedProtocol',

  'chat.errorStreamingUnsupported',

  'chat.reconnect',

  'chat.disconnectedNotice',

  'chat.credentialPendingNotice',

  'chat.credentialFailedNotice',

  'chat.destinationChangeTitle',

  'chat.destinationChangeNotice',

  'chat.destinationChangeFrom',

  'chat.destinationChangeTo',

  'chat.destinationChangeHistory',

  'chat.destinationChangeFiles',

  'chat.destinationChangeMemory',

  'chat.destinationChangeNone',

  'chat.destinationChangeIncluded',

  'chat.destinationChangeOff',

  'chat.destinationChangeConfirm',

  'chat.destinationChangeCancel',

  'chat.incognito',

  'chat.incognitoNew',

  'chat.incognitoEnded',

  'chat.incognitoHint',

  'chat.incognitoExit',

  'chat.incognitoDiscardConfirm',

  'chat.memoryIncluded',

  'chat.memoryOff',

  'chat.memoryTruncated',

  'chat.jumpToLatest',

  'chat.copyCode',

  'chat.codeCopied',

  'chat.copyFailed',

  // attachments (plan step 19 / ADR 0009)

  'attachments.add',

  'attachments.dropHint',

  'attachments.selected',

  'attachments.validating',

  'attachments.ready',

  'attachments.rejected',

  'attachments.sent',

  'attachments.retained',

  'attachments.removed',

  'attachments.remove',

  'attachments.include',

  'attachments.included',

  'attachments.excluded',

  'attachments.destination',

  'attachments.metadataNotRemoved',

  'attachments.metadataRemoved',

  'attachments.metadataOption',

  'attachments.previewImageAlt',

  'attachments.previewUnavailable',

  'attachments.unsupported',

  'attachments.tooMany',

  'attachments.tooLarge',

  'attachments.totalTooLarge',

  'attachments.encodedTooLarge',

  'attachments.contextTooLarge',

  'attachments.noSpace',

  'attachments.modelUnsupported',

  'attachments.readFailed',

  'attachments.missing',

  'attachments.badSignature',

  'attachments.mimeMismatch',

  'attachments.extensionMismatch',

  'attachments.badDimensions',

  'attachments.empty',

  'attachments.incognitoTransient',

  'attachments.nativeUnavailable',

  'attachments.noUploads',

  'attachments.changeModel',

  'attachments.changeModelHint',

  'attachments.protocolUnsupported',

  'attachments.invalidReference',

  'attachments.contentMismatch',

  'attachments.historicalTitle',

  'attachments.blocked',

  'chat.resendFilesTitle',

  'chat.resendFilesNotice',

  'chat.resendFilesList',

  'chat.resendDestination',

  'chat.resendCost',

  'chat.resendConfirm',

  'chat.resendCancel',

  // memory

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

  // privacy, support and recovery

  'privacy.title',

  'privacy.open',

  'privacy.localOnly',

  'support.title',

  'support.preview',

  'support.export',

  'support.clean',

  'support.failed',

  'support.saveHint',

  'support.saved',

  'support.cancelled',

  'support.conflict',

  'support.folderUnavailable',

  'support.writeFailed',

  // preview-first import/export and workspace archives (plan step 21)

  'transfer.title',

  'transfer.open',

  'transfer.importSection',

  'transfer.exportSection',

  'transfer.fileLabel',

  'transfer.formatLabel',

  'transfer.formatAuto',

  'transfer.formatWorkspace',

  'transfer.formatSession',

  'transfer.formatModels',

  'transfer.formatModelProfile',

  'transfer.formatPrompt',

  'transfer.formatProfile',

  'transfer.targetWorkspace',

  'transfer.targetProject',

  'transfer.conflictPolicy',

  'transfer.conflictReject',

  'transfer.conflictNewIds',

  'transfer.conflictReplace',

  'transfer.includeAttachments',

  'transfer.includeAttachmentsHint',

  'transfer.importPreview',

  'transfer.importConfirm',

  'transfer.exportWorkspace',

  'transfer.exportPreview',

  'transfer.exportConfirm',

  'transfer.consentLabel',

  'transfer.previewTitle',

  'transfer.noWrites',

  'transfer.conflictsTitle',

  'transfer.warningsTitle',

  'transfer.filesTitle',

  'transfer.secretsNone',

  'transfer.secretsRefs',

  'transfer.leavesEncryption',

  'transfer.scanClean',

  'transfer.imported',

  'transfer.exported',

  'transfer.failed',

  'transfer.selectFile',

  'transfer.saveHint',

  'transfer.saveWorkspace',

  'transfer.saved',

  'transfer.cancelled',

  'transfer.conflict',

  'transfer.folderUnavailable',

  'transfer.writeFailed',

  'transfer.nativeImportUnavailable',

  'vault.lock',

  'vault.lockHint',

  'vault.clearLocalData',

  'vault.clearLocalDataConfirm',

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

  // boot, temporary chat and protected-history disclosure (plan step 11)

  'boot.savedInBrowser',

  'boot.temporary',

  'boot.temporaryTitle',

  'boot.temporaryWarning',

  'boot.temporaryOpen',

  'boot.temporaryNotice',

  'boot.protectedHint',

  'boot.protectedTemporary',

  'boot.historyLockedTitle',

  'boot.unlockHistory',

  'boot.recoveryTitle',

  'boot.recoveryHint',

  'boot.deviceLocked',

  'boot.restoredDatabase',

  'boot.projectLabel',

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

  'providers.cleanupFailedSaved',

  'providers.cleanupFailedUnsaved',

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

  'providers.modelThinkingLabel',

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

  'providers.chooseProvider',

  'providers.chooseRequired',

  'providers.manualSetup',

  'providers.stepChoose',

  'providers.stepEndpoint',

  'providers.stepKey',

  'providers.stepModel',

  'providers.stepConnect',

  'providers.connect',

  'providers.connecting',

  'providers.nameRequired',

  'providers.idInvalid',

  'providers.secretPlaceholder',

  'providers.customEndpointHint',

  'providers.paidEndpointHint',

  'providers.presetKindPaid',

  'providers.presetKindCustom',

  'providers.presetKindAdvanced',

  'providers.presetVersion',

  'providers.presetBasePath',

  'providers.presetRequiredHeaders',

  'providers.presetSupportedClients',

  'providers.presetLimits',

  'providers.presetLimitsUnknown',

  'providers.clientsOwnerApprovedUnverified',

  'providers.clientsWeb',

  'providers.clientsNative',

  'providers.routeApprovedWeb',

  'providers.routeApprovedNative',

  'providers.routeCustomWeb',

  'providers.routeCustomNative',

  'providers.disclosureTitle',

  'providers.disclosureBaseUrl',

  'providers.disclosureDestination',

  'providers.disclosureMaskedKey',

  'providers.disclosureKeyLifetime',

  'providers.disclosureTestCost',

  'providers.disclosureTestCostValue',

  'providers.disclosureNextAction',

  'providers.nextActionChoose',

  'providers.nextActionConfirmEndpoint',

  'providers.nextActionEnterKey',

  'providers.nextActionSelectModel',

  'providers.nextActionConnect',

  'providers.disconnected',

  'providers.reconnect',

  'providers.reconnectHint',

  // model discovery (plan step 16)

  'providers.listModels',

  'providers.listing',

  'providers.listCancel',

  'providers.listTitle',

  'providers.listManualHint',

  'providers.listEmpty',

  'providers.listLoaded',

  'providers.listTruncated',

  'providers.listDuplicates',

  'providers.listInvalid',

  'providers.listAuthFailed',

  'providers.listRateLimited',

  'providers.listUnavailable',

  'providers.listFailed',

  'providers.listTimeout',

  'providers.listTooLarge',

  'providers.listDenied',

  'providers.listCancelled',

  'providers.listUnknownLimits',

  'providers.listWireId',

  'providers.listInternalId',

  'providers.capabilityUnknown',

  // model picker and thinking settings

  'picker.modelLabel',

  'picker.inputGated',

  'picker.thinkingTitle',

  'picker.thinkingEnabled',

  'picker.thinkingLevel',

  'picker.thinkingUnavailable',

  'picker.thinkingProviderDefault',

  'picker.thinkingOff',

  'picker.thinkingResetNotice',

  'picker.saved',

  'thinking.level.minimal',

  'thinking.level.low',

  'thinking.level.medium',

  'thinking.level.high',

  'thinking.level.xhigh',

  'thinking.level.max',

  'thinking.level.off',

  'thinking.level.native',

  // provider-hosted web search (plan step 23 / ADR 0010)

  'webSearch.control',

  'webSearch.consentTitle',

  'webSearch.consentIntro',

  'webSearch.providerLabel',

  'webSearch.downstreamLabel',

  'webSearch.dataSentLabel',

  'webSearch.costLabel',

  'webSearch.retentionLabel',

  'webSearch.scopeLabel',

  'webSearch.boundsLabel',

  'webSearch.boundsValue',

  'webSearch.confirm',

  'webSearch.cancel',

  'webSearch.incognitoDisabled',

  'webSearch.unsupported',

  'webSearch.queryTooLong',

  'webSearch.permissionCleared',

  'webSearch.permissionExpired',

  'webSearch.enabledForTurn',

  'webSearch.searching',

  'webSearch.stopped',

  'webSearch.noSources',

  'webSearch.unavailable',

  'webSearch.sourcesLabel',

  'webSearch.auditFailed',

  'webSearch.costBasis',

  'webSearch.noStream',
  'webSearch.citationsLabel',
  'webSearch.inlineReferences',
  'webSearch.sourceRef',
  'webSearch.retrievedLabel',
  'webSearch.attributionLabel',
  'webSearch.notProvided',
  'webSearch.exportPreview',
  'webSearch.exportDownload',
  'webSearch.exportShare',
  'webSearch.exportFailed',
  'webSearch.auditSection',
  'webSearch.auditIntro',
  'webSearch.auditLoad',
  'webSearch.auditEmpty',
  'webSearch.auditWorkspace',
  'webSearch.auditSession',
  'webSearch.auditAllSessions',
  'webSearch.auditTurnRef',
  'webSearch.auditSessionRef',
  'webSearch.auditProvider',
  'webSearch.auditTool',
  'webSearch.auditTimestamp',
  'webSearch.auditOutcome',
  'webSearch.auditCounts',
  'webSearch.auditCost',
  'webSearch.auditError',
  'webSearch.auditUnavailable',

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

  'common.close': 'Close',

  // persistent chat shell

  'shell.settings': 'Settings',

  'shell.searchChats': 'Search chats',

  'shell.searchUnavailable': 'Local chat search is not available yet. Nothing was searched.',

  'shell.openMenu': 'Open menu',

  'shell.closeMenu': 'Close menu',

  'shell.hideRail': 'Hide chat list',

  'shell.showRail': 'Show chat list',

  'shell.workspaces': 'Workspaces',

  'shell.appearance': 'Appearance',

  'shell.appearanceSystem': 'The app follows your system light or dark theme.',

  'shell.importsExportsPending':
    'Import and export are not available yet. Nothing has been exported.',

  'shell.navLabel': 'Chats',

  // production PWA shell update prompt (shown only after streams settle)

  'pwa.updateReady': 'A new version is ready.',

  'pwa.updateReload': 'Reload to update',

  // local chat search — always spelled "local", never implying the network

  'search.localOnly':
    'Local search on this device only. This never contacts a provider and is not a web search.',

  'search.notSearched': 'Nothing has been searched yet. Enter a query to search saved chats.',

  'search.noResults': 'No saved chats matched on this device. Nothing was searched online.',

  'search.searching': 'Searching saved chats on this device…',

  'search.queryLabel': 'Search query',

  'search.run': 'Search',

  'search.cancel': 'Cancel search',

  'search.scopeLabel': 'Scope',

  'search.scopeCurrentOption': 'This workspace',

  'search.scopeAllOption': 'All workspaces',

  'search.scopeThisWorkspace': 'Scope: this workspace only.',

  'search.scopeAllWorkspaces': 'Scope: all workspaces on this device.',

  'search.archivedIncluded': 'Archived chats are included.',

  'search.archivedExcluded': 'Archived chats are excluded.',

  'search.includeArchived': 'Include archived chats',

  'search.matchTitle': 'Title match',

  'search.matchBody': 'Message match',

  'search.matchArchiveState': 'Archived-state match',

  'search.matchDeletedRecoverable': 'Deleted chat (recoverable)',

  'search.partial': 'Not every chat could be scanned. Results may be incomplete.',

  'search.truncated': 'More chats matched than shown. Narrow the query for fewer matches.',

  'search.notFullySearched': 'A workspace in scope could not be read. The search was not complete.',

  'search.refusedTooLong': 'That query is too long. Shorten it and search again.',

  'search.refusedControlCharacters':
    'That query contains control characters, so it was refused. Nothing was searched.',

  'search.refusedEmpty': 'Enter a query first. Nothing was searched.',

  'search.openResult': 'Open chat',

  'search.incognitoBlocked':
    'Exit the incognito chat first. No saved chat was opened and nothing was written.',

  'search.resultsLabel': 'Matching chats',

  'search.resultLimitLabel': 'Result limit',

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

  'workspace.allowGlobalMemoryLabel': 'Allow global memory',

  'workspace.allowGlobalMemoryHint':
    'Global memories from other workspaces are only included when you explicitly ask for them.',

  'workspace.systemPromptLabel': 'System prompt',

  'workspace.agentsMdLabel': 'AGENTS.md',

  'workspace.notesLabel': 'Notes',

  'workspace.saved': 'Workspace saved.',

  'workspace.deleted': 'Workspace deleted.',

  // projects inside a workspace

  'project.create': 'New project',

  'project.created': 'Project created.',

  'project.nameLabel': 'Project name',

  'project.nameRequired': 'Enter a project name.',

  'project.select': 'Select project',

  'project.listLabel': 'Projects',

  'project.archivedGroup': 'Archived projects',

  'project.activeBadge': 'Active',

  'project.archivedBadge': 'Archived',

  'project.rename': 'Rename project',

  'project.archive': 'Archive project',

  'project.restore': 'Restore project',

  'project.delete': 'Delete project',

  'project.deleteConfirmEmpty': 'Delete this empty project? This cannot be undone.',

  'project.deleteConfirmWithChats':
    'This project contains chats. Choose a destination project or explicitly delete them.',

  'project.deleteScopeMove':
    'Chats move to the chosen project unchanged; the project itself is deleted. Other projects and workspaces are not changed.',

  'project.deleteScopeDelete':
    'The project and every chat inside it are deleted. Other projects, workspaces and memory are not changed.',

  'project.chatCount': 'Chats in this project',

  'project.moveChatsTo': 'Move chats to',

  'project.chooseDestination': 'Choose a destination project',

  'project.moveAndDelete': 'Move chats and delete project',

  'project.deleteWithChats': 'Delete project and its chats',

  'project.moveSession': 'Move chat to project',

  'project.moveSessionAction': 'Move',

  'project.sessionMoveHint':
    'The chat ID, prompt snapshot, payload and attachment references move with the chat; its Pi payload is not rewritten.',

  'project.moveSessionSaved': 'Chat moved to another project.',

  'project.saved': 'Project saved.',

  'project.deleted': 'Project deleted.',

  'project.archivedCannotSelect':
    'Restore this project before selecting it or moving chats into it.',

  'project.lastProject': 'At least one unarchived project must remain in the workspace.',

  'project.destinationRequired':
    'Choose a destination project or explicitly delete the contained chats.',

  'project.destinationInvalid': 'Choose a valid, unarchived project in this workspace.',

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

  'chat.replyNotSaved':
    'The reply arrived but could not be saved. It is kept here; Save reply stores it without asking the provider again.',

  'chat.saveReply': 'Save reply',

  'chat.retryUnavailable': 'Retry is unavailable because part of the reply was saved.',

  'chat.stopped': 'Stopped.',

  'chat.noModelNotice': 'Add a model in Providers before sending a message.',

  'chat.errorEndpointDenied': 'This endpoint is not allowed.',

  'chat.reconnectNotice':
    'The saved provider or model is no longer available. Reconnect it in Providers before sending.',

  'chat.reconnect': 'Reconnect',

  'chat.disconnectedNotice':
    'Disconnected: the saved provider key is missing or its session expired. Reconnect in Providers; your project and draft are kept.',

  'chat.credentialPendingNotice':
    'Checking the saved provider key. Send stays disabled until it is verified.',

  'chat.credentialFailedNotice':
    'The saved provider key could not be verified. Reconnect in Providers before sending.',

  'chat.destinationChangeTitle': 'Confirm destination change',

  'chat.destinationChangeNotice':
    'This chat has earlier history at another destination. Confirm before sending it to the new destination.',

  'chat.destinationChangeFrom': 'Previous destination',

  'chat.destinationChangeTo': 'New destination',

  'chat.destinationChangeHistory': 'History that would be sent',

  'chat.destinationChangeFiles': 'Files that would be sent',

  'chat.destinationChangeMemory': 'Memory',

  'chat.destinationChangeNone': 'None',

  'chat.destinationChangeIncluded': 'Included',

  'chat.destinationChangeOff': 'Off',

  'chat.destinationChangeConfirm': 'Send to new destination',

  'chat.destinationChangeCancel': 'Cancel',

  'chat.destinationBlockedNotice':
    'This destination is refused by the endpoint policy. Choose a different provider or edit its endpoint.',

  'chat.lanConsentNotice':
    'This plaintext LAN endpoint needs its own consent. Turn on LAN HTTP for this provider in Providers.',

  'chat.catalogReadFailed':
    'The provider catalog could not be read. Nothing was created or changed; try again.',

  'chat.errorPeerUnverifiable': 'The provider could not be verified on this device.',

  'chat.errorRedirectRefused': 'The provider redirected the request, which is refused.',

  'chat.errorMixedContent': 'A secure page cannot send to a plaintext endpoint.',

  'chat.errorPlatformBlocked': 'This device blocked the connection.',

  'chat.errorTimeout': 'The request timed out.',

  'chat.errorHttpStatus': 'The provider returned an HTTP error.',

  'chat.errorMalformedStream': 'The provider stream was malformed.',

  'chat.errorResponseTooLarge': 'The reply exceeded the allowed size.',

  'chat.errorRequestTooLarge':
    'This request is too large for the selected model. Start a new chat or remove some earlier messages, then try again.',

  'chat.errorInvalidRequest': 'The request contains invalid or unsupported content.',

  'chat.errorNetwork': 'The network request failed.',

  'chat.errorMissingSecret': 'The provider key is missing.',

  'chat.errorUnsupportedProtocol': 'This provider protocol is not supported.',

  'chat.errorStreamingUnsupported': 'Streaming is not supported on this device.',

  'chat.incognito': 'Incognito',

  'chat.incognitoNew': 'New incognito chat',

  'chat.incognitoEnded': 'This incognito chat has ended.',

  'chat.incognitoHint': 'Incognito chats are not saved and never write memory.',

  'chat.incognitoExit': 'Exit incognito',

  'chat.incognitoDiscardConfirm': 'Discard this incognito chat? Its messages cannot be recovered.',

  'chat.memoryIncluded': 'Memory included',

  'chat.memoryOff': 'Memory off',

  'chat.memoryTruncated': 'Some memory context was left out because it is too large.',

  'chat.jumpToLatest': 'Jump to latest',

  'chat.copyCode': 'Copy code',

  'chat.codeCopied': 'Copied',

  'chat.copyFailed': 'Copying failed.',

  // attachments (plan step 19 / ADR 0009)

  'attachments.add': 'Attach files',

  'attachments.dropHint': 'Drop PDF or JPEG files here, paste an image, or choose files.',

  'attachments.selected': 'Selected',

  'attachments.validating': 'Checking file...',

  'attachments.ready': 'Ready',

  'attachments.rejected': 'Rejected',

  'attachments.sent': 'Sent',

  'attachments.retained': 'Retained',

  'attachments.removed': 'Removed',

  'attachments.remove': 'Remove',

  'attachments.include': 'Include in message',

  'attachments.included': 'Included',

  'attachments.excluded': 'Excluded',

  'attachments.destination': 'Destination',

  'attachments.metadataNotRemoved': 'Metadata is not removed.',

  'attachments.metadataRemoved': 'Metadata removed by the platform.',

  'attachments.metadataOption': 'Remove metadata before sending',

  'attachments.previewImageAlt': 'Passive preview of the selected JPEG image',

  'attachments.previewUnavailable': 'No active preview is shown for this file.',

  'attachments.unsupported': 'Only PDF and JPEG files are supported here. Nothing was sent.',

  'attachments.tooMany': 'At most 5 files can be attached to one message.',

  'attachments.tooLarge': 'Each file must be 10 MiB or smaller.',

  'attachments.totalTooLarge': 'Attachments total at most 25 MiB per message.',

  'attachments.encodedTooLarge': 'The encoded request would be too large. Remove a file first.',

  'attachments.contextTooLarge': 'The selected model does not have enough context for these files.',

  'attachments.noSpace': 'There is not enough free space for the encrypted copy.',

  'attachments.modelUnsupported': 'The selected model does not accept this file type.',

  'attachments.readFailed': 'The file could not be read. Choose it again.',

  'attachments.missing': 'The file is no longer available. Choose it again.',

  'attachments.badSignature': 'The file contents do not match its name or type.',

  'attachments.mimeMismatch': 'The declared file type does not match its contents.',

  'attachments.extensionMismatch': 'The file extension does not match its contents.',

  'attachments.badDimensions': 'The image dimensions are invalid or too large.',

  'attachments.empty': 'The file is empty.',

  'attachments.incognitoTransient':
    'Incognito attachments stay in memory only and leave no durable artifact.',

  'attachments.nativeUnavailable':
    'The native document picker is unavailable on this build. Choose a local PDF or JPEG with a supported picker.',

  'attachments.noUploads':
    'Selecting, previewing or removing files never uploads them. Files leave the device only after you press Send.',

  'attachments.changeModel': 'Change model',

  'attachments.changeModelHint': 'Remove this file or change the model.',

  'attachments.protocolUnsupported':
    'This provider protocol cannot carry this file type. Nothing was sent.',

  'attachments.invalidReference':
    'The attachment reference is invalid or from a newer version. Nothing was sent.',

  'attachments.contentMismatch':
    'The file no longer matches its verified metadata. Choose it again.',

  'attachments.historicalTitle': 'Files in this chat',

  'attachments.blocked': 'Blocked',

  'chat.resendFilesTitle': 'Confirm resending files',

  'chat.resendFilesNotice':
    'This request would resend historical files to the selected destination.',

  'chat.resendFilesList': 'Files to resend',

  'chat.resendDestination': 'Destination',

  'chat.resendCost': 'Estimated cost',

  'chat.resendConfirm': 'Confirm and send',

  'chat.resendCancel': 'Cancel',

  // memory

  'memory.title': 'Memory',

  'memory.empty': 'No memories yet.',

  'memory.count': 'Memory items',

  'memory.truncated': 'Some memories were not shown because the list is too large.',

  'memory.unreadable': 'A memory record could not be read.',

  'memory.search': 'Search memory',

  'memory.scope.workspace': 'Workspace',

  'memory.scope.global': 'Global',

  'memory.scope.off': 'Off',

  'memory.pinned': 'Pinned',

  'memory.pin': 'Pin',

  'memory.unpin': 'Unpin',

  'memory.view': 'View',

  'memory.edit': 'Edit',

  'memory.delete': 'Delete memory',

  'memory.deleteConfirm': 'Delete this memory? This cannot be undone.',

  'memory.deleteAllUnpinned': 'Delete all unpinned',

  'memory.deleteAllConfirm':
    'Delete every unpinned memory? Pinned memories are kept. This cannot be undone.',

  'memory.remember': 'Remember this',

  'memory.rememberTitle': 'Remember a memory',

  'memory.rememberPreview': 'Preview',

  'memory.rememberSave': 'Save memory',

  'memory.rememberCancel': 'Cancel',

  'memory.includeGlobal': 'Include global memory',

  'memory.globalDisabled': 'Global memory is not allowed for this workspace.',

  'memory.back': 'Back',

  'memory.snapshotScope':
    'Memory is included in future chat context snapshots. Earlier chat snapshots keep the text they already contain.',

  'memory.snapshotDeleteWarning': 'Deleting source memory does not erase earlier chat snapshots.',

  'memory.retentionHint':
    'Delete all unpinned keeps pinned memories. Export a portable copy before deleting anything you may need later.',

  'memory.previewExport': 'Preview Markdown',

  'memory.exportMarkdown': 'Export Markdown',

  'memory.exportFailed': 'The Markdown export could not be prepared.',

  // privacy, support and recovery

  'privacy.title': 'Privacy & recovery',

  'privacy.open': 'Privacy & recovery',

  'privacy.localOnly':
    'Local data stays on this device. Export memory Markdown for portable copies; support bundles are diagnostics, not a backup. No signup, hosted database or mandatory sync is used.',

  'support.title': 'Redacted support bundle',

  'support.preview': 'Preview support bundle',

  'support.export': 'Export support-bundle.zip',

  'support.clean': 'Preview is clean: only fixed diagnostics and recovery guidance are included.',

  'support.failed': 'The support bundle could not be prepared safely. Nothing was exported.',

  'support.saveHint':
    'Preview the redacted bundle, then choose a folder to save support-bundle.zip. Nothing is written until you confirm.',

  'support.saved': 'support-bundle.zip saved to the folder you chose.',

  'support.cancelled': 'Folder selection cancelled. Nothing was saved.',

  'support.conflict':
    'support-bundle.zip already exists in the chosen folder. Nothing was overwritten; choose another folder or rename it first.',

  'support.folderUnavailable':
    'The folder chooser or chosen folder is unavailable. Nothing was saved.',

  'support.writeFailed':
    'support-bundle.zip could not be saved completely. Any partial file created by this attempt was removed; existing files were left untouched.',

  // preview-first import/export and workspace archives (plan step 21)

  'transfer.title': 'Import & export',

  'transfer.open': 'Import & export',

  'transfer.importSection': 'Import',

  'transfer.exportSection': 'Export workspace archive',

  'transfer.fileLabel': 'Choose a local file',

  'transfer.formatLabel': 'Format',

  'transfer.formatAuto': 'Detect from file',

  'transfer.formatWorkspace': 'Workspace archive (workspace.zip)',

  'transfer.formatSession': 'Pi session (session.jsonl)',

  'transfer.formatModels': 'Pi models (models.json)',

  'transfer.formatModelProfile': 'Model/profile projection (model-profile.json)',

  'transfer.formatPrompt': 'Prompt or profile Markdown (.md/.txt)',

  'transfer.formatProfile': 'Profile record (.json)',

  'transfer.targetWorkspace': 'Target workspace',

  'transfer.targetProject': 'Target project',

  'transfer.conflictPolicy': 'If an ID or field already exists',

  'transfer.conflictReject': 'Refuse conflicting import',

  'transfer.conflictNewIds': 'Import conflicting workspace/session/memory/model IDs with new IDs',

  'transfer.conflictReplace': 'Replace an occupied prompt field',

  'transfer.includeAttachments': 'Include attachment bytes in the archive',

  'transfer.includeAttachmentsHint':
    'Attachments are excluded by default. Including bytes is an explicit opt-in and the preview shows every file and total size.',

  'transfer.importPreview': 'Preview import',

  'transfer.importConfirm': 'Confirm import',

  'transfer.exportWorkspace': 'Workspace',

  'transfer.exportPreview': 'Preview export',

  'transfer.exportConfirm': 'Confirm and download workspace.zip',

  'transfer.consentLabel':
    'I understand this archive is unencrypted local data and anyone who obtains it can read its contents.',

  'transfer.previewTitle': 'Preview (nothing has been written)',

  'transfer.noWrites':
    'Preview only. No durable write and no network request happens until you explicitly confirm.',

  'transfer.conflictsTitle': 'Conflicts',

  'transfer.warningsTitle': 'What happens on import',

  'transfer.filesTitle': 'Files',

  'transfer.secretsNone':
    'No secret values or vault envelopes are included. Imported provider records lose credential references and LAN consent, and require an explicit reconnect.',

  'transfer.secretsRefs':
    'Opaque secret references (sref_…) are included as references only; no secret values or vault envelopes are included. Import strips them and requires an explicit reconnect.',

  'transfer.leavesEncryption':
    'This archive contains decrypted workspace data from local encryption: workspace.json, sessions/*.jsonl, memory Markdown, prompts and config/model-profile.json.',

  'transfer.scanClean':
    'Secret scan clean across every free-form entry and the final archive bytes.',

  'transfer.imported': 'Import committed atomically.',

  'transfer.exported': 'workspace.zip prepared after the final scan.',

  'transfer.failed': 'The import or export was refused safely. Nothing changed.',

  'transfer.selectFile': 'Select a local file to preview.',

  'transfer.saveHint':
    'Preview the workspace archive, then explicitly confirm to choose a folder and save workspace.zip. Nothing is written until you confirm.',

  'transfer.saveWorkspace': 'Confirm and save workspace.zip',

  'transfer.saved': 'workspace.zip saved to the folder you chose.',

  'transfer.cancelled': 'Folder selection cancelled. Nothing was saved.',

  'transfer.conflict':
    'workspace.zip already exists in the chosen folder. Nothing was overwritten; choose another folder or rename it first.',

  'transfer.folderUnavailable':
    'The folder chooser or chosen folder is unavailable. Nothing was saved.',

  'transfer.writeFailed':
    'workspace.zip could not be saved completely. Any partial file created by this attempt was removed; existing files were left untouched.',

  'transfer.nativeImportUnavailable':
    'The approved native document picker is unavailable on this build. No file was imported.',

  'vault.lock': 'Lock now',

  'vault.lockHint':
    'Lock clears decrypted views, unsent drafts, pending work and session-only secrets. It does not delete durable data.',

  'vault.clearLocalData': 'Clear local data',

  'vault.clearLocalDataConfirm':
    'Clear every local workspace, chat, memory, provider setting and vault key? This cannot be undone. Export anything you need first.',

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

  // boot, temporary chat and protected-history disclosure (plan step 11)

  'boot.savedInBrowser':
    'Saved in this browser. Clearing site data removes this history. Use separate browser or OS profiles on shared devices.',

  'boot.temporary': 'Temporary',

  'boot.temporaryTitle': 'Temporary chat',

  'boot.temporaryWarning':
    'Temporary chat is in memory only. Reloading this page loses the conversation and any draft.',

  'boot.temporaryOpen': 'Open temporary chat',

  'boot.temporaryNotice':
    'Temporary chat keeps nothing durable. Connect a provider to send messages; reload loses everything.',

  'boot.protectedHint':
    'This browser has a protected passphrase vault. Unlock it to use those records; a temporary chat is separate and never mixes histories.',

  'boot.protectedTemporary': 'Continue with temporary chat',

  'boot.historyLockedTitle': 'Saved history is locked',

  'boot.unlockHistory': 'Unlock saved history',

  'boot.recoveryTitle': 'Local data needs recovery',

  'boot.recoveryHint':
    'Existing encrypted data was left intact. Nothing was reset or replaced; a newer app version or recovery may restore access.',

  'boot.deviceLocked':
    'The device is locked. Unlock the device to reopen saved history; nothing was deleted.',

  'boot.restoredDatabase':
    'This database was restored without its device key. It was left intact; clearing local data requires explicit confirmation.',

  'boot.projectLabel': 'Project',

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

  'providers.cleanupFailedSaved':
    'Saved, but a previous key could not be removed from the vault. Review stored credentials before continuing.',

  'providers.cleanupFailedUnsaved':
    'The save failed and the new key could not be discarded. Review stored credentials before trying again.',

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

  'providers.modelThinkingLabel': 'Thinking choices (key=native value, comma separated)',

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

  'picker.thinkingProviderDefault': 'Provider default',

  'picker.thinkingOff': 'Off',

  'picker.thinkingResetNotice':
    'The previous thinking choice is not supported by this model. It was reset to Provider default.',

  'picker.saved': 'Model selection saved.',

  'thinking.level.minimal': 'Minimal',

  'thinking.level.low': 'Low',

  'thinking.level.medium': 'Medium',

  'thinking.level.high': 'High',

  'thinking.level.xhigh': 'Extra high',

  'thinking.level.max': 'Max',

  'thinking.level.off': 'Off',

  'thinking.level.native': 'Native choice',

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

  'providers.chooseProvider': 'Choose a provider',

  'providers.chooseRequired': 'Choose a provider option before connecting.',

  'providers.manualSetup': 'Manual setup',

  'providers.stepChoose': '1. Choose provider',

  'providers.stepEndpoint': '2. Confirm or enter endpoint',

  'providers.stepKey': '3. Enter key',

  'providers.stepModel': '4. Select model',

  'providers.stepConnect': '5. Connect',

  'providers.connect': 'Connect',

  'providers.connecting': 'Connecting...',

  'providers.nameRequired': 'Enter a provider name.',

  'providers.idInvalid': 'Use letters, digits, dots, dashes or underscores.',

  'providers.secretPlaceholder': '••••••••',

  'providers.customEndpointHint':
    'Enter the API base URL including any server-specific path such as /v1.',

  'providers.paidEndpointHint':
    'Confirm the reviewed endpoint, or enter a different host for a custom connection with a fresh key.',

  'providers.presetKindPaid': 'Paid provider',

  'providers.presetKindCustom': 'Custom server',

  'providers.presetKindAdvanced': 'Advanced',

  'providers.presetVersion': 'Preset version',

  'providers.presetBasePath': 'Base path',

  'providers.presetRequiredHeaders': 'Required headers',

  'providers.presetSupportedClients': 'Supported clients',

  'providers.presetLimits': 'Limits',

  'providers.presetLimitsUnknown': 'Unknown until a model declares or Probe reports it',

  'providers.clientsOwnerApprovedUnverified':
    'Owner-approved direct route; live platform verification is still pending',

  'providers.clientsWeb': 'Web',

  'providers.clientsNative': 'Mobile apps',

  'providers.routeApprovedWeb':
    'Owner-approved direct route on the isolated Web origin (https://pi-mobile.pages.dev) using your own key under the convenience-grade model: session-only by default, no shared key or relay. Live platform verification (H5) is still pending, so this is not verified support.',

  'providers.routeApprovedNative':
    'Owner-approved direct route on mobile using your own key under the convenience-grade model: session-only by default, no shared key or relay. Live platform verification (H5) and device verification (H4) are still pending, so this is not verified support.',

  'providers.routeCustomWeb':
    'Works with a server you control that allows this exact app origin, the required headers and streaming.',

  'providers.routeCustomNative':
    'Works with a server you control; platform network permissions and endpoint policy still apply.',

  'providers.disclosureTitle': 'Before you enter a key',

  'providers.disclosureBaseUrl': 'Base URL',

  'providers.disclosureDestination': 'Canonical destination',

  'providers.disclosureMaskedKey': 'Key entry placeholder',

  'providers.disclosureKeyLifetime': 'Key lifetime',

  'providers.disclosureTestCost': 'Potential test cost',

  'providers.disclosureTestCostValue':
    'Test sends one small prompt (max 1 output token) and may cost money. Probe is metadata-only and requires a successful Test.',

  'providers.disclosureNextAction': 'Next action',

  'providers.nextActionChoose': 'Choose a provider.',

  'providers.nextActionConfirmEndpoint': 'Confirm or enter the endpoint URL.',

  'providers.nextActionEnterKey': 'Enter the key for this server.',

  'providers.nextActionSelectModel': 'Select or enter a model.',

  'providers.nextActionConnect': 'Connect this provider.',

  'providers.disconnected': 'Disconnected',

  'providers.reconnect': 'Reconnect',

  'providers.reconnectHint':
    'The saved session key expired or is missing. Reconnect to restore access; your project and draft are kept.',

  'providers.listModels': 'List models',

  'providers.listing': 'Listing models...',

  'providers.listCancel': 'Cancel listing',

  'providers.listTitle': 'Models reported by this endpoint',

  'providers.listManualHint':
    'Listing is optional. You can still enter the model id manually at any time.',

  'providers.listEmpty': 'The endpoint reported no models. Enter a model id manually.',

  'providers.listLoaded': 'Models listed.',

  'providers.listTruncated':
    'The list was truncated at the 200-model or response limit. Showing the models received; retry or enter a model id manually.',

  'providers.listDuplicates': 'Duplicates removed',

  'providers.listInvalid': 'Invalid entries skipped',

  'providers.listAuthFailed':
    'Listing failed: the key was rejected. Check the key or enter a model id manually.',

  'providers.listRateLimited': 'Listing is rate limited. Retry later or enter a model id manually.',

  'providers.listUnavailable':
    'This endpoint does not offer model listing. Enter a model id manually.',

  'providers.listFailed':
    'Listing failed. Check the endpoint and try again, or enter a model id manually.',

  'providers.listTimeout': 'Listing timed out. Retry or enter a model id manually.',

  'providers.listTooLarge':
    'The listing response exceeded the 32 KiB limit. Try again or enter a model id manually.',

  'providers.listDenied': 'This endpoint is not allowed for listing.',

  'providers.listCancelled': 'Listing cancelled.',

  'providers.listUnknownLimits': 'Limits not reported (conservative app budget used until Probe).',

  'providers.listWireId': 'Provider model id',

  'providers.listInternalId': 'Internal id',

  'providers.capabilityUnknown': 'Unknown',

  // provider-hosted web search (plan step 23 / ADR 0010)

  'webSearch.control': 'Search web',

  'webSearch.consentTitle': 'Allow web search for this turn?',

  'webSearch.consentIntro':
    'Search web sends this message to the provider-hosted search tool for this turn only. Nothing is saved to settings or other chats.',

  'webSearch.providerLabel': 'Provider',

  'webSearch.downstreamLabel': 'Downstream search service',

  'webSearch.dataSentLabel': 'Data sent',

  'webSearch.costLabel': 'Cost',

  'webSearch.retentionLabel': 'Retention',

  'webSearch.scopeLabel': 'Scope',

  'webSearch.boundsLabel': 'Per-turn bounds',

  'webSearch.boundsValue':
    'Up to 5 search calls, 60 seconds wall clock, 8 MiB response limit, up to 64 sources, and at most 4,000 characters in this turn query.',

  'webSearch.confirm': 'Allow search for this turn',

  'webSearch.cancel': 'Cancel',

  'webSearch.incognitoDisabled': 'Search web is disabled in incognito chats.',

  'webSearch.unsupported': 'Search web is unavailable for this provider or model.',

  'webSearch.queryTooLong':
    'Search web is unavailable: this message is longer than the 4,000 character bound.',

  'webSearch.permissionCleared':
    'Search web consent was cleared because the destination or model changed. Turn Search web on again to search.',

  'webSearch.permissionExpired':
    'Search web consent expired before sending. Turn Search web on again to search.',

  'webSearch.enabledForTurn':
    'Search web will be used for the next message only. Send clears this consent.',

  'webSearch.searching': 'Searching the web…',

  'webSearch.stopped': 'Web search stopped.',

  'webSearch.noSources': 'No sources returned.',

  'webSearch.unavailable': 'Web search unavailable.',

  'webSearch.sourcesLabel': 'Returned sources',

  'webSearch.auditFailed': 'The reply was saved, but the search audit record could not be saved.',

  'webSearch.costBasis': 'Tool-call cost bucket',

  'webSearch.noStream': 'No search request was made for this turn.',

  'webSearch.citationsLabel': 'Sources cited in this answer',

  'webSearch.inlineReferences': 'Inline references',

  'webSearch.sourceRef': 'Source',

  'webSearch.retrievedLabel': 'Retrieved',

  'webSearch.attributionLabel': 'Attribution',

  'webSearch.notProvided': 'Not provided',

  'webSearch.exportPreview': 'Preview citations.md',

  'webSearch.exportDownload': 'Export citations.md',

  'webSearch.exportShare': 'Share citations.md',

  'webSearch.exportFailed': 'Citations could not be exported.',

  'webSearch.auditSection': 'Search audit (redacted)',

  'webSearch.auditIntro':
    'Local redacted search audit records for the unlocked vault. No raw queries, keys or page content are stored or shown.',

  'webSearch.auditLoad': 'Load search audit',

  'webSearch.auditEmpty': 'No search audit records.',

  'webSearch.auditWorkspace': 'Workspace',

  'webSearch.auditSession': 'Session',

  'webSearch.auditAllSessions': 'All sessions',

  'webSearch.auditTurnRef': 'Turn ref',

  'webSearch.auditSessionRef': 'Session ref',

  'webSearch.auditProvider': 'Provider',

  'webSearch.auditTool': 'Tool',

  'webSearch.auditTimestamp': 'Timestamp',

  'webSearch.auditOutcome': 'Outcome',

  'webSearch.auditCounts': 'Counts',

  'webSearch.auditCost': 'Cost bucket',

  'webSearch.auditError': 'Search audit records could not be loaded.',

  'webSearch.auditUnavailable': 'Search audit inspection is unavailable while locked.',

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
