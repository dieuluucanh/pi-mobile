/// <reference types="node" />
/**
 * Exact protocol request bodies validated at the loopback fake provider.
 *
 * The real core preparation (`prepareChatStream`) builds each request from the
 * same unified capability result used by the pickers. The fake provider's
 * `protocol-check` scenario parses the actual received body/headers and
 * refuses malformed or missing provider-native fields before streaming.
 */
import { request as httpRequest } from 'node:http';

import { describe, expect, it } from 'vitest';

import {
  prepareChatStream,
  portableAttachmentReferenceFromDescriptor,
  sha256Hex,
  validateAttachmentCandidate,
  type ModelDocument,
  type PortableAttachmentReference,
  type ProviderDocument,
  type SecretRef,
  type SecretSource,
  type TransportThinking,
} from '@pi-mobile/core';

// @ts-expect-error - the fake provider is plain tooling JavaScript with no type declarations.
import { createFakeProvider } from '../../../../tooling/fake-provider/server.mjs';

interface FakeAttachmentCheck {
  readonly protocol: string;
  readonly ok: boolean;
  readonly files: readonly {
    readonly kind: string;
    readonly filename: string | null;
    readonly mimeType: string;
    readonly byteLength: number;
    readonly sha256: string;
  }[];
  readonly error: string | null;
}

interface FakeProvider {
  listen(port?: number): Promise<string>;
  close(): Promise<void>;
  requests: readonly unknown[];
  attachmentChecks: readonly FakeAttachmentCheck[];
}

const startFakeProvider = createFakeProvider as (options?: {
  defaultScenario?: string;
  expectedAttachments?: readonly {
    readonly kind: string;
    readonly filename?: string | null;
    readonly mimeType: string;
    readonly byteLength: number;
    readonly sha256: string;
  }[];
}) => FakeProvider;

const SECRET_REF = 'sref_aaaaaaaaaaaaaaaa' as SecretRef;
const SECRET_SOURCE: SecretSource = {
  async read() {
    return new Uint8Array([102, 97, 107, 101]);
  },
};

function signal(): AbortSignal {
  return {
    aborted: false,
    reason: undefined,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as AbortSignal;
}

function model(patch: Partial<ModelDocument> = {}): ModelDocument {
  return {
    id: 'model-internal',
    provider: 'provider-a',
    name: 'Fake model',
    input: ['text'],
    contextWindow: 8192,
    maxOutputTokens: 8192,
    source: 'user',
    wireId: 'vendor/model',
    ...patch,
  };
}

function provider(baseUrl: string, api: ProviderDocument['api']): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Fake provider',
    baseUrl,
    api,
    allowLanHttp: false,
    headers:
      api === 'anthropic-messages'
        ? {
            'x-api-key': SECRET_REF,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          }
        : { authorization: SECRET_REF },
  };
}

function postPlan(
  baseUrl: string,
  url: string,
  headers: Readonly<Record<string, string>>,
  body: string,
): Promise<{ status: number; body: string }> {
  const origin = new URL(baseUrl).origin;
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: 'POST', headers }, (res) => {
      const chunks: string[] = [];
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: chunks.join('') }));
      res.on('error', reject);
    });
    req.setHeader('origin', origin);
    req.on('error', reject);
    req.end(body);
  });
}

function thinking(level: string, mode: TransportThinking['mode'] = 'enabled'): TransportThinking {
  return { enabled: mode !== 'off', mode, level };
}

const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03, 0x01, 0x11, 0x00, 0x02,
  0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
]);

function attachmentReference(
  attachmentId: string,
  filename: string,
  mimeType: 'application/pdf' | 'image/jpeg',
  bytes: Uint8Array,
): PortableAttachmentReference {
  const validated = validateAttachmentCandidate({
    attachmentId,
    filename,
    declaredMimeType: mimeType,
    bytes,
  });
  if (!validated.ok) {
    throw new Error(`fixture rejected: ${validated.error.code}`);
  }
  return portableAttachmentReferenceFromDescriptor(validated.value);
}

