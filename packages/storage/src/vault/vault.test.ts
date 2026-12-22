import { describe, expect, it } from 'vitest';

import {
  NotFound,
  RecordAuthenticationFailed,
  VaultCorrupted,
  VaultLocked,
  WrongPassphrase,
} from '../errors.js';
import type {
  CryptoPort,
  EncryptedRecord,
  KdfDeriveInput,
  KdfPort,
  SecureKeyStore,
} from '../ports.js';
import { decodeBase64Url, encodeBase64Url } from './base64url.js';
import {
  VAULT_KDF_ITERATIONS,
  VAULT_VERIFIER_CHECK_VALUE,
  VAULT_WRAP_AAD,
  parseVaultEnvelope,
  type EnvelopeCiphertext,
  type PassphraseVaultEnvelope,
} from './envelope.js';
import {
  DEFAULT_PASSPHRASES,
  MIN_PASSPHRASE_CODE_POINTS,
  PassphrasePolicyError,
  VAULT_RESET_CONFIRMATION,
  VaultConfirmationError,
  VaultImpl,
  createSecretVault,
  createVault,
  type VaultPersistence,
} from './vault.js';

// ---------------------------------------------------------------------------
// Test ports
// ---------------------------------------------------------------------------

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function seedOf(parts: readonly Uint8Array[]): number {
  let hash = 2166136261;
  for (const part of parts) {
    for (const byte of part) {
      hash ^= byte;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
  }
  return hash === 0 ? 1 : hash;
}

function nextState(state: number): number {
  let value = state;
  value ^= value << 13;
  value >>>= 0;
  value ^= value >>> 17;
  value ^= value << 5;
  value >>>= 0;
  return value;
}

function stream(seed: number, length: number): Uint8Array {
  const output = new Uint8Array(length);
  let state = seed;
  for (let index = 0; index < length; index += 1) {
    state = nextState(state);
    output[index] = state & 0xff;
  }
  return output;
}

function xor(left: Uint8Array, right: Uint8Array): Uint8Array {
  const output = new Uint8Array(left.length);
  for (let index = 0; index < left.length; index += 1) {
    output[index] = left[index]! ^ right[index]!;
  }
  return output;
}

function tagOf(parts: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(16);
  let state = seedOf(parts);
  for (let index = 0; index < output.length; index += 1) {
    state = nextState(state);
    output[index] = state & 0xff;
  }
  return output;
}

function equal(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index]! ^ right[index]!;
  }
  return difference === 0;
}

/**
 * Deterministic AES-GCM-shaped fake: a keyed stream plus an authenticating
 * tag. It is not cryptography; it only proves the vault's state machine and
 * error mapping without a platform adapter.
 */
class FakeCrypto implements CryptoPort {
  private counter = 0;

  randomBytes(length: number): Uint8Array {
    const output = new Uint8Array(length);
    for (let index = 0; index < length; index += 1) {
      output[index] = this.counter & 0xff;
      this.counter = (this.counter + 1) >>> 0;
    }
    return output;
  }

  async encrypt(input: {
    key: Uint8Array;
    plaintext: Uint8Array;
    aad: Uint8Array;
  }): Promise<EncryptedRecord> {
    const nonce = this.randomBytes(12);
    const ciphertext = xor(
      input.plaintext,
      stream(seedOf([input.key, nonce, input.aad]), input.plaintext.length),
    );
    return { nonce, ciphertext, tag: tagOf([input.key, nonce, input.aad, ciphertext]) };
  }

  async decrypt(input: {
    key: Uint8Array;
    nonce: Uint8Array;
    ciphertext: Uint8Array;
    tag: Uint8Array;
    aad: Uint8Array;
  }): Promise<Uint8Array> {
    const expected = tagOf([input.key, input.nonce, input.aad, input.ciphertext]);
    if (!equal(expected, input.tag)) {
      throw new Error('authentication failed');
    }
    return xor(
      input.ciphertext,
      stream(seedOf([input.key, input.nonce, input.aad]), input.ciphertext.length),
    );
  }
}

/** Deterministic PBKDF2-shaped fake that records every derivation input. */
class FakeKdf implements KdfPort {
  readonly calls: { passphrase: string; salt: Uint8Array; iterations: number }[] = [];
  readonly keys: Uint8Array[] = [];

