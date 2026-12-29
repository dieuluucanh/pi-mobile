import { describe, expect, it } from 'vitest';

import {
  activeProjectIdForWorkspace,
  createDefaultPersonalWorkspace,
  decideBootstrap,
  DEFAULT_WORKSPACE_NAME,
  type BootstrapObservation,
} from './index.js';

function observation(overrides: Partial<BootstrapObservation> = {}): BootstrapObservation {
  return {
    storage: 'available',
    vaultSchema: 'none',
    productSchema: 'current',
    vault: {
      envelopePresent: false,
      keySource: null,
      keyAvailable: false,
      historyKeyPresent: false,
      passphraseVaultPresent: false,
      explicitlyLocked: false,
    },
    product: {
      workspaceCount: 0,
      hasCiphertext: false,
    },
    ...overrides,
  };
}

const HISTORY_VAULT = {
  envelopePresent: true,
  keySource: 'history-key' as const,
  keyAvailable: true,
  historyKeyPresent: true,
  passphraseVaultPresent: false,
  explicitlyLocked: false,
};

describe('decideBootstrap', () => {
  it('fresh profile provisions once and opens a blank draft', () => {
    const decision = decideBootstrap(observation());
    expect(decision).toMatchObject({
      kind: 'fresh',
      reason: 'new-profile',
      provision: true,
      openBlankDraft: true,
      showTemporaryChat: false,
    });
  });

  it('returning history profile auto-unlocks into the active project', () => {
    const decision = decideBootstrap(
      observation({
        vault: HISTORY_VAULT,
        product: { workspaceCount: 1, hasCiphertext: true },
      }),
    );
    expect(decision).toMatchObject({
      kind: 'returning',
      autoUnlock: true,
      openBlankDraft: true,
      provision: false,
    });
  });

  it('interrupted provisioning resumes from the persisted key/envelope', () => {
    const decision = decideBootstrap(
      observation({
        vault: HISTORY_VAULT,
        product: { workspaceCount: 0, hasCiphertext: false },
      }),
    );
    expect(decision).toMatchObject({ kind: 'provisioning', provision: true });
  });

  it('history key present without envelope resumes interrupted provisioning', () => {
    const decision = decideBootstrap(
      observation({
        vault: {
          ...observation().vault,
          historyKeyPresent: true,
        },
      }),
    );
    expect(decision).toMatchObject({ kind: 'provisioning', provision: true });
  });

  it('legacy passphrase vault stays protected and offers a separate temporary chat', () => {
    const decision = decideBootstrap(
      observation({
        vault: {
          envelopePresent: true,
          keySource: 'passphrase',
          keyAvailable: true,
          historyKeyPresent: false,
          passphraseVaultPresent: true,
          explicitlyLocked: false,
        },
        product: { workspaceCount: 0, hasCiphertext: false },
      }),
    );
    expect(decision).toMatchObject({
      kind: 'protected',
      preserveLegacyVault: true,
      showUnlock: true,
      showTemporaryChat: true,
      provision: false,
    });
  });

  it('explicit lock stays locked and does not auto-unlock', () => {
    const history = decideBootstrap(
      observation({
        vault: { ...HISTORY_VAULT, explicitlyLocked: true },
        product: { workspaceCount: 1, hasCiphertext: true },
      }),
    );
    expect(history).toMatchObject({
      kind: 'explicitly-locked',
      autoUnlock: false,
      showUnlock: true,
    });

    const native = decideBootstrap(
      observation({
        vault: {
          envelopePresent: true,
          keySource: 'secure-store',
          keyAvailable: true,
          historyKeyPresent: false,
          passphraseVaultPresent: false,
          explicitlyLocked: true,
        },
        product: { workspaceCount: 1, hasCiphertext: true },
      }),
    );
    expect(native).toMatchObject({ kind: 'explicitly-locked', autoUnlock: false });
  });

  it('storage unavailable never looks fresh', () => {
    const decision = decideBootstrap(observation({ storage: 'unavailable' }));
    expect(decision).toMatchObject({
      kind: 'unavailable',
      showTemporaryChat: true,
      provision: false,
      openBlankDraft: false,
    });
    const error = decideBootstrap(observation({ storage: 'error' }));
    expect(error).toMatchObject({ kind: 'recovery', showTemporaryChat: true, provision: false });
  });

  it('ciphertext with missing metadata or key is recovery, never fresh', () => {
    expect(
      decideBootstrap(
        observation({
          vault: HISTORY_VAULT,
          product: { workspaceCount: 0, hasCiphertext: true },
        }),
      ),
    ).toMatchObject({ kind: 'recovery', reason: 'missing-metadata', provision: false });

    expect(
      decideBootstrap(
        observation({
          vault: { ...HISTORY_VAULT, keyAvailable: false, historyKeyPresent: false },
          product: { workspaceCount: 1, hasCiphertext: true },
        }),
      ),
    ).toMatchObject({ kind: 'recovery', reason: 'missing-key', provision: false });

    expect(
      decideBootstrap(
        observation({
          product: { workspaceCount: 2, hasCiphertext: true },
        }),
      ),
    ).toMatchObject({ kind: 'recovery', reason: 'missing-key', provision: false });
  });

  it('native device-locked, missing-key and restored-database states refuse closed', () => {
    const secure = {
      envelopePresent: true,
      keySource: 'secure-store' as const,
      keyAvailable: true,
      historyKeyPresent: false,
      passphraseVaultPresent: false,
      explicitlyLocked: false,
    };
    expect(
      decideBootstrap(
        observation({
          vault: { ...secure, deviceLocked: true },
          product: { workspaceCount: 1, hasCiphertext: true },
        }),
      ),
    ).toMatchObject({ kind: 'recovery', reason: 'device-locked', provision: false });

    expect(
      decideBootstrap(
        observation({
          vault: { ...secure, keyAvailable: false },
          product: { workspaceCount: 1, hasCiphertext: true },
        }),
      ),
    ).toMatchObject({ kind: 'recovery', reason: 'missing-key', provision: false });

    expect(
      decideBootstrap(
        observation({
          vault: { ...secure, envelopePresent: false, keySource: null, keyAvailable: false },
          product: { workspaceCount: 1, hasCiphertext: true },
        }),
      ),
    ).toMatchObject({ kind: 'recovery', reason: 'missing-key', provision: false });

    expect(
      decideBootstrap(
        observation({
          vault: { ...secure, envelopePresent: false, keySource: null, keyAvailable: false },
          product: { workspaceCount: 0, hasCiphertext: false },
        }),
      ),
    ).toMatchObject({ kind: 'fresh' });
  });

  it('newer/corrupt schemas, quota failure and restored database are recovery', () => {
    expect(decideBootstrap(observation({ vaultSchema: 'newer' }))).toMatchObject({
      kind: 'recovery',
      reason: 'newer-version',
    });
    expect(decideBootstrap(observation({ productSchema: 'newer' }))).toMatchObject({
      kind: 'recovery',
      reason: 'newer-version',
    });
    expect(decideBootstrap(observation({ productSchema: 'corrupt' }))).toMatchObject({
      kind: 'recovery',
      reason: 'corrupt',
    });
    expect(
      decideBootstrap(
        observation({
          product: { workspaceCount: 0, hasCiphertext: false, quotaExceeded: true },
        }),
      ),
    ).toMatchObject({ kind: 'recovery', reason: 'quota-exceeded' });
    expect(
      decideBootstrap(
        observation({
          vault: {
            envelopePresent: false,
            keySource: null,
            keyAvailable: false,
            historyKeyPresent: false,
            passphraseVaultPresent: false,
            explicitlyLocked: false,
            restoredDatabase: true,
          },
          product: { workspaceCount: 1, hasCiphertext: true },
        }),
      ),
    ).toMatchObject({ kind: 'recovery', reason: 'restored-database' });
  });
});

