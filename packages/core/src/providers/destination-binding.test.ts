import { describe, expect, it } from 'vitest';

import type {
  ConfigCatalog,
  ModelDocument,
  ProviderDocument,
  ResolvedConfig,
} from '../contracts/index.js';
import { resolveConfig } from '../contracts/config.js';
import { createSessionPayload, appendMessage } from '../session/payload.js';
import { parseSecretRef, type SecretRef } from '../security/secret-ref.js';
import type { SecretSource } from '../transport/credentials.js';
import { createTransportError } from '../transport/errors.js';
import type { ChatTarget } from '../chat/readiness.js';
import { prepareChatStream } from '../chat/stream.js';
import { TurnRunner } from '../chat/turn-runner.js';
import type { ProviderCheckOutcome } from './test.js';
import { testProvider } from './test.js';
import type { ProviderMetadataOutcome } from './probe.js';
import { probeProvider } from './probe.js';
import {
  cleanupProviderSecretsAfterCommit,
  saveProviderWithCredential,
  type ProviderCatalogWriter,
  type ProviderSecretOperations,
} from './credential-save.js';
import {
  providerCheckKey,
  providerCredentialGeneration,
  providerDestinationKey,
  sameProviderDestination,
  sameProviderLocation,
  updateProvider,
  withProviderCredential,
} from './rules.js';

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000000';
const ORIGIN_A = 'https://api.openai.com/v1';
const ORIGIN_B = 'https://api.anthropic.com/v1';

function secretRef(body = 'a'.repeat(16)): SecretRef {
  const parsed = parseSecretRef(`sref_${body}`);
  if (!parsed.ok) {
    throw new Error('invalid test secret reference');
  }
  return parsed.value;
}

function providerDocument(patch: Partial<ProviderDocument> = {}): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl: ORIGIN_A,
    api: 'openai-completions',
    allowLanHttp: false,
    credentials: { apiKey: secretRef() },
    ...patch,
  };
}

function modelDocument(patch: Partial<ModelDocument> = {}): ModelDocument {
  return {
    id: 'model-a',
    provider: 'provider-a',
    input: ['text'],
    contextWindow: 8192,
    maxOutputTokens: 1024,
    source: 'declared',
    ...patch,
  };
}

function resolvedConfig(
  provider: ProviderDocument = providerDocument(),
  model: ModelDocument = modelDocument(),
): ResolvedConfig {
  const result = resolveConfig({
    workspace: {
      schemaVersion: 1,
      workspace_id: WORKSPACE_ID,
      name: 'Workspace',
      provider: provider.id,
      model: { provider: provider.id, model: model.id },
    },
    catalog: { schemaVersion: 1, providers: [provider], models: [model] },
  });
  if (!result.ok) {
    throw new Error('invalid test configuration fixture');
  }
  return result.value;
}

function catalogValue(provider: ProviderDocument, model: ModelDocument): ConfigCatalog {
  return { schemaVersion: 1, providers: [provider], models: [model] };
}

function fakeSecretSource(): { source: SecretSource; reads: SecretRef[] } {
  const reads: SecretRef[] = [];
  return {
    reads,
    source: {
      read: async (ref) => {
        reads.push(ref);
        return Uint8Array.from([102, 97, 107, 101]);
      },
    },
  };
}

function fakeCheckTransport(): {
  requests: ProviderDocument[];
  transport: {
    check: (request: { request: { provider: ProviderDocument } }) => Promise<ProviderCheckOutcome>;
  };
} {
  const requests: ProviderDocument[] = [];
  return {
    requests,
    transport: {
      check: async (input) => {
        requests.push(input.request.provider);
        return {
          ok: true,
          status: 200,
          origin: new URL(input.request.provider.baseUrl).origin,
          sseEvents: 1,
          terminalError: null,
          cleanEnd: true,
        };
      },
    },
  };
}

function fakeMetadataTransport(): {
  requests: ProviderDocument[];
  transport: {
    fetchModels: (request: { provider: ProviderDocument }) => Promise<ProviderMetadataOutcome>;
  };
} {
  const requests: ProviderDocument[] = [];
  return {
    requests,
    transport: {
      fetchModels: async (input) => {
        requests.push(input.provider);
        return {
          ok: true,
          status: 200,
          origin: new URL(input.provider.baseUrl).origin,
          models: [],
        };
      },
    },
  };
}

