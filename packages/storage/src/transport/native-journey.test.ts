/// <reference types="node" />
/**
 * Native/Expo injected-transport first-journey proof (plan step 18 / 4.3).
 *
 * This runs the SAME `createExpoTransportComposition` used by
 * `apps/mobile/lib/transport.ts`, with an injected Expo-fetch-shaped adapter
 * over real loopback fake-provider servers and an explicit approved loopback
 * test endpoint. It repeats the essential journey decisions:
 *
 * - a fresh draft begins with zero transport calls;
 * - the reviewed paid preset keeps its preset endpoint/route semantics while
 *   the injected transport redirects its origin to the loopback fake provider
 *   (the real preset host is never contacted and never hard-coded here);
 * - one Send streams a complete response with exact request headers/path/body;
 * - an unavailable listing keeps manual model entry usable and a manual model
 *   sends over a custom base path;
 * - a destination change decision performs zero requests until confirmed;
 * - an unavailable home server returns its error without any fallback request
 *   to another provider that exposes the same model name.
 *
 * What this is NOT: mocked/injected transports are not live-provider proof and
 * not a physical-device run. Real Android/iOS device evidence remains pending
 * owner/device-run evidence.
 */
import { request as httpRequest } from 'node:http';

import { describe, expect, it } from 'vitest';

import {
  buildProviderSetup,
  buildSetupModel,
  createEphemeralCredentials,
  listProviderModels,
  parseSecretRef,
  portableAttachmentReferenceFromDescriptor,
  providerLocationKey,
  providerSetupOption,
  resolveDestinationChange,
  sha256Hex,
  validateAttachmentCandidate,
  withProviderCredential,
  type ModelDocument,
  type PortableAttachmentReference,
  type ProviderDocument,
  type StreamEvent,
} from '@pi-mobile/core';

// @ts-expect-error - the fake provider is plain tooling JavaScript with no type declarations.
import { createFakeProvider } from '../../../../tooling/fake-provider/server.mjs';

import { createExpoTransportComposition } from './expo-composition.js';
import type { ExpoFetchInit, ExpoFetchLike } from './expo-driver.js';

const encoder = new TextEncoder();
const FAKE_SECRET = 'fake-native-journey-secret';

interface FakeProvider {
  readonly requests: Array<{
    readonly method: string;
    readonly path: string;
    readonly origin: string | null;
    readonly headerNames: readonly string[];
  }>;
  readonly attachmentChecks?: readonly {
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
  }[];
  listen(port?: number): Promise<string>;
  clearRequests(): void;
  close(): Promise<void>;
}

const startFakeProvider = createFakeProvider as (options?: {
  readonly defaultScenario?: string;
  readonly slowDelayMs?: number;
  readonly expectedAttachments?: readonly {
    readonly kind: string;
    readonly filename?: string | null;
    readonly mimeType: string;
    readonly byteLength: number;
    readonly sha256: string;
  }[];
}) => FakeProvider;

interface SeenExpoRequest {
  readonly requestedUrl: string;
  readonly transportUrl: string;
  readonly method: string;
  readonly headerNames: readonly string[];
  readonly hasBearerAuthorization: boolean;
  readonly body: string | null;
}

function responseBody(chunks: readonly Uint8Array[]) {
  return {
    getReader: () => {
      let index = 0;
      return {
        async read() {
          const chunk = chunks[index];
          index += 1;
          return chunk === undefined ? { done: true } : { done: false, value: chunk };
        },
        async cancel() {
          index = chunks.length;
        },
      };
    },
  };
}

/**
 * `expo/fetch`-shaped adapter over node:http with the approved loopback target
 * injected by the harness. No global fetch is read or called.
 */