  async deriveKey(input: KdfDeriveInput): Promise<Uint8Array> {
    this.calls.push({
      passphrase: input.passphrase,
      salt: new Uint8Array(input.salt),
      iterations: input.iterations,
    });
    const key = stream(
      seedOf([utf8(input.passphrase), input.salt, utf8(String(input.iterations))]),
      32,
    );
    this.keys.push(new Uint8Array(key));
    return key;
  }
}

/** WebCrypto-backed PBKDF2 port used to check published vectors. */
const webcryptoKdf: KdfPort = {
  async deriveKey({ passphrase, salt, iterations }) {
    const subtle = globalThis.crypto?.subtle;
    if (subtle === undefined) {
      throw new Error('WebCrypto unavailable');
    }
    const key = await subtle.importKey('raw', utf8(passphrase) as BufferSource, 'PBKDF2', false, [
      'deriveBits',
    ]);
    const bits = await subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
      key,
      256,
    );
    return new Uint8Array(bits);
  },
};

class MemoryPersistence implements VaultPersistence {
  envelope: string | undefined;
  version: number | undefined;
  clears = 0;

  async readEnvelope(): Promise<string | undefined> {
    return this.envelope;
  }

  async writeEnvelope(envelope: string, version: number): Promise<void> {
    this.envelope = envelope;
    this.version = version;
  }

  async clear(): Promise<void> {
    this.envelope = undefined;
    this.version = undefined;
    this.clears += 1;
  }
}

class MemoryKeyStore implements SecureKeyStore {
  readonly keys = new Map<string, Uint8Array>();

  async get(keyId: string): Promise<Uint8Array | null> {
    const value = this.keys.get(keyId);
    return value === undefined ? null : new Uint8Array(value);
  }

  async set(keyId: string, key: Uint8Array): Promise<void> {
    this.keys.set(keyId, new Uint8Array(key));
  }

  async delete(keyId: string): Promise<void> {
    this.keys.delete(keyId);
  }
}

const PASSPHRASE = 'correct horse battery staple';

function setup(): {
  crypto: FakeCrypto;
  kdf: FakeKdf;
  persistence: MemoryPersistence;
  keyStore: MemoryKeyStore;
  vault: VaultImpl;
} {
  const crypto = new FakeCrypto();
  const kdf = new FakeKdf();
  const persistence = new MemoryPersistence();
  const keyStore = new MemoryKeyStore();
  const vault = new VaultImpl({ crypto, kdf, persistence, keyStore });
  return { crypto, kdf, persistence, keyStore, vault };
}

function flipCiphertext(field: EnvelopeCiphertext): EnvelopeCiphertext {
  const bytes = decodeBase64Url(field.ciphertext);
  bytes[0] = bytes[0]! ^ 0x01;
  return { ...field, ciphertext: encodeBase64Url(bytes) };
}

// ---------------------------------------------------------------------------
// Passphrase policy
// ---------------------------------------------------------------------------

describe('passphrase policy', () => {
  const refused: readonly (readonly [string, string])[] = [
    ['empty', ''],
    ['whitespace only', '   \t\n'],
    ['eleven code points', 'abcdefghijk'],
    ['eleven emoji', '😀😀😀😀😀😀😀😀😀😀😀'],
    ...DEFAULT_PASSPHRASES.map((value) => [value, value] as const),
    ['default with padding', '  password  '],
    ['default in another case', 'PassPhrase'],
  ];

  it.each(refused)('refuses %s', async (_label, passphrase) => {
    const { vault } = setup();
    await expect(
      vault.create({ keySource: 'passphrase', passphrase }, passphrase),
    ).rejects.toBeInstanceOf(PassphrasePolicyError);
  });

  it('accepts exactly the minimum number of code points and never trims', async () => {
    const { vault } = setup();
    const exactly = 'abcdefghijkl';
    expect([...exactly].length).toBe(MIN_PASSPHRASE_CODE_POINTS);
    await vault.create({ keySource: 'passphrase', passphrase: exactly }, exactly);
    expect(vault.state).toBe('unlocked');

    const padded = '  abcdefghij  ';
    const other = setup();
    await other.vault.create({ keySource: 'passphrase', passphrase: padded }, padded);
    expect(other.vault.state).toBe('unlocked');
  });

  it('counts Unicode code points, not UTF-16 units', async () => {
    const { vault } = setup();
    const twelveEmoji = '😀😀😀😀😀😀😀😀😀😀😀😀';
    expect(twelveEmoji.length).toBe(24);
    await vault.create({ keySource: 'passphrase', passphrase: twelveEmoji }, twelveEmoji);
    expect(vault.state).toBe('unlocked');
  });

  it('never puts the passphrase in the error', async () => {
    const { vault } = setup();
    const weak = 'weak-passphrase-value';
    try {
      await vault.create({ keySource: 'passphrase', passphrase: weak }, weak);
      expect.unreachable('expected a policy refusal');
    } catch (error) {
      const surfaces = [
        (error as Error).message,
        (error as Error).name,
        (error as Error).stack ?? '',
        JSON.stringify(error),
      ].join('\n');
      expect(surfaces).not.toContain(weak);
    }
  });
});

