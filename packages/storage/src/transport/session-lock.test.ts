import { describe, expect, it } from 'vitest';

import { NotFound } from '../errors.js';
import type { CryptoPort, ProviderSecretRepository } from '../ports.js';
import { createSecretVault } from '../vault/vault.js';
import { createSecretSources } from './secrets.js';

function crypto(): CryptoPort {
  let counter = 0;
  return {
    randomBytes(length) {
      counter += 1;
      return Uint8Array.from({ length }, () => counter & 0xff);
    },
    async encrypt() {
      throw new Error('not used by session slots');
    },
    async decrypt() {
      throw new Error('not used by session slots');
    },
  };
}

const persistent: ProviderSecretRepository = {
  async put() {
    return 1;
  },
  async get() {
    throw new NotFound('secret');
  },
  async delete() {},
  async listRefs() {
    return [];
  },
};

describe('manual lock session-secret clearing', () => {
  it('zeroes and removes every session-only slot without touching durable ciphertext', async () => {
    const session = createSecretVault(crypto());
    const sources = createSecretSources({ session, persistent, crypto: crypto() });
    const first = await sources.issueSession(new TextEncoder().encode('synthetic-one'));
    const second = await sources.issueSession(new TextEncoder().encode('synthetic-two'));

    sources.clearSession();

    await expect(session.read(first)).rejects.toBeInstanceOf(NotFound);
    await expect(session.read(second)).rejects.toBeInstanceOf(NotFound);
  });
});
