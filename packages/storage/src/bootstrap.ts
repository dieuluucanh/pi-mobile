/**
 * Storage-side bootstrap helpers (family-chat plan step 11).
 *
 * These helpers only coordinate repository calls and the pure safe-default
 * factory from core. They never choose IDs or read clocks themselves: the
 * platform adapter injects both, and a resumed interrupted provisioning
 * reuses the same persisted opaque IDs so concurrent tabs converge on one
 * default workspace/project pair with zero empty sessions.
 */
import { createDefaultPersonalWorkspace, type BootstrapProvisioningStep } from '@pi-mobile/core';

import { Conflict, NotFound } from './errors.js';
import type { HistoryKeyStore, StoredWorkspace, Vault, WorkspaceRepository } from './ports.js';

export interface BootstrapProvisioningHooks {
  readonly beforeStep?: (step: BootstrapProvisioningStep) => Promise<void> | void;
  readonly afterStep?: (step: BootstrapProvisioningStep) => Promise<void> | void;
}

export interface EnsureDefaultWorkspaceInput {
  readonly repository: WorkspaceRepository;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly beforeCreate?: () => Promise<void> | void;
  readonly afterCreate?: () => Promise<void> | void;
}

/**
 * Ensure the one default Personal workspace + My chats project exists.
 *
 * A concurrent creator using the same persisted opaque ID wins the create;
 * the loser re-reads the winner's row instead of creating a duplicate. A
 * previous interrupted attempt that already stored the row also returns it.
 */
export async function ensureDefaultWorkspace(
  input: EnsureDefaultWorkspaceInput,
): Promise<StoredWorkspace> {
  try {
    return await input.repository.get(input.workspaceId);
  } catch (error) {
    if (!(error instanceof NotFound)) {
      throw error;
    }
  }

  await input.beforeCreate?.();
  const document = createDefaultPersonalWorkspace({
    workspaceId: input.workspaceId,
    projectId: input.projectId,
  });
  let created: StoredWorkspace;
  try {
    created = await input.repository.create(document);
  } catch (error) {
    // A competing tab created the same deterministic default pair first.
    if (error instanceof Conflict) {
      return input.repository.get(input.workspaceId);
    }
    try {
      return await input.repository.get(input.workspaceId);
    } catch {
      throw error;
    }
  }
  await input.afterCreate?.();
  return created;
}

export interface ProvisionHistoryProfileInput {
  readonly vault: Vault;
  readonly historyKeys: HistoryKeyStore;
  readonly repository: WorkspaceRepository;
  readonly handle: string;
  readonly envelopePresent: boolean;
  readonly keySource: 'history-key' | null;
  readonly hooks?: BootstrapProvisioningHooks | undefined;
}

/**
 * Run the three recoverable Web history provisioning steps in order:
 * history key record, versioned history envelope, default Personal/My chats
 * workspace. Each step is idempotent, so an interruption at any boundary is
 * resumed on the next boot using the same persisted opaque IDs.
 */
export async function provisionHistoryProfile(
  input: ProvisionHistoryProfileInput,
): Promise<StoredWorkspace> {
  const hooks = input.hooks;

  await hooks?.beforeStep?.('history-key');
  const ensured = await input.historyKeys.ensureProfile(input.handle);
  await hooks?.afterStep?.('history-key');

  await hooks?.beforeStep?.('history-envelope');
  if (input.keySource !== 'history-key' || !input.envelopePresent) {
    await input.vault.create({ keySource: 'history-key', keyHandle: input.handle });
  } else {
    await input.vault.unlock({ keySource: 'history-key', keyHandle: input.handle });
  }
  await hooks?.afterStep?.('history-envelope');

  await hooks?.beforeStep?.('default-workspace');
  const workspace = await ensureDefaultWorkspace({
    repository: input.repository,
    workspaceId: ensured.profile.defaultWorkspaceId,
    projectId: ensured.profile.defaultProjectId,
  });
  await hooks?.afterStep?.('default-workspace');
  return workspace;
}
