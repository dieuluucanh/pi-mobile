/**
 * Test-only harnesses for the first family journey (plan step 18).
 *
 * Raw browser request capture records method, origin, path, query, header
 * NAMES and non-secret body text only; credential header values are reduced to
 * booleans and never stored or printed.
 *
 * The simulated paid preset harness keeps the app's reviewed preset endpoint
 * and pending route semantics intact while intercepting that preset origin in
 * the browser and forwarding the same method/path/headers/body to the local
 * loopback fake provider. The real preset host is therefore never contacted and
 * is never written as a literal in test fixtures; its base URL comes from the
 * reviewed core preset record.
 */
import http from 'node:http';

import type { Page } from '@playwright/test';

const LOOPBACK = '127.0.0.1';

export interface RecordedBrowserRequest {
  readonly method: string;
  readonly origin: string;
  readonly path: string;
  readonly search: string;
  readonly headerNames: readonly string[];
  readonly hasBearerAuthorization: boolean;
  readonly hasApiKeyHeader: boolean;
  readonly body: string | null;
}

/** Record every http(s) request the page issues, without header values. */
export function recordBrowserRequests(page: Page): {
  mark(): void;
  list(): readonly RecordedBrowserRequest[];
} {
  const requests: RecordedBrowserRequest[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return;
    }
    const headers = request.headers();
    const authorization = headers['authorization'];
    const apiKey = headers['x-api-key'];
    requests.push({
      method: request.method(),
      origin: url.origin,
      path: url.pathname,
      search: url.search,
      headerNames: Object.keys(headers).sort(),
      hasBearerAuthorization:
        typeof authorization === 'string' &&
        authorization.startsWith('Bearer ') &&
        authorization.length > 7,
      hasApiKeyHeader: typeof apiKey === 'string' && apiKey.length > 0,
      body: request.postData(),
    });
  });
  return {
    mark(): void {
      requests.length = 0;
    },
    list(): readonly RecordedBrowserRequest[] {
      return [...requests];
    },
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

interface ForwardedResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: Buffer;
}

/** Forward one intercepted preset request to the loopback fake provider. */
function forwardToLoopback(
  loopbackOrigin: string,
  path: string,
  method: string,
  headers: Readonly<Record<string, string>>,
  body: Buffer | null,
): Promise<ForwardedResponse> {
  return new Promise((resolve, reject) => {
    const target = new URL(
      `${path}?scenario=${method === 'POST' ? 'protocol-check' : 'ok'}`,
      loopbackOrigin,
    );
    const request = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: { ...headers, host: `${LOOPBACK}:${target.port}`, connection: 'close' },
        agent: false,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const responseHeaders: Record<string, string> = {};
          for (const [name, value] of Object.entries(response.headers)) {
            if (typeof value !== 'string') {
              continue;
            }
            if (
              name === 'content-length' ||
              name === 'connection' ||
              name === 'transfer-encoding' ||
              name === 'keep-alive'
            ) {
              continue;
            }
            responseHeaders[name] = value;
          }
          resolve({
            status: response.statusCode ?? 0,
            headers: responseHeaders,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    request.on('error', reject);
    if (body !== null) {
      request.write(body);
    }
    request.end();
  });
}

export interface SimulatedPresetHarness {
  readonly optionId: string;
  readonly presetBaseUrl: string;
  readonly presetOrigin: string;
  readonly forwarded: Array<{
    readonly method: string;
    readonly path: string;
    readonly status: number;
  }>;
  readonly errors: readonly string[];
  close(): Promise<void>;
}

/**
 * Intercept the reviewed preset origin for one browser page and serve it from
 * the local loopback fake provider. The app keeps the real preset endpoint,
 * confirmation text and honest pending paid route; only the transport reaches
 * loopback, never the real preset host.
 */
export async function simulatePaidPresetOverLoopback(
  page: Page,
  input: {
    readonly optionId: string;
    readonly presetBaseUrl: string;
    readonly presetOrigin: string;
    readonly appOrigin: string;
    readonly loopbackOrigin: string;
  },
): Promise<SimulatedPresetHarness> {
  const forwarded: Array<{
    readonly method: string;
    readonly path: string;
    readonly status: number;
  }> = [];
  const errors: string[] = [];
  const pattern = new RegExp(`^${escapeRegExp(input.presetOrigin)}/`, 'u');

  await page.route(pattern, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.search !== '') {
      errors.push(`unexpected query string on a provider request path ${url.pathname}`);
      await route.fulfill({ status: 400, body: 'unexpected query string' });
      return;
    }
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers())) {
      if (name === 'host' || name === 'connection' || name === 'content-length') {
        continue;
      }
      headers[name] = value;
    }
    headers['origin'] = input.appOrigin;
    const bodyBuffer = request.postDataBuffer();
    try {
      const response = await forwardToLoopback(
        input.loopbackOrigin,
        url.pathname,
        request.method(),
        headers,
        bodyBuffer,
      );
      forwarded.push({
        method: request.method(),
        path: url.pathname,
        status: response.status,
      });
      await route.fulfill({
        status: response.status,
        headers: response.headers,
        body: response.body,
      });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'forward failed');
      await route.abort('failed');
    }
  });

  return {
    optionId: input.optionId,
    presetBaseUrl: input.presetBaseUrl,
    presetOrigin: input.presetOrigin,
    forwarded,
    errors,
    async close(): Promise<void> {
      await page.unroute(pattern);
    },
  };
}
