#!/usr/bin/env node
/**
 * Deterministic fake provider server for transport tests.
 *
 * Test tooling only: product code must never import this module. It speaks the
 * three provider protocols over plain HTTP on loopback (never TLS, never a
 * remote host), scripts SSE responses per scenario, and records each received
 * request as method, path, origin and header NAMES only. Header values are
 * deliberately never recorded, so a test can inspect what arrived without a
 * credential or user value leaking into a log or assertion message.
 *
 * Usage:
 *   node tooling/fake-provider/server.mjs --self-test
 *   node tooling/fake-provider/server.mjs --serve [--port 8787]
 *
 * A test imports `createFakeProvider`, calls `listen(0)` for an ephemeral port
 * and reads `requests` after driving the product transport against it.
 */

import http from 'node:http';
import { Buffer } from 'node:buffer';
import { setTimeout as delay } from 'node:timers/promises';
import { URL, pathToFileURL } from 'node:url';

/** The only interface the server ever binds. */
export const LOOPBACK_HOST = '127.0.0.1';

/** Origin of the Web preview server (`apps/web/playwright.config.ts`). */
export const DEFAULT_APP_ORIGIN = 'http://127.0.0.1:4173';

/** Protocol path served by the fake provider. */
export const PROTOCOL_PATHS = Object.freeze({
  '/v1/chat/completions': 'openai-completions',
  '/v1/messages': 'anthropic-messages',
  '/v1/responses': 'openai-responses',
});

/** Scenario names accepted through `?scenario=` (default: `ok`). */
export const SCENARIOS = Object.freeze([
  'ok',
  'malformed',
  '401',
  '404',
  'slow',
  'oversized',
  'redirect',
  'cross-origin-redirect',
  'mid-stream-close',
]);

/**
 * Cross-origin redirect target. Still loopback (the discard port), but a
 * different origin than the server, so a client that follows it would leave
 * the provider origin. The fake provider never contacts it.
 */
export const CROSS_ORIGIN_REDIRECT = 'http://127.0.0.1:9/redirect-target';

const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
};

const CORS_ALLOWED_HEADERS = [
  'authorization',
  'content-type',
  'anthropic-beta',
  'anthropic-version',
  'openai-beta',
  'x-api-key',
  'x-client-request-id',
].join(', ');

function jsonFrame(payload, eventName) {
  const event = eventName === undefined ? '' : `event: ${eventName}\n`;
  return `${event}data: ${JSON.stringify(payload)}\n\n`;
}

function partialFrame(protocol) {
  switch (protocol) {
    case 'openai-completions':
      return jsonFrame({ choices: [{ delta: { content: 'partial' } }] });
    case 'anthropic-messages':
      return jsonFrame(
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } },
        'content_block_delta',
      );
    case 'openai-responses':
      return jsonFrame(
        { type: 'response.output_text.delta', delta: 'partial' },
        'response.output_text.delta',
      );
    default:
      throw new Error(`unknown protocol: ${protocol}`);
  }
}

function textFrame(protocol, text) {
  switch (protocol) {
    case 'openai-completions':
      return jsonFrame({ choices: [{ delta: { content: text } }] });
    case 'anthropic-messages':
      return jsonFrame(
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        'content_block_delta',
      );
    case 'openai-responses':
      return jsonFrame(
        { type: 'response.output_text.delta', delta: text },
        'response.output_text.delta',
      );
    default:
      throw new Error(`unknown protocol: ${protocol}`);
  }
}

function okFrames(protocol) {
  switch (protocol) {
    case 'openai-completions':
      return [
        jsonFrame({ choices: [{ delta: { reasoning: 'pondering' } }] }),
        jsonFrame({ choices: [{ delta: { content: 'Héllo ' } }] }),
        jsonFrame({ choices: [{ delta: { content: '😀 → done' } }] }),
        jsonFrame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
        jsonFrame({
          choices: [],
          usage: {
            prompt_tokens: 11,
            completion_tokens: 5,
            total_tokens: 16,
            prompt_tokens_details: { cached_tokens: 2 },
          },
        }),
        'data: [DONE]\n\n',
      ];
    case 'anthropic-messages':
      return [
        jsonFrame(
          {
            type: 'message_start',
            message: {
              id: 'msg_fake',
              type: 'message',
              role: 'assistant',
              usage: { input_tokens: 11, cache_read_input_tokens: 2 },
            },
          },
          'message_start',
        ),
        jsonFrame(
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'thinking_delta', thinking: 'pondering' },
          },
          'content_block_delta',
        ),
        jsonFrame(
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Héllo ' } },
          'content_block_delta',
        ),
        jsonFrame(
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: '😀 → done' },
          },
          'content_block_delta',
        ),
        jsonFrame(
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 5 },
          },
          'message_delta',
        ),
        jsonFrame({ type: 'message_stop' }, 'message_stop'),
      ];
    case 'openai-responses':
      return [
        jsonFrame(
          { type: 'response.created', response: { id: 'resp_fake', status: 'in_progress' } },
          'response.created',
        ),
        jsonFrame(
          { type: 'response.reasoning_summary_text.delta', delta: 'pondering' },
          'response.reasoning_summary_text.delta',
        ),
        jsonFrame(
          { type: 'response.output_text.delta', delta: 'Héllo ' },
          'response.output_text.delta',
        ),
        jsonFrame(
          { type: 'response.output_text.delta', delta: '😀 → done' },
          'response.output_text.delta',
        ),
        jsonFrame(
          {
            type: 'response.completed',
            response: {
              id: 'resp_fake',
              status: 'completed',
              usage: {
                input_tokens: 11,
                output_tokens: 5,
                total_tokens: 16,
                input_tokens_details: { cached_tokens: 2 },
              },
            },
          },
          'response.completed',
        ),
      ];
    default:
      throw new Error(`unknown protocol: ${protocol}`);
  }
}