describe('exact chat request bodies at the loopback fake provider', () => {
  it('sends Completions max_tokens, reasoning_effort and exact slash wire id', async () => {
    const fake = startFakeProvider();
    const baseUrl = await fake.listen(0);
    try {
      const providerDoc = provider(
        `${baseUrl}/scenario-protocol-check/custom/v1`,
        'openai-completions',
      );
      const modelDoc = model({ thinking: { xhigh: 'xhigh', none: 'none' } });
      const prepared = await prepareChatStream({
        provider: providerDoc,
        model: modelDoc,
        messages: [{ role: 'user', content: 'hello' }],
        systemPrompt: 'be brief',
        thinking: thinking('xhigh'),
        maxOutputTokens: 128,
        signal: signal(),
        correlationId: 'corr-completions',
        secretSource: SECRET_SOURCE,
      });
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;
      expect(prepared.plan.url).toBe(
        `${baseUrl}/scenario-protocol-check/custom/v1/chat/completions`,
      );
      expect(JSON.parse(prepared.plan.body)).toEqual({
        model: 'vendor/model',
        messages: [
          { role: 'system', content: 'be brief' },
          { role: 'user', content: 'hello' },
        ],
        stream: true,
        max_tokens: 128,
        stream_options: { include_usage: true },
        reasoning_effort: 'xhigh',
      });
      const response = await postPlan(
        baseUrl,
        prepared.plan.url,
        prepared.plan.headers,
        prepared.plan.body,
      );
      expect(response.status).toBe(200);
      expect(response.body).toContain('[DONE]');

      // Provider default omits reasoning_effort entirely.
      const defaulted = await prepareChatStream({
        provider: providerDoc,
        model: modelDoc,
        messages: [{ role: 'user', content: 'hello' }],
        thinking: { enabled: false },
        maxOutputTokens: 128,
        signal: signal(),
        correlationId: 'corr-completions-default',
        secretSource: SECRET_SOURCE,
      });
      expect(defaulted.ok).toBe(true);
      if (!defaulted.ok) return;
      expect('reasoning_effort' in JSON.parse(defaulted.plan.body)).toBe(false);
    } finally {
      await fake.close();
    }
  });

  it('sends Responses reasoning.effort with summary and exact wire id', async () => {
    const fake = startFakeProvider();
    const baseUrl = await fake.listen(0);
    try {
      const providerDoc = provider(
        `${baseUrl}/scenario-protocol-check/openai/v1`,
        'openai-responses',
      );
      const modelDoc = model({ thinking: { xhigh: 'xhigh', none: 'none' } });
      const prepared = await prepareChatStream({
        provider: providerDoc,
        model: modelDoc,
        messages: [{ role: 'user', content: 'hello' }],
        thinking: thinking('xhigh'),
        maxOutputTokens: 256,
        signal: signal(),
        correlationId: 'corr-responses',
        secretSource: SECRET_SOURCE,
      });
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;
      expect(prepared.plan.url).toBe(`${baseUrl}/scenario-protocol-check/openai/v1/responses`);
      expect(JSON.parse(prepared.plan.body)).toEqual({
        model: 'vendor/model',
        input: [{ role: 'user', content: 'hello' }],
        stream: true,
        max_output_tokens: 256,
        reasoning: { effort: 'xhigh', summary: 'auto' },
      });
      const response = await postPlan(
        baseUrl,
        prepared.plan.url,
        prepared.plan.headers,
        prepared.plan.body,
      );
      expect(response.status).toBe(200);
      expect(response.body).toContain('response.completed');

      // Explicit Off uses reasoning.effort without the optional summary.
      const off = await prepareChatStream({
        provider: providerDoc,
        model: modelDoc,
        messages: [{ role: 'user', content: 'hello' }],
        thinking: thinking('none'),
        maxOutputTokens: 256,
        signal: signal(),
        correlationId: 'corr-responses-off',
        secretSource: SECRET_SOURCE,
      });
      expect(off.ok).toBe(true);
      if (!off.ok) return;
      expect(JSON.parse(off.plan.body).reasoning).toEqual({ effort: 'none' });
    } finally {
      await fake.close();
    }
  });

  it('sends Messages version header, budget semantics and disabled Off with exact wire id', async () => {
    const fake = startFakeProvider();
    const baseUrl = await fake.listen(0);
    try {
      const providerDoc = provider(
        `${baseUrl}/scenario-protocol-check/team/v1`,
        'anthropic-messages',
      );
      const modelDoc = model({ thinking: { high: '4096', off: 'disabled' } });
      const prepared = await prepareChatStream({
        provider: providerDoc,
        model: modelDoc,
        messages: [{ role: 'user', content: 'hello' }],
        systemPrompt: 'be brief',
        thinking: thinking('high'),
        maxOutputTokens: 5000,
        signal: signal(),
        correlationId: 'corr-messages',
        secretSource: SECRET_SOURCE,
      });
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;
      expect(prepared.plan.url).toBe(`${baseUrl}/scenario-protocol-check/team/v1/messages`);
      expect(prepared.plan.headers['anthropic-version']).toBe('2023-06-01');
      expect(prepared.plan.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
      expect(JSON.parse(prepared.plan.body)).toEqual({
        model: 'vendor/model',
        max_tokens: 5000,
        stream: true,
        messages: [{ role: 'user', content: 'hello' }],
        system: 'be brief',
        thinking: { type: 'enabled', budget_tokens: 4096 },
      });
      const response = await postPlan(
        baseUrl,
        prepared.plan.url,
        prepared.plan.headers,
        prepared.plan.body,
      );
      expect(response.status).toBe(200);
      expect(response.body).toContain('message_stop');

      const off = await prepareChatStream({
        provider: providerDoc,
        model: modelDoc,
        messages: [{ role: 'user', content: 'hello' }],
        thinking: thinking('off', 'off'),
        maxOutputTokens: 5000,
        signal: signal(),
        correlationId: 'corr-messages-off',
        secretSource: SECRET_SOURCE,
      });
      expect(off.ok).toBe(true);
      if (!off.ok) return;
      expect(JSON.parse(off.plan.body).thinking).toEqual({ type: 'disabled' });

      const defaulted = await prepareChatStream({
        provider: providerDoc,
        model: modelDoc,
        messages: [{ role: 'user', content: 'hello' }],
        thinking: { enabled: false },
        maxOutputTokens: 5000,
        signal: signal(),
        correlationId: 'corr-messages-default',
        secretSource: SECRET_SOURCE,
      });
      expect(defaulted.ok).toBe(true);
      if (!defaulted.ok) return;
      expect('thinking' in JSON.parse(defaulted.plan.body)).toBe(false);
    } finally {
      await fake.close();
    }
  });

  it('delivers exact JPEG/PDF bytes, hash, filename and MIME to the loopback fake for all three protocols', async () => {
    const pdfRef = attachmentReference('att_pdf', 'report.pdf', 'application/pdf', PDF_BYTES);
    const jpegRef = attachmentReference('att_jpg', 'photo.jpg', 'image/jpeg', JPEG_BYTES);
    const expected = [
      {
        kind: 'file',
        filename: 'report.pdf',
        mimeType: 'application/pdf',
        byteLength: PDF_BYTES.length,
        sha256: sha256Hex(PDF_BYTES),
      },
      {
        kind: 'image',
        filename: null,
        mimeType: 'image/jpeg',
        byteLength: JPEG_BYTES.length,
        sha256: sha256Hex(JPEG_BYTES),
      },
    ];
    const protocols = [
      ['openai-completions', '/scenario-typed-parts/v1', 'openai-completions'],
      ['openai-responses', '/scenario-typed-parts/v1', 'openai-responses'],
      ['anthropic-messages', '/scenario-typed-parts/v1', 'anthropic-messages'],
    ] as const;
    for (const [api, basePath, protocolName] of protocols) {
      const fake = startFakeProvider({
        expectedAttachments: expected,
      });
      const baseUrl = await fake.listen(0);
      try {
        const providerDoc = provider(`${baseUrl}${basePath}`, api);
        const modelDoc = model({ input: ['text', 'image', 'file'], maxOutputTokens: 1024 });
        const prepared = await prepareChatStream({
          provider: providerDoc,
          model: modelDoc,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'read these' },
                {
                  type: 'file',
                  attachment: { reference: pdfRef, bytes: PDF_BYTES },
                },
                {
                  type: 'image',
                  attachment: { reference: jpegRef, bytes: JPEG_BYTES },
                },
              ],
            },
          ],
          thinking: { enabled: false },
          maxOutputTokens: 128,
          signal: signal(),
          correlationId: `typed-${api}`,
          secretSource: SECRET_SOURCE,
        });
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) return;
        const response = await postPlan(
          baseUrl,
          prepared.plan.url,
          prepared.plan.headers,
          prepared.plan.body,
        );
        expect(response.status).toBe(200);
        expect(response.body).toContain(
          api === 'openai-completions'
            ? '[DONE]'
            : api === 'openai-responses'
              ? 'response.completed'
              : 'message_stop',
        );
        expect(fake.attachmentChecks).toHaveLength(1);
        expect(fake.attachmentChecks[0]).toEqual({
          protocol: protocolName,
          ok: true,
          files: expected,
          error: null,
        });
      } finally {
        await fake.close();
      }
    }
  });
});