// ---------------------------------------------------------------------------
// Create / confirm / unlock
// ---------------------------------------------------------------------------

describe('vault creation and unlock', () => {
  it('creates a v1 passphrase envelope and encrypts under the derived key', async () => {
    const { vault, persistence } = setup();
    await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);

    expect(vault.state).toBe('unlocked');
    expect(persistence.version).toBe(1);
    const envelope = parseVaultEnvelope(persistence.envelope!);
    expect(envelope.version).toBe(1);
    expect(envelope.keySource).toBe('passphrase');
    if (envelope.keySource !== 'passphrase') {
      throw new Error('expected a passphrase envelope');
    }
    expect(envelope.kdf.id).toBe('PBKDF2-HMAC-SHA-256');
    expect(decodeBase64Url(envelope.kdf.salt)).toHaveLength(16);
    expect(envelope.kdf.iterations).toBe(VAULT_KDF_ITERATIONS);
    expect(envelope.wrap.aad).toBe(VAULT_WRAP_AAD);
    expect(decodeBase64Url(envelope.wrap.wrappedDataKey)).toHaveLength(32);
    expect(decodeBase64Url(envelope.verifier.ciphertext)).toHaveLength(
      VAULT_VERIFIER_CHECK_VALUE.length,
    );

    const aad = utf8('pi-mobile:workspace:ws-1:1');
    const record = await vault.encrypt({ plaintext: utf8('secret payload'), aad });
    await expect(
      vault.decrypt({
        nonce: record.nonce,
        ciphertext: record.ciphertext,
        tag: record.tag,
        aad,
      }),
    ).resolves.toEqual(utf8('secret payload'));
  });

  it('requires an exact confirmation before writing anything', async () => {
    const { vault, persistence } = setup();
    await expect(
      vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }),
    ).rejects.toBeInstanceOf(VaultConfirmationError);
    await expect(
      vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, `${PASSPHRASE} `),
    ).rejects.toBeInstanceOf(VaultConfirmationError);
    expect(persistence.envelope).toBeUndefined();
    expect(vault.state).toBe('new');
  });

  it('accepts the confirmation on the options object too', async () => {
    const { vault } = setup();
    await vault.create({
      keySource: 'passphrase',
      passphrase: PASSPHRASE,
      confirmation: PASSPHRASE,
    } as never);
    expect(vault.state).toBe('unlocked');
  });

  it('refuses to create over an existing vault', async () => {
    const { vault } = setup();
    await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    await expect(
      vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE),
    ).rejects.toMatchObject({ code: 'VaultAlreadyInitialized' });
  });

  it('creates and reopens a secure-store vault with the durable key', async () => {
    const { vault, persistence, keyStore } = setup();
    await vault.create({ keySource: 'secure-store', keyHandle: 'pi-mobile.vault.v1' });
    expect(keyStore.keys.has('pi-mobile.vault.v1')).toBe(true);
    const envelope = parseVaultEnvelope(persistence.envelope!);
    expect(envelope.keySource).toBe('secure-store');

    vault.lock();
    expect(vault.state).toBe('locked');
    await vault.unlock({ keySource: 'secure-store', keyHandle: 'pi-mobile.vault.v1' });
    expect(vault.state).toBe('unlocked');
  });

  it('fails closed when the secure-store key is missing', async () => {
    const { vault, keyStore } = setup();
    await vault.create({ keySource: 'secure-store', keyHandle: 'handle-1' });
    keyStore.keys.clear();
    vault.lock();
    await expect(
      vault.unlock({ keySource: 'secure-store', keyHandle: 'handle-1' }),
    ).rejects.toMatchObject({ code: 'VaultUnavailable', reason: 'missing-key' });
    expect(vault.state).toBe('locked');
  });
});