describe('two-origin destination binding regressions', () => {
  it('detaches every credential slot and clears consent on endpoint path, host and protocol edits', () => {
    const current = providerDocument({
      baseUrl: 'http://192.168.1.10:1234/v1',
      allowLanHttp: true,
      headers: { authorization: secretRef('b'.repeat(16)), accept: 'application/json' },
      options: { apikey: secretRef('c'.repeat(16)), maxTokens: 64 },
      credentials: { apiKey: secretRef('d'.repeat(16)) },
    });

    for (const patch of [
      { baseUrl: 'http://192.168.1.10:1234/v2' },
      { baseUrl: 'http://192.168.1.11:1234/v1' },
      { api: 'anthropic-messages' as const },
    ]) {
      const updated = updateProvider(current, patch);
      expect(updated.ok).toBe(true);
      if (!updated.ok) {
        continue;
      }
      const value = updated.value;
      expect(value.allowLanHttp).toBe(false);
      expect(value.credentials).toBeUndefined();
      expect(value.headers?.authorization).toBeUndefined();
      expect(value.options?.apikey).toBeUndefined();
      expect(value.headers?.accept).toBe('application/json');
      expect(value.options?.maxTokens).toBe(64);
    }

    const equivalent = updateProvider(current, {
      baseUrl: 'HTTP://192.168.1.10:1234/v1/',
    });
    expect(equivalent.ok).toBe(true);
    if (equivalent.ok) {
      expect(equivalent.value.baseUrl).toBe('http://192.168.1.10:1234/v1');
      expect(equivalent.value.allowLanHttp).toBe(true);
      expect(equivalent.value.credentials?.apiKey).toBe(current.credentials?.apiKey);
    }
  });

  it('Test on an edited destination reads no old credential ref and sends no request', async () => {
    const current = providerDocument({ baseUrl: ORIGIN_A });
    const edited = updateProvider(current, { baseUrl: ORIGIN_B });
    expect(edited.ok).toBe(true);
    if (!edited.ok) {
      return;
    }
    const model = modelDocument();
    const config = resolvedConfig(edited.value, model);
    const secrets = fakeSecretSource();
    const checks = fakeCheckTransport();

    const result = await testProvider({
      config,
      model,
      secretSource: secrets.source,
      transport: checks.transport,
      signal: { aborted: false } as unknown as AbortSignal,
      now: () => 0,
    });

    expect(result.ok).toBe(false);
    expect(secrets.reads).toEqual([]);
    expect(checks.requests).toEqual([]);
  });

  it('Probe on an edited destination reads no old credential ref and sends no request', async () => {
    const current = providerDocument({ baseUrl: ORIGIN_A });
    const edited = updateProvider(current, { baseUrl: ORIGIN_B });
    expect(edited.ok).toBe(true);
    if (!edited.ok) {
      return;
    }
    const model = modelDocument();
    const config = resolvedConfig(edited.value, model);
    const secrets = fakeSecretSource();
    const metadata = fakeMetadataTransport();

    const result = await probeProvider({
      config,
      secretSource: secrets.source,
      metadata: metadata.transport,
      catalog: {
        get: async () => null,
        put: async (catalog, _expectedRevision) => ({ catalog, revision: 1 }),
      },
      signal: { aborted: false } as unknown as AbortSignal,
      now: () => 0,
      testPassed: true,
    });

    expect(result.ok).toBe(false);
    expect(secrets.reads).toEqual([]);
    expect(metadata.requests).toEqual([]);
  });

  it('Chat preparation on an edited destination reads no old credential ref and builds no request', async () => {
    const current = providerDocument({ baseUrl: ORIGIN_A });
    const edited = updateProvider(current, { baseUrl: ORIGIN_B });
    expect(edited.ok).toBe(true);
    if (!edited.ok) {
      return;
    }
    const model = modelDocument();
    const secrets = fakeSecretSource();

    const prepared = await prepareChatStream({
      provider: edited.value,
      model,
      messages: [{ role: 'user', content: 'hello' }],
      thinking: { enabled: false },
      maxOutputTokens: 64,
      signal: { aborted: false } as unknown as AbortSignal,
      correlationId: 'turn-1',
      secretSource: secrets.source,
    });

    expect(prepared.ok).toBe(false);
    expect(secrets.reads).toEqual([]);
  });

  it('Retry after a destination edit reads no old credential ref and makes no new destination request', async () => {
    const current = providerDocument({ baseUrl: ORIGIN_A });
    const edited = updateProvider(current, { baseUrl: ORIGIN_B });
    expect(edited.ok).toBe(true);
    if (!edited.ok) {
      return;
    }
    const model = modelDocument();
    const config = resolvedConfig(edited.value, model);
    const secrets = fakeSecretSource();
    const target: ChatTarget = {
      provider: edited.value,
      model,
      thinking: { enabled: false },
      origin: 'https://api.anthropic.com',
    };
    const catalog = catalogValue(edited.value, model);
    expect(catalog.models[0]?.id).toBe('model-a');

    const runner = new TurnRunner();
    let retryAttempts = 0;
    const first = await runner.begin({
      identity: { sessionId: 'session-a', turnId: 'turn-1' },
      target,
      draft: 'hello',
      now: '2026-12-28T00:00:00.000Z',
      signal: { aborted: false },
      appendUser: async () =>
        appendMessage(
          createSessionPayload({
            sessionId: 'session-a',
            workspaceId: WORKSPACE_ID,
            createdAt: '2026-12-28T00:00:00.000Z',
          }),
          { role: 'user', text: 'hello', now: '2026-12-28T00:00:00.000Z' },
        ),
      stream: async () => {
        throw new Error('socket reset');
      },
      streamError: () => createTransportError('Network'),
      persistFinal: async () => undefined,
    });
    expect(first.kind).toBe('settled');
    secrets.reads.length = 0;

    const retried = runner.lastTurn?.retry();
    expect(retried?.ok).toBe(true);
    if (retried === undefined || !retried.ok) {
      return;
    }
    const second = await runner.begin({
      identity: { sessionId: 'session-a', turnId: 'turn-2' },
      target: { ...target, provider: config.provider ?? edited.value },
      draft: '',
      now: '2026-12-28T00:01:00.000Z',
      signal: { aborted: false },
      accumulator: retried.turn,
      appendUser: async () =>
        appendMessage(
          createSessionPayload({
            sessionId: 'session-a',
            workspaceId: WORKSPACE_ID,
            createdAt: '2026-12-28T00:00:00.000Z',
          }),
          { role: 'user', text: 'hello', now: '2026-12-28T00:00:00.000Z' },
        ),
      stream: async () => {
        const prepared = await prepareChatStream({
          provider: edited.value,
          model,
          messages: [{ role: 'user', content: 'hello' }],
          thinking: { enabled: false },
          maxOutputTokens: 64,
          signal: { aborted: false } as unknown as AbortSignal,
          correlationId: 'turn-2',
          secretSource: secrets.source,
        });
        if (!prepared.ok) {
          return;
        }
        retryAttempts += 1;
      },
      streamError: () => createTransportError('Network'),
      persistFinal: async () => undefined,
    });
    expect(second.kind).toBe('settled');
    expect(secrets.reads).toEqual([]);
    expect(retryAttempts).toBe(0);
  });
});