describe('createDefaultPersonalWorkspace', () => {
  const workspaceId = '11111111-1111-4111-8111-111111111111';
  const projectId = '22222222-2222-4222-8222-222222222222';

  it('creates one safe-default Personal workspace and My chats project with no sessions', () => {
    const workspace = createDefaultPersonalWorkspace({ workspaceId, projectId });
    expect(workspace.name).toBe(DEFAULT_WORKSPACE_NAME);
    expect(workspace.useCase).toBe('general');
    expect(workspace.memoryScope).toBe('off');
    expect(workspace.memory).toBe('off');
    expect(workspace.trust).toBe('untrusted');
    expect(workspace.policy.allowGlobalMemory).toBe(false);
    expect(workspace.instructions).toEqual({ agentsMd: null, notes: null });
    expect(workspace.projects).toHaveLength(1);
    expect(workspace.projects[0]).toMatchObject({
      id: projectId,
      name: 'My chats',
      archived: false,
    });
    expect(workspace.defaultProjectId).toBe(projectId);
    expect(workspace.lastActiveProjectId).toBe(projectId);
    expect(workspace.sessionIndex).toEqual([]);
    expect(workspace.provider).toBeUndefined();
    expect(workspace.model).toBeUndefined();
    expect(activeProjectIdForWorkspace(workspace)).toBe(projectId);
  });

  it('chooses a valid non-archived active project deterministically', () => {
    const workspace = createDefaultPersonalWorkspace({ workspaceId, projectId });
    const archivedLast = {
      ...workspace,
      projects: [{ ...workspace.projects[0]!, archived: true }],
    };
    // Even an archived last-active falls back to the default project id.
    expect(activeProjectIdForWorkspace(archivedLast)).toBe(projectId);
  });
});