// ---------------------------------------------------------------------------
// Native composition
// ---------------------------------------------------------------------------

describe('native composition (no KDF)', () => {
  it('refuses passphrase creation instead of falling back to a weaker derivation', async () => {
    const persistence = new MemoryPersistence();
    const vault = new VaultImpl({ crypto: new FakeCrypto(), persistence });
    await expect(
      vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE),
    ).rejects.toMatchObject({ code: 'VaultUnavailable', reason: 'no-kdf' });
    expect(persistence.envelope).toBeUndefined();
  });

  it('refuses passphrase unlock of an existing envelope', async () => {
    const { crypto, persistence } = setup();
    const creator = new VaultImpl({ crypto, kdf: new FakeKdf(), persistence });
    await creator.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);

    const native = new VaultImpl({ crypto, persistence });
    await expect(
      native.unlock({ keySource: 'passphrase', passphrase: PASSPHRASE }),
    ).rejects.toMatchObject({ code: 'VaultUnavailable', reason: 'no-kdf' });
    expect(native.state).toBe('locked');
  });
});

// ---------------------------------------------------------------------------
// Wrong passphrase / corruption
// ---------------------------------------------------------------------------

describe('unlock failures', () => {
  it('reports WrongPassphrase only when the wrapped key cannot be unwrapped', async () => {
    const { vault } = setup();
    await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    vault.lock();
    await expect(
      vault.unlock({ keySource: 'passphrase', passphrase: 'a different passphrase' }),
    ).rejects.toBeInstanceOf(WrongPassphrase);
    expect(vault.state).toBe('locked');

    await vault.unlock({ keySource: 'passphrase', passphrase: PASSPHRASE });
    expect(vault.state).toBe('unlocked');
  });

  it('reports VaultCorrupted, never WrongPassphrase, for a broken verifier', async () => {
    const { vault, persistence } = setup();
    await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    const envelope = parseVaultEnvelope(persistence.envelope!) as PassphraseVaultEnvelope;
    persistence.envelope = JSON.stringify({
      ...envelope,
      verifier: flipCiphertext(envelope.verifier),
    });
    vault.lock();
    await expect(
      vault.unlock({ keySource: 'passphrase', passphrase: PASSPHRASE }),
    ).rejects.toBeInstanceOf(VaultCorrupted);
    expect(vault.state).toBe('locked');
  });

  it('reports RecordAuthenticationFailed for a tampered record', async () => {
    const { vault } = setup();
    await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    const aad = utf8('aad');
    const record = await vault.encrypt({ plaintext: utf8('payload'), aad });

    const flipped = new Uint8Array(record.ciphertext);
    flipped[0] = flipped[0]! ^ 0xff;
    await expect(
      vault.decrypt({ nonce: record.nonce, ciphertext: flipped, tag: record.tag, aad }),
    ).rejects.toBeInstanceOf(RecordAuthenticationFailed);

    await expect(
      vault.decrypt({
        nonce: record.nonce,
        ciphertext: record.ciphertext,
        tag: record.tag,
        aad: utf8('other aad'),
      }),
    ).rejects.toBeInstanceOf(RecordAuthenticationFailed);
  });
});

// ---------------------------------------------------------------------------
// Lock
// ---------------------------------------------------------------------------

describe('lock', () => {
  it('drops the key and refuses every later operation', async () => {
    const { vault } = setup();
    await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    vault.lock();
    expect(vault.state).toBe('locked');
    await expect(vault.encrypt({ plaintext: utf8('x'), aad: utf8('a') })).rejects.toBeInstanceOf(
      VaultLocked,
    );
    await expect(
      vault.decrypt({
        nonce: new Uint8Array(12),
        ciphertext: utf8('x'),
        tag: new Uint8Array(16),
        aad: utf8('a'),
      }),
    ).rejects.toBeInstanceOf(VaultLocked);
  });
});

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------