describe('canonical destination identity', () => {
  it('reuses equivalent spelling but refuses path, host, protocol, id and key rotation changes', () => {
    const refA = secretRef('a'.repeat(16));
    const refB = secretRef('b'.repeat(16));
    const base = providerDocument({ baseUrl: ORIGIN_A, credentials: { apiKey: refA } });
    const equivalent: ProviderDocument = {
      ...base,
      baseUrl: 'HTTPS://API.OPENAI.COM:443/v1/',
    };
    const changedPath: ProviderDocument = { ...base, baseUrl: 'https://api.openai.com/v2' };
    const changedHost: ProviderDocument = {
      ...base,
      baseUrl: 'https://api.anthropic.com/v1',
    };
    const changedProtocol: ProviderDocument = { ...base, api: 'anthropic-messages' };
    const changedId: ProviderDocument = { ...base, id: 'provider-b' };
    const rotated = withProviderCredential(base, refB);

    expect(sameProviderDestination(base, equivalent)).toBe(true);
    expect(providerDestinationKey(base)).toEqual(providerDestinationKey(equivalent));
    expect(sameProviderLocation(base, equivalent)).toBe(true);
    expect(providerCredentialGeneration(base)).toBe(providerCredentialGeneration(equivalent));

    for (const changed of [changedPath, changedHost, changedProtocol, changedId]) {
      expect(sameProviderDestination(base, changed)).toBe(false);
      expect(providerDestinationKey(base).ok && providerDestinationKey(changed).ok).toBe(true);
      if (providerDestinationKey(base).ok && providerDestinationKey(changed).ok) {
        expect(providerDestinationKey(base)).not.toEqual(providerDestinationKey(changed));
      }
    }
    expect(sameProviderLocation(base, changedPath)).toBe(false);
    expect(sameProviderLocation(base, changedHost)).toBe(false);
    expect(sameProviderLocation(base, changedProtocol)).toBe(false);
    expect(sameProviderLocation(base, changedId)).toBe(false);

    expect(sameProviderLocation(base, rotated)).toBe(true);
    expect(sameProviderDestination(base, rotated)).toBe(false);
    expect(providerCredentialGeneration(base)).not.toBe(providerCredentialGeneration(rotated));
    const model = modelDocument();
    const keyBase = providerCheckKey(base, model);
    const keyRotated = providerCheckKey(rotated, model);
    expect(keyBase.ok && keyRotated.ok).toBe(true);
    if (keyBase.ok && keyRotated.ok) {
      expect(keyBase.value).not.toBe(keyRotated.value);
    }
  });

  it('keeps consent and stored reference for equivalent spelling through updateProvider', () => {
    const current = providerDocument({
      baseUrl: 'http://192.168.1.10:1234/v1',
      allowLanHttp: true,
    });
    const updated = updateProvider(current, { baseUrl: 'HTTP://192.168.1.10:1234/v1/' });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.value.baseUrl).toBe('http://192.168.1.10:1234/v1');
      expect(updated.value.allowLanHttp).toBe(true);
      expect(updated.value.credentials?.apiKey).toBe(current.credentials?.apiKey);
    }
  });
});