function loopbackExpoFetch(
  seen: SeenExpoRequest[],
  rewrite?: (url: string) => { readonly requestedUrl: string; readonly transportUrl: string },
): ExpoFetchLike<AbortSignal> {
  return async (url: string, init: ExpoFetchInit<AbortSignal>) => {
    const mapped = rewrite === undefined ? { requestedUrl: url, transportUrl: url } : rewrite(url);
    const target = new URL(mapped.transportUrl);
    const headers = { ...init.headers };
    const bodyText =
      init.body === undefined
        ? null
        : typeof init.body === 'string'
          ? init.body
          : new TextDecoder().decode(init.body);
    seen.push({
      requestedUrl: mapped.requestedUrl,
      transportUrl: mapped.transportUrl,
      method: init.method,
      headerNames: Object.keys(headers).sort(),
      hasBearerAuthorization:
        typeof headers['authorization'] === 'string' &&
        headers['authorization'].startsWith('Bearer ') &&
        headers['authorization'].length > 7,
      body: bodyText,
    });
    const response = await new Promise<{
      status: number;
      headers: Record<string, string>;
      chunks: Uint8Array[];
    }>((resolve, reject) => {
      const request = httpRequest(
        {
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          method: init.method,
          headers,
          agent: false,
        },
        (res) => {
          const chunks: Uint8Array[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(new Uint8Array(chunk)));
          res.on('end', () => {
            const responseHeaders: Record<string, string> = {};
            for (const [name, value] of Object.entries(res.headers)) {
              if (typeof value === 'string') {
                responseHeaders[name.toLowerCase()] = value;
              }
            }
            resolve({ status: res.statusCode ?? 0, headers: responseHeaders, chunks });
          });
          res.on('error', reject);
        },
      );
      request.on('error', reject);
      init.signal?.addEventListener('abort', () => request.destroy(new Error('aborted')));
      if (bodyText !== null) {
        request.write(bodyText);
      }
      request.end();
    });
    return {
      status: response.status,
      headers: {
        get: (name: string) => response.headers[name.toLowerCase()] ?? null,
      },
      body: responseBody(response.chunks),
    };
  };
}

function modelOf(result: ReturnType<typeof buildSetupModel>): ModelDocument {
  if (!result.ok) {
    throw new Error('model setup failed');
  }
  return result.model;
}

function providerOf(result: ReturnType<typeof buildProviderSetup>): ProviderDocument {
  if (!result.ok) {
    throw new Error('provider setup failed');
  }
  return result.provider;
}

function withTestCredential(provider: ProviderDocument): ProviderDocument {
  const parsed = parseSecretRef(`sref_${'A'.repeat(32)}`);
  if (!parsed.ok) {
    throw new Error('secret ref fixture invalid');
  }
  return withProviderCredential(provider, parsed.value);
}

const secretSource = {
  async read(): Promise<Uint8Array> {
    return encoder.encode(FAKE_SECRET);
  },
};

function destinationChangeRequiresConfirmation(provider: ProviderDocument, nextPath: string) {
  const previous = providerLocationKey(provider);
  if (!previous.ok) {
    throw new Error('provider location invalid');
  }
  const next: ProviderDocument = {
    ...provider,
    baseUrl: provider.baseUrl.replace(/\/v1$/u, nextPath),
  };
  return resolveDestinationChange({
    previousLocationKey: previous.value,
    nextProvider: next,
    context: { history: true, files: false, memory: false },
  });
}