describe('reset', () => {
  it('requires the explicit token and leaves the envelope untouched otherwise', async () => {
    const { vault, persistence } = setup();
    await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    await expect(vault.reset('reset')).rejects.toBeInstanceOf(VaultConfirmationError);
    await expect(vault.reset('')).rejects.toBeInstanceOf(VaultConfirmationError);
    expect(persistence.envelope).toBeDefined();
    expect(vault.state).toBe('unlocked');
  });

  it('removes the envelope and ciphertext and returns to the new state', async () => {
    const { vault, persistence } = setup();
    await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    await vault.reset(VAULT_RESET_CONFIRMATION);
    expect(persistence.envelope).toBeUndefined();
    expect(persistence.clears).toBe(1);
    expect(vault.state).toBe('new');
    await expect(vault.encrypt({ plaintext: utf8('x'), aad: utf8('a') })).rejects.toBeInstanceOf(
      VaultLocked,
    );
  });

  it('deletes the mobile secure-store key too', async () => {
    const { vault, keyStore, persistence } = setup();
    await vault.create({ keySource: 'secure-store', keyHandle: 'handle-2' });
    expect(keyStore.keys.has('handle-2')).toBe(true);
    await vault.reset(VAULT_RESET_CONFIRMATION);
    expect(keyStore.keys.has('handle-2')).toBe(false);
    expect(persistence.envelope).toBeUndefined();
    expect(vault.state).toBe('new');
  });
});

// ---------------------------------------------------------------------------
// Envelope fail-closed parsing
// ---------------------------------------------------------------------------

describe('envelope refusal', () => {
  async function validEnvelope(): Promise<string> {
    const { vault, persistence } = setup();
    await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    return persistence.envelope!;
  }

  it('refuses a newer envelope version', async () => {
    const base = JSON.parse(await validEnvelope()) as Record<string, unknown>;
    const persistence = new MemoryPersistence();
    persistence.envelope = JSON.stringify({ ...base, version: 2 });
    const vault = new VaultImpl({ crypto: new FakeCrypto(), kdf: new FakeKdf(), persistence });
    await expect(vault.load()).rejects.toBeInstanceOf(VaultCorrupted);
  });

  it('refuses unknown fields, key sources and KDF parameter ranges', async () => {
    const base = JSON.parse(await validEnvelope()) as Record<string, unknown>;
    const kdf = base['kdf'] as Record<string, unknown>;
    const wrap = base['wrap'] as Record<string, unknown>;
    const variants: unknown[] = [
      { ...base, keySource: 'unknown' },
      { ...base, extra: true },
      { ...base, kdf: { ...kdf, iterations: 1 } },
      { ...base, kdf: { ...kdf, iterations: 100_000_000 } },
      { ...base, kdf: { ...kdf, iterations: 600_000.5 } },
      { ...base, kdf: { ...kdf, id: 'scrypt' } },
      { ...base, kdf: { ...kdf, salt: 'AAAA' } },
      { ...base, kdf: { ...kdf, salt: 'not*base64' } },
      { ...base, wrap: { ...wrap, aad: 'pi-mobile:vault:v1:other' } },
      { ...base, wrap: { ...wrap, wrappedDataKey: encodeBase64Url(new Uint8Array(31)) } },
      { ...base, verifier: { nonce: 'AAAA', ciphertext: 'AAAA', tag: 'AAAA' } },
      { ...base, version: '1' },
    ];

    for (const variant of variants) {
      const persistence = new MemoryPersistence();
      persistence.envelope = JSON.stringify(variant);
      const vault = new VaultImpl({ crypto: new FakeCrypto(), kdf: new FakeKdf(), persistence });
      await expect(vault.load(), JSON.stringify(variant)).rejects.toBeInstanceOf(VaultCorrupted);
    }
  });

  it('refuses malformed JSON and non-object envelopes', async () => {
    for (const raw of ['', '{', 'null', '[]', '"text"', '1']) {
      const persistence = new MemoryPersistence();
      persistence.envelope = raw;
      const vault = new VaultImpl({ crypto: new FakeCrypto(), kdf: new FakeKdf(), persistence });
      await expect(vault.load(), raw).rejects.toBeInstanceOf(VaultCorrupted);
    }
  });

  it('refuses an invalid secure-store key handle', async () => {
    const { vault, persistence } = setup();
    await vault.create({ keySource: 'secure-store', keyHandle: 'handle-3' });
    const base = JSON.parse(persistence.envelope!) as Record<string, unknown>;
    for (const keyHandle of ['', 'has space', 'x'.repeat(129), 42]) {
      persistence.envelope = JSON.stringify({ ...base, keyHandle });
      const reopened = new VaultImpl({ crypto: new FakeCrypto(), persistence });
      await expect(reopened.load(), String(keyHandle)).rejects.toBeInstanceOf(VaultCorrupted);
    }
  });
});

// ---------------------------------------------------------------------------
// Absent crypto
// ---------------------------------------------------------------------------