describe('expired and missing credential refusal paths', () => {
  it('fails Test, Probe and chat before dispatch when the referenced session secret is gone', async () => {
    const provider = providerDocument();
    const model = modelDocument();
    const config = resolvedConfig(provider, model);
    const reads: SecretRef[] = [];
    const source: SecretSource = {
      read: async (ref) => {
        reads.push(ref);
        throw new Error('session gone');
      },
    };
    const checks = fakeCheckTransport();
    const metadata = fakeMetadataTransport();
    const checkKey = providerCheckKey(provider, model);
    expect(checkKey.ok).toBe(true);
    if (!checkKey.ok) {
      return;
    }

    const tested = await testProvider({
      config,
      model,
      secretSource: source,
      transport: checks.transport,
      signal: { aborted: false } as unknown as AbortSignal,
      now: () => 0,
    });
    expect(tested.ok).toBe(false);
    const probed = await probeProvider({
      config,
      secretSource: source,
      metadata: metadata.transport,
      catalog: {
        get: async () => null,
        put: async (catalog, _expectedRevision) => ({ catalog, revision: 1 }),
      },
      signal: { aborted: false } as unknown as AbortSignal,
      now: () => 0,
      testPassed: true,
      testedCheckKey: checkKey.value,
    });
    expect(probed.ok).toBe(false);
    const prepared = await prepareChatStream({
      provider,
      model,
      messages: [{ role: 'user', content: 'hello' }],
      thinking: { enabled: false },
      maxOutputTokens: 64,
      signal: { aborted: false } as unknown as AbortSignal,
      correlationId: 'turn-1',
      secretSource: source,
    });
    expect(prepared.ok).toBe(false);
    expect(checks.requests).toEqual([]);
    expect(metadata.requests).toEqual([]);
    expect(reads.length).toBe(3);
    expect(JSON.stringify(tested)).not.toContain('sref_');
    expect(JSON.stringify(probed)).not.toContain('sref_');
    expect(JSON.stringify(prepared)).not.toContain('sref_');
  });
});