function malformedFrames(protocol) {
  return [partialFrame(protocol), 'data: {not json\n\n', textFrame(protocol, 'after')];
}

function oversizedFrames(protocol, bytes) {
  return [textFrame(protocol, 'x'.repeat(bytes)), partialFrame(protocol)];
}

/**
 * Create a fake provider without binding it yet.
 *
 * @param {{
 *   appOrigin?: string,
 *   defaultScenario?: string,
 *   slowDelayMs?: number,
 *   oversizedBytes?: number,
 *   host?: string,
 * }} [options]
 */
export function createFakeProvider(options = {}) {
  const {
    appOrigin = DEFAULT_APP_ORIGIN,
    defaultScenario = 'ok',
    slowDelayMs = 100,
    oversizedBytes = 1024 * 1024,
    host = LOOPBACK_HOST,
  } = options;

  /** @type {Array<{method: string, path: string, origin: string | null, headerNames: string[]}>} */
  const requests = [];

  const record = (req) => {
    const path = new URL(req.url ?? '/', 'http://loopback').pathname;
    requests.push({
      method: req.method ?? '',
      path,
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : null,
      headerNames: Object.keys(req.headers).sort(),
    });
  };

  const applyCors = (req, res) => {
    res.setHeader('Vary', 'Origin');
    if (req.headers.origin === appOrigin) {
      res.setHeader('Access-Control-Allow-Origin', appOrigin);
    }
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', CORS_ALLOWED_HEADERS);
    res.setHeader('Access-Control-Max-Age', '600');
  };

  const sendJson = (res, status, payload) => {
    const body = `${JSON.stringify(payload)}\n`;
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  };

  const write = (res, frame) => {
    if (res.destroyed || res.writableEnded) {
      return false;
    }
    res.write(frame);
    return true;
  };

  const handle = async (req, res) => {
    record(req);
    applyCors(req, res);
    req.resume();

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Content-Length': '0' });
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', 'http://loopback');
    const path = url.pathname;
    const protocol = PROTOCOL_PATHS[path];
    if (protocol === undefined) {
      sendJson(res, 404, {
        type: 'error',
        error: { type: 'not_found_error', message: 'fake provider: unknown path' },
      });
      return;
    }

    const scenario = url.searchParams.get('scenario') ?? defaultScenario;
    if (!SCENARIOS.includes(scenario)) {
      sendJson(res, 400, {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: `fake provider: unknown scenario; expected one of ${SCENARIOS.join(', ')}`,
        },
      });
      return;
    }

    if (scenario === '401') {
      sendJson(res, 401, {
        type: 'error',
        error: { type: 'authentication_error', message: 'fake provider: invalid credential' },
      });
      return;
    }
    if (scenario === '404') {
      sendJson(res, 404, {
        type: 'error',
        error: { type: 'not_found_error', message: 'fake provider: no such resource' },
      });
      return;
    }
    if (scenario === 'redirect' || scenario === 'cross-origin-redirect') {
      const localOrigin = `http://${LOOPBACK_HOST}:${req.socket.localPort}`;
      const location =
        scenario === 'redirect' ? `${localOrigin}${path}?scenario=ok` : CROSS_ORIGIN_REDIRECT;
      res.writeHead(307, { Location: location, 'Content-Length': '0' });
      res.end();
      return;
    }

    res.writeHead(200, SSE_HEADERS);

    if (scenario === 'mid-stream-close') {
      write(res, partialFrame(protocol));
      res.destroy();
      return;
    }

    let frames;
    if (scenario === 'malformed') {
      frames = malformedFrames(protocol);
    } else if (scenario === 'oversized') {
      frames = oversizedFrames(protocol, oversizedBytes);
    } else {
      frames = okFrames(protocol);
    }

    for (const frame of frames) {
      if (!write(res, frame)) {
        return;
      }
      if (scenario === 'slow') {
        await delay(slowDelayMs);
      }
    }
    res.end();
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (res.headersSent) {
        res.destroy();
      } else {
        sendJson(res, 500, {
          type: 'error',
          error: { type: 'server_error', message: 'fake provider: internal error' },
        });
      }
    });
  });

  return {
    server,
    requests,
    appOrigin,
    host,
    /** Bind on `port` (0 = ephemeral) and return the base URL. */
    async listen(port = 0) {
      await new Promise((resolve, reject) => {
        const onError = (error) => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
      });
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('fake provider: listen did not return a TCP address');
      }
      return `http://${host}:${address.port}`;
    },
    /** Drop every recorded request (for a "refused request sent nothing" proof). */
    clearRequests() {
      requests.length = 0;
    },
    /** Stop accepting and tear down keep-alive sockets so the caller exits. */
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    },
  };
}