describe('absent crypto', () => {
  it('refuses to create rather than storing plaintext', async () => {
    const persistence = new MemoryPersistence();
    const vault = new VaultImpl({ kdf: new FakeKdf(), persistence });
    await expect(
      vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE),
    ).rejects.toMatchObject({ code: 'VaultUnavailable', reason: 'crypto-unavailable' });
    expect(persistence.envelope).toBeUndefined();
  });

  it('refuses to unlock an existing envelope', async () => {
    const { persistence, kdf } = setup();
    const creator = new VaultImpl({ crypto: new FakeCrypto(), kdf, persistence });
    await creator.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);

    const noCrypto = new VaultImpl({ kdf, persistence });
    await expect(
      noCrypto.unlock({ keySource: 'passphrase', passphrase: PASSPHRASE }),
    ).rejects.toMatchObject({ code: 'VaultUnavailable', reason: 'crypto-unavailable' });
  });
});

// ---------------------------------------------------------------------------
// PBKDF2 vectors and KEK re-derivation
// ---------------------------------------------------------------------------

describe('PBKDF2-HMAC-SHA-256', () => {
  it('matches published vectors through the WebCrypto port', async () => {
    const vectors: readonly (readonly [number, string])[] = [
      [1, '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b'],
      [2, 'ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43'],
      [4096, 'c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a'],
    ];
    for (const [iterations, expected] of vectors) {
      const derived = await webcryptoKdf.deriveKey({
        passphrase: 'password',
        salt: ascii('salt'),
        iterations,
      });
      expect(hex(derived)).toBe(expected);
    }
  });

  it('re-derives the same KEK from the envelope salt and iterations', async () => {
    const { vault, kdf, persistence } = setup();
    await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    const envelope = parseVaultEnvelope(persistence.envelope!) as PassphraseVaultEnvelope;
    const createdKey = kdf.keys[0]!;

    vault.lock();
    await vault.unlock({ keySource: 'passphrase', passphrase: PASSPHRASE });

    const last = kdf.calls[kdf.calls.length - 1]!;
    expect([...last.salt]).toEqual([...decodeBase64Url(envelope.kdf.salt)]);
    expect(last.iterations).toBe(envelope.kdf.iterations);
    expect([...kdf.keys[kdf.keys.length - 1]!]).toEqual([...createdKey]);
  });
});

// ---------------------------------------------------------------------------
// Secret slots
// ---------------------------------------------------------------------------

describe('secret slots', () => {
  it('issues an opaque ref and returns a copy of the secret', async () => {
    const crypto = new FakeCrypto();
    const secrets = createSecretVault(crypto);
    const ref = await secrets.issue(utf8('token'));
    expect(ref).toMatch(/^sref_[A-Za-z0-9_-]{16,64}$/);

    const first = await secrets.read(ref);
    expect(first).toEqual(utf8('token'));
    first[0] = 0;
    await expect(secrets.read(ref)).resolves.toEqual(utf8('token'));

    await secrets.revoke(ref);
    await expect(secrets.read(ref)).rejects.toBeInstanceOf(NotFound);
  });

  it('refuses a ref issued by another vault', async () => {
    const crypto = new FakeCrypto();
    const first = createSecretVault(crypto);
    const second = createSecretVault(crypto);
    const ref = await first.issue(utf8('mine'));

    await expect(second.read(ref)).rejects.toMatchObject({ code: 'NotFound', resource: 'secret' });
    await expect(second.revoke(ref)).rejects.toBeInstanceOf(NotFound);
    await expect(first.read(ref)).resolves.toEqual(utf8('mine'));
  });

  it('never echoes the ref or the secret in an error', async () => {
    const crypto = new FakeCrypto();
    const first = createSecretVault(crypto);
    const second = createSecretVault(crypto);
    const ref = await first.issue(utf8('top-secret-value'));
    try {
      await second.read(ref);
      expect.unreachable('expected a refusal');
    } catch (error) {
      const surfaces = [
        (error as Error).message,
        (error as Error).name,
        (error as Error).stack ?? '',
        JSON.stringify(error),
      ].join('\n');
      expect(surfaces).not.toContain(ref);
      expect(surfaces).not.toContain('top-secret-value');
    }
  });
});

// A factory alias is part of the neutral surface.
describe('factories', () => {
  it('createVault constructs a new vault', () => {
    expect(createVault().state).toBe('new');
  });
});