describe('late Test correlation guard', () => {
  it('refuses Probe when the captured Test key belongs to another configuration', async () => {
    const oldProvider = providerDocument({ baseUrl: ORIGIN_A });
    const edited = updateProvider(oldProvider, { baseUrl: ORIGIN_B });
    expect(edited.ok).toBe(true);
    if (!edited.ok) {
      return;
    }
    const model = modelDocument();
    const oldKey = providerCheckKey(oldProvider, model);
    expect(oldKey.ok).toBe(true);
    if (!oldKey.ok) {
      return;
    }
    // A new key is issued for the edited destination, simulating a confirmed
    // save followed by a late result from the previous Test.
    const refB = secretRef('b'.repeat(16));
    const confirmed = withProviderCredential(edited.value, refB);
    const config = resolvedConfig(confirmed, model);
    const secrets = fakeSecretSource();
    const metadata = fakeMetadataTransport();

    const result = await probeProvider({
      config,
      secretSource: secrets.source,
      metadata: metadata.transport,
      catalog: {
        get: async () => null,
        put: async (catalog, _expectedRevision) => ({ catalog, revision: 1 }),
      },
      signal: { aborted: false } as unknown as AbortSignal,
      now: () => 0,
      testPassed: true,
      testedCheckKey: oldKey.value,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ProbeRequiresTest');
    }
    expect(secrets.reads).toEqual([]);
    expect(metadata.requests).toEqual([]);
  });

  it('allows Probe when the captured Test key still matches the current configuration', async () => {
    const provider = providerDocument();
    const model = modelDocument();
    const key = providerCheckKey(provider, model);
    expect(key.ok).toBe(true);
    if (!key.ok) {
      return;
    }
    const secrets = fakeSecretSource();
    const metadata = fakeMetadataTransport();
    const result = await probeProvider({
      config: resolvedConfig(provider, model),
      secretSource: secrets.source,
      metadata: metadata.transport,
      catalog: {
        get: async () => null,
        put: async (catalog, _expectedRevision) => ({ catalog, revision: 1 }),
      },
      signal: { aborted: false } as unknown as AbortSignal,
      now: () => 0,
      testPassed: true,
      testedCheckKey: key.value,
    });
    expect(result.ok).toBe(true);
    expect(metadata.requests).toHaveLength(1);
  });
});

describe('credential issuance, commit and cleanup', () => {
  interface SaveHarness {
    readonly events: string[];
    readonly issued: Array<{ readonly ref: SecretRef; readonly persistent: boolean }>;
    readonly revoked: SecretRef[];
    readonly revokeProviderCalls: SecretRef[][];
    readonly store: ProviderCatalogWriter;
    readonly secrets: ProviderSecretOperations;
    readonly catalogAfter: () => ConfigCatalog;
  }

  function saveHarness(
    options: {
      readonly failPut?: unknown;
      readonly failRevokeNew?: boolean;
      readonly failRevokeProvider?: boolean;
    } = {},
  ): SaveHarness {
    const events: string[] = [];
    const issued: Array<{ readonly ref: SecretRef; readonly persistent: boolean }> = [];
    const revoked: SecretRef[] = [];
    const revokeProviderCalls: SecretRef[][] = [];
    let storedCatalog: ConfigCatalog = { schemaVersion: 1, providers: [], models: [] };
    let counter = 0;
    const nextRef = (): SecretRef => {
      counter += 1;
      return secretRef(String.fromCharCode(97 + (counter % 26)).repeat(16));
    };
    return {
      events,
      issued,
      revoked,
      revokeProviderCalls,
      catalogAfter: () => storedCatalog,
      store: {
        put: async (catalog, expectedRevision) => {
          events.push(`put:${String(expectedRevision)}`);
          if (options.failPut !== undefined) {
            throw options.failPut;
          }
          storedCatalog = catalog;
          return { catalog, revision: (expectedRevision ?? 0) + 1 };
        },
      },
      secrets: {
        issueSession: async (_bytes) => {
          const ref = nextRef();
          events.push('issue:session');
          issued.push({ ref, persistent: false });
          return ref;
        },
        issuePersistent: async (_bytes) => {
          const ref = nextRef();
          events.push('issue:persistent');
          issued.push({ ref, persistent: true });
          return ref;
        },
        revoke: async (ref) => {
          events.push('revoke:new');
          if (options.failRevokeNew === true) {
            throw new Error('revoke new failed');
          }
          revoked.push(ref);
        },
        revokeProvider: async (refs) => {
          events.push('revoke:old');
          if (options.failRevokeProvider === true) {
            throw new Error('revoke old failed');
          }
          revokeProviderCalls.push([...refs]);
        },
      },
    };
  }

  it('detaches credentials on a blank-key destination edit and revokes the old slot only after commit', async () => {
    const oldRef = secretRef('a'.repeat(16));
    const current = providerDocument({
      baseUrl: 'http://192.168.1.10:1234/v1',
      allowLanHttp: true,
      credentials: { apiKey: oldRef },
    });
    const edited = updateProvider(current, { baseUrl: 'http://192.168.1.10:1234/v2' });
    expect(edited.ok).toBe(true);
    if (!edited.ok) {
      return;
    }
    const harness = saveHarness();
    const result = await saveProviderWithCredential({
      catalog: catalogValue(current, modelDocument()),
      expectedRevision: 4,
      currentProvider: current,
      nextProvider: edited.value,
      secret: null,
      store: harness.store,
      secrets: harness.secrets,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.recovery).toEqual({ status: 'clean' });
    expect(result.provider.baseUrl).toBe('http://192.168.1.10:1234/v2');
    expect(result.provider.allowLanHttp).toBe(false);
    expect(result.provider.credentials).toBeUndefined();
    expect(harness.issued).toEqual([]);
    expect(harness.events).toEqual(['put:4', 'revoke:old']);
    expect(harness.revokeProviderCalls).toEqual([[oldRef]]);
    expect(harness.revoked).toEqual([]);
  });

  it('rotates a key, saves against expected revision, zeroes bytes and revokes only the old slot after commit', async () => {
    const oldRef = secretRef('a'.repeat(16));
    const current = providerDocument({ baseUrl: ORIGIN_A, credentials: { apiKey: oldRef } });
    const harness = saveHarness();
    const bytes = Uint8Array.from([115, 101, 99, 114, 101, 116]);
    const result = await saveProviderWithCredential({
      catalog: catalogValue(current, modelDocument()),
      expectedRevision: 7,
      currentProvider: current,
      nextProvider: updateProvider(current, { name: 'Renamed' }).ok
        ? (updateProvider(current, { name: 'Renamed' }) as { ok: true; value: ProviderDocument })
            .value
        : current,
      secret: { bytes, mode: 'encrypted' },
      store: harness.store,
      secrets: harness.secrets,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const newRef = harness.issued[0]?.ref;
    expect(newRef).toBeDefined();
    expect(harness.issued).toHaveLength(1);
    expect(harness.issued[0]?.persistent).toBe(true);
    expect(result.provider.credentials?.apiKey).toBe(newRef);
    expect(harness.events).toEqual(['issue:persistent', 'put:7', 'revoke:old']);
    expect(harness.revokeProviderCalls).toEqual([[oldRef]]);
    expect(harness.revoked).toEqual([]);
    expect(bytes.every((byte) => byte === 0)).toBe(true);
    expect(harness.catalogAfter().providers[0]?.credentials?.apiKey).toBe(newRef);
  });

  it('revokes only the new slot when the expected-revision save conflicts', async () => {
    const oldRef = secretRef('a'.repeat(16));
    const current = providerDocument({ baseUrl: ORIGIN_A, credentials: { apiKey: oldRef } });
    const conflict = Object.assign(new Error('conflict'), { code: 'Conflict' });
    const harness = saveHarness({ failPut: conflict });
    const bytes = Uint8Array.from([115, 101, 99, 114, 101, 116]);
    const result = await saveProviderWithCredential({
      catalog: catalogValue(current, modelDocument()),
      expectedRevision: 2,
      currentProvider: current,
      nextProvider: updateProvider(current, { name: 'Renamed' }).ok
        ? (updateProvider(current, { name: 'Renamed' }) as { ok: true; value: ProviderDocument })
            .value
        : current,
      secret: { bytes, mode: 'session' },
      store: harness.store,
      secrets: harness.secrets,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const newRef = harness.issued[0]?.ref;
    expect(newRef).toBeDefined();
    expect(result.error).toBe(conflict);
    expect(result.recovery).toEqual({ status: 'clean' });
    expect(harness.revoked).toEqual([newRef]);
    expect(harness.revokeProviderCalls).toEqual([]);
    expect(harness.events).toEqual(['issue:session', 'put:2', 'revoke:new']);
    expect(bytes.every((byte) => byte === 0)).toBe(true);
    expect(harness.catalogAfter().providers).toEqual([]);
  });

  it('reports a redacted recovery state when new-slot cleanup fails', async () => {
    const oldRef = secretRef('a'.repeat(16));
    const current = providerDocument({ baseUrl: ORIGIN_A, credentials: { apiKey: oldRef } });
    const conflict = Object.assign(new Error('conflict'), { code: 'Conflict' });
    const harness = saveHarness({ failPut: conflict, failRevokeNew: true });
    const bytes = Uint8Array.from([115, 101, 99, 114, 101, 116]);
    const result = await saveProviderWithCredential({
      catalog: catalogValue(current, modelDocument()),
      expectedRevision: 2,
      currentProvider: current,
      nextProvider: current,
      secret: { bytes, mode: 'session' },
      store: harness.store,
      secrets: harness.secrets,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.recovery).toEqual({
      status: 'failed',
      phase: 'new-slot',
      messageKey: 'providers.cleanupFailedUnsaved',
    });
    expect(harness.revokeProviderCalls).toEqual([]);
    const serialized = JSON.stringify(result.recovery);
    expect(serialized).not.toContain('sref_');
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain(oldRef);
  });

  it('reports a redacted recovery state when old-slot cleanup fails after commit', async () => {
    const oldRef = secretRef('a'.repeat(16));
    const replacementRef = secretRef('b'.repeat(16));
    const current = providerDocument({ baseUrl: ORIGIN_A, credentials: { apiKey: oldRef } });
    const nextProvider = withProviderCredential(current, replacementRef);
    const harness = saveHarness({ failRevokeProvider: true });
    const result = await saveProviderWithCredential({
      catalog: catalogValue(current, modelDocument()),
      expectedRevision: 3,
      currentProvider: current,
      nextProvider,
      secret: null,
      store: harness.store,
      secrets: harness.secrets,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.revision).toBe(4);
    expect(result.recovery).toEqual({
      status: 'failed',
      phase: 'old-slot',
      messageKey: 'providers.cleanupFailedSaved',
    });
    expect(harness.catalogAfter().providers[0]?.credentials?.apiKey).toBe(replacementRef);
    const serialized = JSON.stringify(result.recovery);
    expect(serialized).not.toContain('sref_');
    expect(serialized).not.toContain(oldRef);
    expect(serialized).not.toContain(replacementRef);
  });

  it('never revokes an old slot still referenced by another provider', async () => {
    const sharedRef = secretRef('a'.repeat(16));
    const current = providerDocument({ baseUrl: ORIGIN_A, credentials: { apiKey: sharedRef } });
    const other = providerDocument({
      id: 'provider-b',
      name: 'Provider B',
      baseUrl: 'https://api.anthropic.com/v1',
      api: 'anthropic-messages',
      credentials: { apiKey: sharedRef },
    });
    const edited = updateProvider(current, { baseUrl: ORIGIN_B });
    expect(edited.ok).toBe(true);
    if (!edited.ok) {
      return;
    }
    const harness = saveHarness();
    const result = await saveProviderWithCredential({
      catalog: { schemaVersion: 1, providers: [current, other], models: [] },
      expectedRevision: 5,
      currentProvider: current,
      nextProvider: edited.value,
      secret: null,
      store: harness.store,
      secrets: harness.secrets,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(harness.revokeProviderCalls).toEqual([]);
    expect(result.recovery).toEqual({ status: 'clean' });
  });

  it('cleanup after commit follows the same unreferenced rule', async () => {
    const ref = secretRef('a'.repeat(16));
    const provider = providerDocument({ credentials: { apiKey: ref } });
    const harness = saveHarness();
    const recovery = await cleanupProviderSecretsAfterCommit(
      { schemaVersion: 1, providers: [], models: [] },
      [ref],
      harness.secrets,
    );
    expect(recovery).toEqual({ status: 'clean' });
    expect(harness.revokeProviderCalls).toEqual([[ref]]);
    expect(providerCredentialGeneration(provider)).not.toBe('gen-none');
  });
});