/**
 * One raw HTTP request. Deliberately not `fetch`: the self-test must control
 * the `Origin` header and observe a truncated response as a rejection.
 */
function httpRequest(baseUrl, path, { method = 'POST', headers = {}, body } = {}) {
  const url = new URL(path, baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('response aborted mid-stream')));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function selfTest() {
  let checks = 0;
  const ok = (name, condition, detail) => {
    checks += 1;
    if (!condition) {
      throw new Error(`${name}${detail === undefined ? '' : `: ${detail}`}`);
    }
    console.log(`ok    ${name}`);
  };

  const fake = createFakeProvider({ slowDelayMs: 4, oversizedBytes: 4096 });
  const baseUrl = await fake.listen(0);
  const appOrigin = fake.appOrigin;
  const originHeader = { origin: appOrigin };

  try {
    const address = fake.server.address();
    ok(
      'binds loopback only',
      address !== null && typeof address === 'object' && address.address === LOOPBACK_HOST,
      JSON.stringify(address),
    );
    ok('uses plain HTTP', baseUrl.startsWith('http://'), baseUrl);
    ok(
      'serves exactly the three protocol paths',
      Object.keys(PROTOCOL_PATHS).sort().join(',') ===
        '/v1/chat/completions,/v1/messages,/v1/responses',
      Object.keys(PROTOCOL_PATHS).join(','),
    );

    const markers = {
      '/v1/chat/completions': '[DONE]',
      '/v1/messages': 'message_stop',
      '/v1/responses': 'response.completed',
    };
    for (const path of Object.keys(PROTOCOL_PATHS)) {
      const response = await httpRequest(baseUrl, path, { headers: originHeader });
      ok(`${path} ok status`, response.status === 200, String(response.status));
      ok(
        `${path} streams SSE`,
        (response.headers['content-type'] ?? '').startsWith('text/event-stream'),
        String(response.headers['content-type']),
      );
      ok(
        `${path} CORS for the app origin`,
        response.headers['access-control-allow-origin'] === appOrigin,
        String(response.headers['access-control-allow-origin']),
      );
      ok(`${path} scripted text`, response.body.includes('Héllo '));
      ok(`${path} terminal marker`, response.body.includes(markers[path]));
    }

    const unauthorized = await httpRequest(baseUrl, '/v1/messages?scenario=401');
    ok('401 scenario status', unauthorized.status === 401, String(unauthorized.status));
    ok('401 scenario body', unauthorized.body.includes('authentication_error'));

    const notFound = await httpRequest(baseUrl, '/v1/messages?scenario=404');
    ok('404 scenario status', notFound.status === 404, String(notFound.status));

    const unknownPath = await httpRequest(baseUrl, '/v1/unknown');
    ok('unknown path is 404', unknownPath.status === 404, String(unknownPath.status));

    const unknownScenario = await httpRequest(baseUrl, '/v1/messages?scenario=nope');
    ok('unknown scenario is 400', unknownScenario.status === 400, String(unknownScenario.status));

    const malformed = await httpRequest(baseUrl, '/v1/responses?scenario=malformed');
    ok('malformed scenario is 200', malformed.status === 200, String(malformed.status));
    ok('malformed scenario carries invalid JSON', malformed.body.includes('{not json'));

    const started = Date.now();
    const slow = await httpRequest(baseUrl, '/v1/chat/completions?scenario=slow');
    const elapsed = Date.now() - started;
    ok('slow scenario completes', slow.body.includes('[DONE]'));
    ok('slow scenario is actually delayed', elapsed >= 15, `${elapsed}ms`);

    const oversized = await httpRequest(baseUrl, '/v1/messages?scenario=oversized');
    ok(
      'oversized scenario exceeds the scripted size',
      Buffer.byteLength(oversized.body) > 4096,
      `${Buffer.byteLength(oversized.body)} bytes`,
    );

    const redirect = await httpRequest(baseUrl, '/v1/messages?scenario=redirect');
    const redirectLocation = String(redirect.headers.location ?? '');
    ok('redirect scenario status', redirect.status === 307, String(redirect.status));
    ok(
      'redirect stays on the provider origin',
      new URL(redirectLocation).origin === new URL(baseUrl).origin,
      redirectLocation,
    );
    ok('redirect target is the ok scenario', redirectLocation.endsWith('?scenario=ok'));

    const crossOrigin = await httpRequest(baseUrl, '/v1/messages?scenario=cross-origin-redirect');
    const crossLocation = String(crossOrigin.headers.location ?? '');
    ok('cross-origin redirect status', crossOrigin.status === 307, String(crossOrigin.status));
    ok(
      'cross-origin redirect leaves the provider origin',
      new URL(crossLocation).origin !== new URL(baseUrl).origin,
      crossLocation,
    );

    await (async () => {
      let rejected = false;
      try {
        await httpRequest(baseUrl, '/v1/messages?scenario=mid-stream-close');
      } catch {
        rejected = true;
      }
      ok('mid-stream close truncates the response', rejected);
    })();

    const preflight = await httpRequest(baseUrl, '/v1/messages', {
      method: 'OPTIONS',
      headers: { ...originHeader, 'access-control-request-method': 'POST' },
    });
    ok('preflight status', preflight.status === 204, String(preflight.status));
    ok(
      'preflight CORS for the app origin',
      preflight.headers['access-control-allow-origin'] === appOrigin,
      String(preflight.headers['access-control-allow-origin']),
    );
    ok(
      'preflight allows POST',
      String(preflight.headers['access-control-allow-methods'] ?? '').includes('POST'),
      String(preflight.headers['access-control-allow-methods']),
    );

    const foreign = await httpRequest(baseUrl, '/v1/messages', {
      headers: { origin: 'http://127.0.0.1:9999' },
    });
    ok(
      'foreign origin gets no CORS grant',
      foreign.headers['access-control-allow-origin'] === undefined,
      String(foreign.headers['access-control-allow-origin']),
    );

    fake.clearRequests();
    ok('clearRequests empties the recorder', fake.requests.length === 0);
    await httpRequest(baseUrl, '/v1/messages?scenario=ok', {
      headers: {
        ...originHeader,
        'content-type': 'application/json',
        'x-probe-secret': 'super-secret-value',
        authorization: 'Bearer fake-not-a-real-credential',
      },
      body: '{}',
    });
    const record = fake.requests.at(-1);
    ok('records the method', record.method === 'POST', record.method);
    ok('records the path', record.path === '/v1/messages', record.path);
    ok('records the origin', record.origin === appOrigin, String(record.origin));
    ok(
      'records header names',
      record.headerNames.includes('x-probe-secret') &&
        record.headerNames.includes('authorization') &&
        record.headerNames.includes('origin'),
      record.headerNames.join(','),
    );
    ok(
      'never records header values',
      !JSON.stringify(fake.requests).includes('super-secret-value') &&
        !JSON.stringify(fake.requests).includes('fake-not-a-real-credential'),
    );
    ok(
      'a record has exactly four fields',
      fake.requests.every(
        (entry) => Object.keys(entry).sort().join(',') === 'headerNames,method,origin,path',
      ),
    );
  } finally {
    await fake.close();
  }

  return checks;
}

async function main(argv) {
  const mode = argv[2];
  if (mode === '--self-test') {
    const checks = await selfTest();
    console.log(`fake-provider: self-test passed (${checks} checks)`);
    return;
  }
  if (mode === '--serve') {
    const portIndex = argv.indexOf('--port');
    const port = portIndex === -1 ? 8787 : Number(argv[portIndex + 1]);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error('--port needs an integer between 0 and 65535');
    }
    const fake = createFakeProvider();
    const baseUrl = await fake.listen(port);
    console.log(`fake provider listening on ${baseUrl} (loopback, plain HTTP)`);
    console.log(`app origin for CORS: ${fake.appOrigin}`);
    console.log(`protocol paths: ${Object.keys(PROTOCOL_PATHS).join(', ')}`);
    console.log(`scenarios: ${SCENARIOS.join(', ')}`);
    return;
  }
  console.error('usage: node tooling/fake-provider/server.mjs --self-test');
  console.error('       node tooling/fake-provider/server.mjs --serve [--port 8787]');
  process.exitCode = 2;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv).catch((error) => {
    console.error(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