describe('native Expo transport composition (injected/mocked, not device proof)', () => {
  it('runs the essential first journey over an explicit loopback endpoint and never falls back', async () => {
    const mainFake = startFakeProvider({ defaultScenario: 'ok', slowDelayMs: 1 });
    const unavailableHome = startFakeProvider({ defaultScenario: 'ok', slowDelayMs: 1 });
    const otherProvider = startFakeProvider({ defaultScenario: 'ok', slowDelayMs: 1 });
    const mainOrigin = await mainFake.listen(0);
    const homeOutageOrigin = await unavailableHome.listen(0);
    const otherOrigin = await otherProvider.listen(0);
    const preset = providerSetupOption('openai');
    if (preset === null) {
      throw new Error('reviewed preset is missing');
    }
    const presetOrigin = new URL(preset.baseUrl).origin;
    const seen: SeenExpoRequest[] = [];
    const composition = createExpoTransportComposition<AbortSignal>({
      fetch: loopbackExpoFetch(seen, (url) => {
        const parsed = new URL(url);
        if (parsed.origin === presetOrigin) {
          return {
            requestedUrl: url,
            transportUrl: `${mainOrigin}${parsed.pathname}${parsed.search === '' ? '?scenario=protocol-check' : parsed.search}`,
          };
        }
        return { requestedUrl: url, transportUrl: url };
      }),
      cleartextPermitted: true,
      timers: {
        setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
        clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
    });
    try {
      // 1. Fresh draft before any provider action makes zero calls.
      expect(seen).toEqual([]);

      // 2. Simulated paid preset: preset endpoint and honest route remain the
      //    app's configuration; only the injected transport reaches loopback.
      const presetProvider = withTestCredential(
        providerOf(
          buildProviderSetup({
            optionId: 'openai',
            baseUrl: preset.baseUrl,
            existingProviderIds: [],
          }),
        ),
      );
      const presetModel = modelOf(
        buildSetupModel(presetProvider.id, {
          modelId: 'preset-model',
          name: 'Preset model',
          protocol: presetProvider.api,
          endpoint: presetProvider.baseUrl,
        }),
      );
      expect(preset.supportedClients).toEqual({
        web: 'approved-unverified',
        native: 'approved-unverified',
      });
      expect(seen).toEqual([]);

      // 3. One Send streams and completes; exact request path/headers/body.
      const presetEvents: StreamEvent[] = [];
      await composition.streamChat({
        provider: presetProvider,
        model: presetModel,
        messages: [{ role: 'user', content: 'native first journey' }],
        thinking: { enabled: false },
        maxOutputTokens: presetModel.maxOutputTokens,
        signal: new AbortController().signal,
        correlationId: 'native-journey-1',
        secretSource,
        onEvent: (event) => presetEvents.push(event),
      });
      expect(presetEvents.some((event) => event.type === 'error')).toBe(false);
      expect(presetEvents.some((event) => event.type === 'stop')).toBe(true);
      expect(presetEvents.some((event) => event.type === 'text-delta')).toBe(true);
      expect(seen).toHaveLength(1);
      expect(seen[0]!.requestedUrl.startsWith(preset.baseUrl)).toBe(true);
      expect(new URL(seen[0]!.transportUrl).origin).toBe(mainOrigin);
      expect(new URL(seen[0]!.requestedUrl).search).toBe('');
      expect(new URL(seen[0]!.transportUrl).pathname).toBe('/v1/responses');
      expect(seen[0]!.headerNames).toEqual(
        expect.arrayContaining(['authorization', 'content-type']),
      );
      expect(seen[0]!.hasBearerAuthorization).toBe(true);
      const presetBody = JSON.parse(seen[0]!.body ?? '{}') as {
        model?: string;
        stream?: boolean;
        input?: unknown;
      };
      expect(presetBody.model).toBe('preset-model');
      expect(presetBody.stream).toBe(true);
      expect(JSON.stringify(presetBody.input)).toContain('native first journey');
      expect(seen[0]!.body ?? '').not.toContain(FAKE_SECRET);
      expect(mainFake.requests).toHaveLength(1);
      expect(mainFake.requests[0]).toMatchObject({
        method: 'POST',
        path: '/v1/responses',
      });
      expect(Object.keys(mainFake.requests[0]!).sort()).toEqual([
        'headerNames',
        'method',
        'origin',
        'path',
      ]);
      expect(JSON.stringify(mainFake.requests)).not.toContain(FAKE_SECRET);

      // 4. Custom server with listing unavailable and manual model entry.
      const customProvider = withTestCredential(
        providerOf(
          buildProviderSetup({
            optionId: 'custom-openai-compatible',
            baseUrl: `${mainOrigin}/scenario-listing-unavailable/team/v1`,
            existingProviderIds: [presetProvider.id],
          }),
        ),
      );
      const listing = await listProviderModels({
        provider: customProvider,
        ephemeralSecret: encoder.encode('fake-native-list-key'),
        listing: composition.list,
        signal: new AbortController().signal,
        now: () => 0,
      });
      expect(listing.ok).toBe(false);
      if (!listing.ok) {
        expect(listing.error).toMatchObject({ code: 'HttpStatus', status: 404 });
      }
      const manualModel = modelOf(
        buildSetupModel(customProvider.id, {
          modelId: 'home-model',
          name: 'Home model',
          protocol: customProvider.api,
          endpoint: customProvider.baseUrl,
        }),
      );
      const homeEvents: StreamEvent[] = [];
      await composition.streamChat({
        provider: customProvider,
        model: manualModel,
        messages: [{ role: 'user', content: 'second project manual model' }],
        thinking: { enabled: false },
        maxOutputTokens: manualModel.maxOutputTokens,
        signal: new AbortController().signal,
        correlationId: 'native-journey-2',
        secretSource,
        onEvent: (event) => homeEvents.push(event),
      });
      expect(homeEvents.some((event) => event.type === 'error')).toBe(false);
      expect(homeEvents.some((event) => event.type === 'stop')).toBe(true);
      const customPost = seen.filter(
        (entry) =>
          entry.method === 'POST' &&
          entry.transportUrl.startsWith(`${mainOrigin}/scenario-listing-unavailable`),
      );
      expect(customPost).toHaveLength(1);
      expect(new URL(customPost[0]!.transportUrl).pathname).toBe(
        '/scenario-listing-unavailable/team/v1/chat/completions',
      );
      expect(JSON.parse(customPost[0]!.body ?? '{}')).toMatchObject({
        model: 'home-model',
        stream: true,
      });

      // 5. Destination-change decision performs zero requests until confirmed.
      const beforeDecision = seen.length;
      const change = destinationChangeRequiresConfirmation(customProvider, '/other/v1');
      expect(change.required).toBe(true);
      expect(change.previous).toContain('/team/v1');
      expect(change.next).toContain('/other/v1');
      expect(seen.length).toBe(beforeDecision);

      // 6. Unavailable home server never falls back to another provider with
      //    the same model name/wire id.
      const outageProvider = withTestCredential(
        providerOf(
          buildProviderSetup({
            optionId: 'custom-openai-compatible',
            baseUrl: `${homeOutageOrigin}/scenario-404/v1`,
            existingProviderIds: [presetProvider.id, customProvider.id],
          }),
        ),
      );
      const otherPaidProvider = withTestCredential(
        providerOf(
          buildProviderSetup({
            optionId: 'custom-openai-compatible',
            baseUrl: `${otherOrigin}/paid/v1`,
            existingProviderIds: [presetProvider.id, customProvider.id, outageProvider.id],
          }),
        ),
      );
      const sharedModel = modelOf(
        buildSetupModel(outageProvider.id, {
          modelId: 'shared-model',
          name: 'Shared model',
          protocol: outageProvider.api,
          endpoint: outageProvider.baseUrl,
        }),
      );
      expect(otherPaidProvider.id).not.toBe(outageProvider.id);
      const outageEvents: StreamEvent[] = [];
      await composition.streamChat({
        provider: outageProvider,
        model: sharedModel,
        messages: [{ role: 'user', content: 'home outage' }],
        thinking: { enabled: false },
        maxOutputTokens: sharedModel.maxOutputTokens,
        signal: new AbortController().signal,
        correlationId: 'native-journey-outage',
        secretSource,
        onEvent: (event) => outageEvents.push(event),
      });
      expect(outageEvents.some((event) => event.type === 'error')).toBe(true);
      const outageRequests = seen.filter((entry) =>
        entry.requestedUrl.startsWith(`${homeOutageOrigin}/`),
      );
      expect(outageRequests).toHaveLength(1);
      expect(seen.some((entry) => entry.requestedUrl.startsWith(`${otherOrigin}/`))).toBe(false);
      expect(seen.some((entry) => entry.transportUrl.startsWith(`${otherOrigin}/`))).toBe(false);
      expect(otherProvider.requests).toEqual([]);
      expect(unavailableHome.requests).toHaveLength(1);
      expect(unavailableHome.requests[0]).toMatchObject({
        method: 'POST',
        path: '/scenario-404/v1/chat/completions',
      });
      expect(JSON.stringify(unavailableHome.requests)).not.toContain(FAKE_SECRET);
      expect(JSON.stringify(otherProvider.requests)).not.toContain(FAKE_SECRET);
    } finally {
      await mainFake.close();
      await unavailableHome.close();
      await otherProvider.close();
    }
  });

  it('delivers validated JPEG/PDF typed parts intact through the native composition and refuses tampered bytes with zero requests', async () => {
    const pdfBytes = encoder.encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
    const jpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03, 0x01, 0x11, 0x00,
      0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
    ]);
    const referenceFor = (
      attachmentId: string,
      filename: string,
      mime: 'application/pdf' | 'image/jpeg',
      bytes: Uint8Array,
    ): PortableAttachmentReference => {
      const validated = validateAttachmentCandidate({
        attachmentId,
        filename,
        declaredMimeType: mime,
        bytes,
      });
      if (!validated.ok) throw new Error(validated.error.code);
      return portableAttachmentReferenceFromDescriptor(validated.value);
    };
    const pdfRef = referenceFor('att_pdf', 'report.pdf', 'application/pdf', pdfBytes);
    const jpegRef = referenceFor('att_jpg', 'photo.jpg', 'image/jpeg', jpegBytes);
    const expected = [
      {
        kind: 'file',
        filename: 'report.pdf',
        mimeType: 'application/pdf',
        byteLength: pdfBytes.length,
        sha256: sha256Hex(pdfBytes),
      },
      {
        kind: 'image',
        filename: null,
        mimeType: 'image/jpeg',
        byteLength: jpegBytes.length,
        sha256: sha256Hex(jpegBytes),
      },
    ];
    const secretRefResult = parseSecretRef(`sref_${'A'.repeat(32)}`);
    if (!secretRefResult.ok) throw new Error('secret ref fixture invalid');
    for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages'] as const) {
      const fake = startFakeProvider({ expectedAttachments: expected });
      const baseOrigin = await fake.listen(0);
      const seen: SeenExpoRequest[] = [];
      const composition = createExpoTransportComposition<AbortSignal>({
        fetch: loopbackExpoFetch(seen),
        cleartextPermitted: true,
        timers: {
          setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
          clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        },
      });
      try {
        const providerDoc: ProviderDocument = {
          id: `native-${api}`,
          name: 'Native fake',
          baseUrl: `${baseOrigin}/scenario-typed-parts/v1`,
          api,
          allowLanHttp: false,
          headers:
            api === 'anthropic-messages'
              ? { 'x-api-key': secretRefResult.value, 'anthropic-version': '2023-06-01' }
              : { authorization: secretRefResult.value },
        };
        const modelDoc: ModelDocument = {
          id: 'native-attachment-model',
          provider: providerDoc.id,
          input: ['text', 'image', 'file'],
          contextWindow: 8192,
          maxOutputTokens: 1024,
          source: 'declared',
        };
        const events: StreamEvent[] = [];
        await composition.streamChat({
          provider: providerDoc,
          model: modelDoc,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'native attachments' },
                { type: 'file', attachment: { reference: pdfRef, bytes: pdfBytes } },
                { type: 'image', attachment: { reference: jpegRef, bytes: jpegBytes } },
              ],
            },
          ],
          thinking: { enabled: false },
          maxOutputTokens: 128,
          signal: new AbortController().signal,
          correlationId: `native-typed-${api}`,
          secretSource,
          onEvent: (event) => events.push(event),
        });
        expect(events.some((event) => event.type === 'error')).toBe(false);
        expect(events.some((event) => event.type === 'stop')).toBe(true);
        expect(fake.attachmentChecks).toHaveLength(1);
        expect(fake.attachmentChecks?.[0]).toEqual({
          protocol: api,
          ok: true,
          files: expected,
          error: null,
        });
        expect(seen).toHaveLength(1);

        // Tampered bytes are refused before any network I/O on the same seam.
        const before = seen.length;
        const tampered = new TextEncoder().encode(
          '%PDF-1.4\n1 0 obj\n<</Note (changed)>>\nendobj\n%%EOF\n',
        );
        const rejectedEvents: StreamEvent[] = [];
        await composition.streamChat({
          provider: providerDoc,
          model: modelDoc,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'file',
                  attachment: { reference: pdfRef, bytes: tampered },
                },
              ],
            },
          ],
          thinking: { enabled: false },
          maxOutputTokens: 128,
          signal: new AbortController().signal,
          correlationId: `native-typed-bad-${api}`,
          secretSource,
          onEvent: (event) => rejectedEvents.push(event),
        });
        expect(rejectedEvents.some((event) => event.type === 'error')).toBe(true);
        expect(seen).toHaveLength(before);
      } finally {
        await fake.close();
      }
    }
  });

  it('keeps destination credentials bound to the selected provider origin in native composition', () => {
    const first = providerOf(
      buildProviderSetup({
        optionId: 'custom-openai-compatible',
        baseUrl: 'http://127.0.0.1:9/v1',
        existingProviderIds: [],
      }),
    );
    const second = providerOf(
      buildProviderSetup({
        optionId: 'custom-openai-compatible',
        baseUrl: 'http://127.0.0.1:9/other/v1',
        existingProviderIds: [first.id],
      }),
    );
    expect(providerLocationKey(first)).not.toEqual(providerLocationKey(second));
    const credentials = createEphemeralCredentials(second.api, encoder.encode('fake-ephemeral'));
    expect(credentials.ok).toBe(true);
    if (credentials.ok) {
      expect(credentials.credentials.headerNames).toEqual(['authorization']);
      expect(JSON.stringify(credentials.credentials)).toBe('{"headerNames":["authorization"]}');
    }
  });
});
