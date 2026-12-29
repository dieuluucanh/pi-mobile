/**
 * Pure boot decision and safe-default factory (family-chat plan step 11).
 *
 * Storage, crypto and randomness stay in adapters: this module only inspects
 * an observation of persisted state and decides what the shell may do. It
 * never infers a fresh profile from a failed read, never treats missing
 * metadata beside existing ciphertext as new, and keeps a legacy passphrase
 * vault protected and separate from automatic history.
 */
import { parseWorkspaceDocument, type WorkspaceDocument } from '../contracts/index.js';
import { DEFAULT_PROJECT_NAME } from '../contracts/schema.js';

/** Display name of the safe-default workspace created for a new profile. */
export const DEFAULT_WORKSPACE_NAME = 'Personal' as const;

/** The ordered provisioning steps a shell may resume after an interruption. */
export const BOOTSTRAP_PROVISIONING_STEPS = [
  'history-key',
  'history-envelope',
  'default-workspace',
] as const;
export type BootstrapProvisioningStep = (typeof BOOTSTRAP_PROVISIONING_STEPS)[number];

export type BootstrapVaultKeySource = 'passphrase' | 'history-key' | 'secure-store' | null;

export type BootstrapSchemaState = 'none' | 'current' | 'newer' | 'corrupt' | 'error';

/** Persisted vault observations gathered by a platform adapter. */
export interface BootstrapVaultObservation {
  readonly envelopePresent: boolean;
  readonly keySource: BootstrapVaultKeySource;
  /** The key material (or handle/key record) can be opened by this build. */
  readonly keyAvailable: boolean;
  readonly historyKeyPresent: boolean;
  readonly passphraseVaultPresent: boolean;
  readonly explicitlyLocked: boolean;
  readonly deviceLocked?: boolean;
  readonly restoredDatabase?: boolean;
}

/** Persisted product-store observations gathered by a platform adapter. */
export interface BootstrapProductObservation {
  readonly workspaceCount: number;
  /** True when any encrypted workspace/session/memory/provider row exists. */
  readonly hasCiphertext: boolean;
  readonly provisioningIncomplete?: boolean;
  readonly quotaExceeded?: boolean;
}

/** The complete pure input to {@link decideBootstrap}. */
export interface BootstrapObservation {
  readonly storage: 'available' | 'unavailable' | 'error';
  readonly vaultSchema: BootstrapSchemaState;
  readonly productSchema: BootstrapSchemaState;
  readonly vault: BootstrapVaultObservation;
  readonly product: BootstrapProductObservation;
}

export type BootstrapKind =
  | 'fresh'
  | 'provisioning'
  | 'returning'
  | 'protected'
  | 'explicitly-locked'
  | 'unavailable'
  | 'recovery';

export type BootstrapReason =
  | 'new-profile'
  | 'incomplete-provisioning'
  | 'active-workspace'
  | 'legacy-passphrase-vault'
  | 'explicit-lock'
  | 'storage-unavailable'
  | 'storage-error'
  | 'device-locked'
  | 'missing-key'
  | 'restored-database'
  | 'missing-metadata'
  | 'incomplete-workspace'
  | 'newer-version'
  | 'corrupt'
  | 'quota-exceeded';

/**
 * The shell action a decision authorizes. `provision` may create the missing
 * default pair; `openBlankDraft` never creates an empty session; `temporary`
 * is an explicitly labeled in-memory chat with a reload-loss warning.
 */
export interface BootstrapDecision {
  readonly kind: BootstrapKind;
  readonly reason: BootstrapReason;
  readonly provision: boolean;
  readonly autoUnlock: boolean;
  readonly showUnlock: boolean;
  readonly showTemporaryChat: boolean;
  readonly preserveLegacyVault: boolean;
  readonly openBlankDraft: boolean;
}

function decision(
  kind: BootstrapKind,
  reason: BootstrapReason,
  options: Partial<Omit<BootstrapDecision, 'kind' | 'reason'>> = {},
): BootstrapDecision {
  return Object.freeze({
    kind,
    reason,
    provision: options.provision ?? false,
    autoUnlock: options.autoUnlock ?? false,
    showUnlock: options.showUnlock ?? false,
    showTemporaryChat: options.showTemporaryChat ?? false,
    preserveLegacyVault: options.preserveLegacyVault ?? false,
    openBlankDraft: options.openBlankDraft ?? false,
  });
}

/**
 * Decide the boot state from observed persisted state.
 *
 * Order matters: storage/schema failures and recovery states are checked
 * before any fresh-provision decision; a passphrase vault is always protected
 * even if other records exist; explicit lock never auto-opens.
 */
export function decideBootstrap(observation: BootstrapObservation): BootstrapDecision {
  const { vault, product } = observation;

  if (observation.storage === 'unavailable') {
    return decision('unavailable', 'storage-unavailable', { showTemporaryChat: true });
  }
  if (observation.storage === 'error') {
    return decision('recovery', 'storage-error', { showTemporaryChat: true });
  }

  if (observation.vaultSchema === 'newer' || observation.productSchema === 'newer') {
    return decision('recovery', 'newer-version', { showTemporaryChat: true });
  }
  if (
    observation.vaultSchema === 'corrupt' ||
    observation.vaultSchema === 'error' ||
    observation.productSchema === 'corrupt' ||
    observation.productSchema === 'error'
  ) {
    return decision('recovery', 'corrupt', { showTemporaryChat: true });
  }

  // An existing passphrase vault is preserved byte-for-byte and never mixed
  // with automatic history, regardless of product rows or lock flags.
  if (vault.passphraseVaultPresent || vault.keySource === 'passphrase') {
    return decision('protected', 'legacy-passphrase-vault', {
      showUnlock: true,
      showTemporaryChat: true,
      preserveLegacyVault: true,
    });
  }

  if (vault.deviceLocked === true) {
    return decision('recovery', 'device-locked', { showTemporaryChat: true });
  }
  if (vault.restoredDatabase === true) {
    return decision('recovery', 'restored-database', { showTemporaryChat: true });
  }
  if (product.quotaExceeded === true) {
    return decision('recovery', 'quota-exceeded', { showTemporaryChat: true });
  }

  // Existing ciphertext without its metadata/key is never a new profile.
  if (product.hasCiphertext && product.workspaceCount === 0) {
    return decision('recovery', 'missing-metadata', { showTemporaryChat: true });
  }
  if (product.hasCiphertext && vault.keySource === null && !vault.historyKeyPresent) {
    return decision('recovery', 'missing-key', { showTemporaryChat: true });
  }

  if (vault.keySource === 'history-key' || vault.keySource === 'secure-store') {
    if (!vault.keyAvailable) {
      return decision('recovery', 'missing-key', { showTemporaryChat: true });
    }
    if (vault.explicitlyLocked) {
      return decision('explicitly-locked', 'explicit-lock', { showUnlock: true });
    }
    if (product.workspaceCount > 0) {
      return decision('returning', 'active-workspace', {
        autoUnlock: true,
        openBlankDraft: true,
      });
    }
    if (product.hasCiphertext) {
      return decision('recovery', 'missing-metadata', { showTemporaryChat: true });
    }
    return decision('provisioning', 'incomplete-provisioning', {
      provision: true,
      autoUnlock: true,
      openBlankDraft: true,
    });
  }

  if (vault.historyKeyPresent && !vault.envelopePresent) {
    if (product.hasCiphertext) {
      return decision('recovery', 'missing-metadata', { showTemporaryChat: true });
    }
    return decision('provisioning', 'incomplete-provisioning', {
      provision: true,
      openBlankDraft: true,
    });
  }

  if (product.workspaceCount > 0 || product.hasCiphertext) {
    return decision('recovery', 'missing-key', { showTemporaryChat: true });
  }

  if (product.provisioningIncomplete === true) {
    return decision('provisioning', 'incomplete-provisioning', {
      provision: true,
      openBlankDraft: true,
    });
  }

  return decision('fresh', 'new-profile', { provision: true, openBlankDraft: true });
}

/** Whether an observation may run the provisioning sequence. */
export function canProvisionFromDecision(value: BootstrapDecision): boolean {
  return value.kind === 'fresh' || value.kind === 'provisioning';
}

/**
 * Default workspace and project IDs persisted with a new profile.
 *
 * The adapter generates the opaque ids once; passing the same values while
 * resuming an interrupted provisioning keeps the pair idempotent.
 */
export interface DefaultProfileIds {
  readonly workspaceId: string;
  readonly projectId: string;
}

/**
 * Build the safe-default Personal workspace with one "My chats" project and
 * no sessions. Every authority-granting field stays at its safest value:
 * General use case, memory off, global memory off, untrusted, no tools, no
 * preprocessing, no LAN consent, no selected endpoint/model.
 *
 * The result is re-validated through the single schema authority.
 */
export function createDefaultPersonalWorkspace(input: {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly name?: string;
  readonly projectName?: string;
}): WorkspaceDocument {
  const parsed = parseWorkspaceDocument({
    schemaVersion: 2,
    workspace_id: input.workspaceId,
    name: input.name ?? DEFAULT_WORKSPACE_NAME,
    icon: null,
    source: null,
    useCase: 'general',
    instructions: { agentsMd: null, notes: null },
    memoryScope: 'off',
    memory: 'off',
    projects: [
      {
        id: input.projectId,
        name: input.projectName ?? DEFAULT_PROJECT_NAME,
        archived: false,
        instructions: { agentsMd: null, notes: null },
      },
    ],
    defaultProjectId: input.projectId,
    lastActiveProjectId: input.projectId,
    sessionIndex: [],
    trust: 'untrusted',
    policy: { allowGlobalMemory: false, tools: null, preprocessing: null },
  });
  if (!parsed.ok) {
    throw new Error('default workspace could not be constructed');
  }
  return parsed.value;
}

/** The valid active project for a returning workspace, or `null`. */
export function activeProjectIdForWorkspace(workspace: WorkspaceDocument): string | null {
  const last = workspace.lastActiveProjectId;
  if (workspace.projects.some((project) => project.id === last && !project.archived)) {
    return last;
  }
  const preferred = workspace.defaultProjectId;
  if (workspace.projects.some((project) => project.id === preferred)) {
    return preferred;
  }
  return workspace.projects.find((project) => !project.archived)?.id ?? null;
}
