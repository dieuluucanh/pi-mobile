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
import { createHash } from 'node:crypto';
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

/** Metadata listing path; optional custom base-path prefixes are preserved. */
export const LISTING_PATH = '/v1/models';

/** Scenario names accepted through `?scenario=` (default: `ok`). */
export const SCENARIOS = Object.freeze([
  'ok',
  'malformed',
  '401',
  '403',
  '404',
  '429',
  'slow',
  'oversized',
  'redirect',
  'cross-origin-redirect',
  'mid-stream-close',
  'empty',
  'paging',
  'duplicates',
  'partial',
  'listing-unavailable',
  'protocol-check',
  'typed-parts',
  'web-search',
  'web-search-no-sources',
  'web-search-fabricated-citation',
  'web-search-malformed-citation',
  'web-search-over-limit',
  'web-search-budget',
  'web-search-slow',
  'web-search-mid-stream-close',
]);

/**
 * Resolve a protocol path, allowing a custom base-path prefix (for example
 * `/team/v1/chat/completions`) and an optional `/scenario-<name>/` prefix so
 * offline tests can exercise custom paths and auth failures without a query
 * string (provider base URLs never keep query strings).
 */
function resolveProtocolPath(pathname) {
  let candidate = pathname;
  let pathScenario = null;
  const scenarioMatch = /^\/scenario-([a-z0-9-]+)(\/.*)$/.exec(candidate);
  if (scenarioMatch !== null && SCENARIOS.includes(scenarioMatch[1])) {
    pathScenario = scenarioMatch[1];
    candidate = scenarioMatch[2];
  }
  const exact = PROTOCOL_PATHS[candidate];
  if (exact !== undefined) {
    return { protocol: exact, pathScenario };
  }
  if (
    candidate === LISTING_PATH ||
    (candidate.endsWith('/models') &&
      candidate.length > '/models'.length &&
      /^\/[A-Za-z0-9._/-]+$/.test(candidate.slice(0, candidate.length - '/models'.length)) &&
      !candidate.includes('..'))
  ) {
    return { listing: true, pathScenario };
  }
  for (const known of Object.keys(PROTOCOL_PATHS)) {
    if (!candidate.endsWith(known) || candidate.length <= known.length) {
      continue;
    }
    const prefix = candidate.slice(0, candidate.length - known.length);
    if (!/^\/[A-Za-z0-9._/-]+$/.test(prefix) || prefix.includes('..')) {
      continue;
    }
    return { protocol: PROTOCOL_PATHS[known], pathScenario };
  }
  return null;
}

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

const SAFE_FILENAME = /^[^\\/]{1,120}$/u;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function decodeBase64Attachment(value, kind) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) {
    return { error: `${kind} data must be non-empty base64` };
  }
  if (!BASE64_PATTERN.test(value)) {
    return { error: `${kind} data must be valid base64` };
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) {
    return { error: `${kind} data must round-trip base64` };
  }
  return { bytes };
}

function attachmentRecord(kind, filename, mimeType, bytes) {
  return {
    kind,
    filename: filename ?? null,
    mimeType,
    byteLength: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

function decodeImageDataUrl(value) {
  if (typeof value !== 'string') {
    return { error: 'image data URL is required' };
  }
  const prefix = 'data:image/jpeg;base64,';
  if (!value.startsWith(prefix)) {
    return { error: 'image_url must be an inline data:image/jpeg;base64 URL' };
  }
  const decoded = decodeBase64Attachment(value.slice(prefix.length), 'image');
  if (decoded.error !== undefined) {
    return decoded;
  }
  if (
    decoded.bytes.length < 3 ||
    decoded.bytes[0] !== 0xff ||
    decoded.bytes[1] !== 0xd8 ||
    decoded.bytes[2] !== 0xff
  ) {
    return { error: 'image bytes are not a JPEG' };
  }
  return { ...decoded, mimeType: 'image/jpeg' };
}

function decodePdfData(value, kind) {
  const decoded = decodeBase64Attachment(value, kind);
  if (decoded.error !== undefined) {
    return decoded;
  }
  if (!decoded.bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    return { error: `${kind} bytes are not a PDF` };
  }
  return { ...decoded, mimeType: 'application/pdf' };
}

function exactKeys(value, keys) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const names = Object.keys(value);
  return names.length === keys.length && keys.every((key) => names.includes(key));
}

function validateAttachmentFilename(filename) {
  if (typeof filename !== 'string' || !SAFE_FILENAME.test(filename)) {
    return false;
  }
  for (let index = 0; index < filename.length; index += 1) {
    const code = filename.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return false;
    }
  }
  return true;
}

function parseTypedParts(protocol, body) {
  const files = [];
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { files, error: 'body must be an object' };
  }
  if (protocol === 'openai-completions') {
    if (!Array.isArray(body.messages)) return { files, error: 'messages are required' };
    for (const message of body.messages) {
      if (!Array.isArray(message?.content)) continue;
      for (const part of message.content) {
        if (!part || typeof part !== 'object' || Array.isArray(part)) {
          return { files, error: 'content part must be an object' };
        }
        if (part.type === 'text') {
          if (!exactKeys(part, ['type', 'text']) || typeof part.text !== 'string') {
            return { files, error: 'malformed text part' };
          }
          continue;
        }
        if (part.type === 'image_url') {
          if (!exactKeys(part, ['type', 'image_url'])) {
            return { files, error: 'malformed image_url part' };
          }
          if (!exactKeys(part.image_url, ['url'])) {
            return { files, error: 'image_url accepts only inline url' };
          }
          const decoded = decodeImageDataUrl(part.image_url.url);
          if (decoded.error !== undefined) return { files, error: decoded.error };
          files.push(attachmentRecord('image', null, decoded.mimeType, decoded.bytes));
          continue;
        }
        if (part.type === 'file') {
          if (!exactKeys(part, ['type', 'file'])) {
            return { files, error: 'malformed file part' };
          }
          if (!exactKeys(part.file, ['filename', 'file_data'])) {
            return { files, error: 'file part uses inline file_data and filename only' };
          }
          if (!validateAttachmentFilename(part.file.filename)) {
            return { files, error: 'invalid attachment filename' };
          }
          const decoded = decodePdfData(part.file.file_data, 'file');
          if (decoded.error !== undefined) return { files, error: decoded.error };
          files.push(attachmentRecord('file', part.file.filename, decoded.mimeType, decoded.bytes));
          continue;
        }
        return { files, error: 'unsupported content part type' };
      }
    }
    return files.length > 0
      ? { files, error: null }
      : { files, error: 'typed-parts requires an attachment' };
  }
  if (protocol === 'openai-responses') {
    if (!Array.isArray(body.input)) return { files, error: 'input is required' };
    for (const item of body.input) {
      if (!Array.isArray(item?.content)) continue;
      for (const part of item.content) {
        if (!part || typeof part !== 'object' || Array.isArray(part)) {
          return { files, error: 'content part must be an object' };
        }
        if (part.type === 'input_text') {
          if (!exactKeys(part, ['type', 'text']) || typeof part.text !== 'string') {
            return { files, error: 'malformed input_text part' };
          }
          continue;
        }
        if (part.type === 'input_image') {
          if (!exactKeys(part, ['type', 'image_url'])) {
            return { files, error: 'malformed input_image part' };
          }
          const decoded = decodeImageDataUrl(part.image_url);
          if (decoded.error !== undefined) return { files, error: decoded.error };
          files.push(attachmentRecord('image', null, decoded.mimeType, decoded.bytes));
          continue;
        }
        if (part.type === 'input_file') {
          if (!exactKeys(part, ['type', 'filename', 'file_data'])) {
            return { files, error: 'input_file uses inline file_data and filename only' };
          }
          if (!validateAttachmentFilename(part.filename)) {
            return { files, error: 'invalid attachment filename' };
          }
          const decoded = decodePdfData(part.file_data, 'file');
          if (decoded.error !== undefined) return { files, error: decoded.error };
          files.push(attachmentRecord('file', part.filename, decoded.mimeType, decoded.bytes));
          continue;
        }
        return { files, error: 'unsupported content part type' };
      }
    }
    return files.length > 0
      ? { files, error: null }
      : { files, error: 'typed-parts requires an attachment' };
  }
  // anthropic-messages
  if (!Array.isArray(body.messages)) return { files, error: 'messages are required' };
  for (const message of body.messages) {
    if (!Array.isArray(message?.content)) continue;
    for (const block of message.content) {
      if (!block || typeof block !== 'object' || Array.isArray(block)) {
        return { files, error: 'content block must be an object' };
      }
      if (block.type === 'text') {
        if (!exactKeys(block, ['type', 'text']) || typeof block.text !== 'string') {
          return { files, error: 'malformed text block' };
        }
        continue;
      }
      if (block.type === 'image') {
        if (!exactKeys(block, ['type', 'source'])) {
          return { files, error: 'malformed image block' };
        }
        if (!exactKeys(block.source, ['type', 'media_type', 'data'])) {
          return { files, error: 'image source uses base64 media_type and data only' };
        }
        if (block.source.type !== 'base64' || block.source.media_type !== 'image/jpeg') {
          return { files, error: 'image source must be base64 image/jpeg' };
        }
        const decoded = decodeBase64Attachment(block.source.data, 'image');
        if (decoded.error !== undefined) return { files, error: decoded.error };
        if (
          decoded.bytes.length < 3 ||
          decoded.bytes[0] !== 0xff ||
          decoded.bytes[1] !== 0xd8 ||
          decoded.bytes[2] !== 0xff
        ) {
          return { files, error: 'image bytes are not a JPEG' };
        }
        files.push(attachmentRecord('image', null, 'image/jpeg', decoded.bytes));
        continue;
      }
      if (block.type === 'document') {
        if (!exactKeys(block, ['type', 'source', 'title'])) {
          return { files, error: 'document block must carry base64 source and title' };
        }
        if (!exactKeys(block.source, ['type', 'media_type', 'data'])) {
          return { files, error: 'document source uses base64 media_type and data only' };
        }
        if (block.source.type !== 'base64' || block.source.media_type !== 'application/pdf') {
          return { files, error: 'document source must be base64 application/pdf' };
        }
        if (!validateAttachmentFilename(block.title)) {
          return { files, error: 'invalid attachment filename' };
        }
        const decoded = decodePdfData(block.source.data, 'document');
        if (decoded.error !== undefined) return { files, error: decoded.error };
        files.push(attachmentRecord('file', block.title, 'application/pdf', decoded.bytes));
        continue;
      }
      return { files, error: 'unsupported content block type' };
    }
  }
  return files.length > 0
    ? { files, error: null }
    : { files, error: 'typed-parts requires an attachment' };
}

function matchesExpectedAttachments(files, expected) {
  if (!Array.isArray(expected)) {
    return null;
  }
  if (files.length !== expected.length) {
    return 'attachment count does not match expectation';
  }
  for (let index = 0; index < expected.length; index += 1) {
    const actual = files[index];
    const wanted = expected[index];
    if (actual.kind !== wanted.kind) return 'attachment kind mismatch';
    if (actual.mimeType !== wanted.mimeType) return 'attachment MIME mismatch';
    if (actual.byteLength !== wanted.byteLength) return 'attachment length mismatch';
    if (actual.sha256 !== wanted.sha256) return 'attachment bytes mismatch';
    if (
      wanted.filename !== undefined &&
      wanted.filename !== null &&
      actual.filename !== wanted.filename
    ) {
      return 'attachment filename mismatch';
    }
  }
  return null;
}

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

const WEB_SEARCH_TEXT = 'Fake cited answer.';
const WEB_SEARCH_CITATIONS = Object.freeze([
  {
    type: 'url_citation',
    title: 'Fake source A',
    url: 'https://sources.example/a',
    start_index: 0,
    end_index: 4,
  },
  {
    type: 'url_citation',
    title: 'Fake source B',
    url: 'https://sources.example/b',
    start_index: 5,
    end_index: 10,
  },
]);

function webSearchToolItem(id, status) {
  return { type: 'web_search_call', id, status };
}

function webSearchMessageItem(id, text, annotations) {
  return {
    type: 'message',
    id,
    role: 'assistant',
    status: 'completed',
    content: [
      {
        type: 'output_text',
        text,
        annotations,
      },
    ],
  };
}

function webSearchCallProgress(type, itemId, outputIndex) {
  return jsonFrame({ type, item_id: itemId, output_index: outputIndex }, type);
}

function webSearchFrames(scenario) {
  const created = jsonFrame(
    { type: 'response.created', response: { id: 'resp_fake_search', status: 'in_progress' } },
    'response.created',
  );
  const textDeltas = [
    jsonFrame({ type: 'response.output_text.delta', delta: 'Fake ' }, 'response.output_text.delta'),
    jsonFrame(
      { type: 'response.output_text.delta', delta: 'cited ' },
      'response.output_text.delta',
    ),
    jsonFrame(
      { type: 'response.output_text.delta', delta: 'answer.' },
      'response.output_text.delta',
    ),
  ];
  const searching = [
    jsonFrame(
      { type: 'response.output_item.added', item: webSearchToolItem('ws_fake_1', 'in_progress') },
      'response.output_item.added',
    ),
    webSearchCallProgress('response.web_search_call.in_progress', 'ws_fake_1', 0),
    webSearchCallProgress('response.web_search_call.searching', 'ws_fake_1', 0),
  ];
  const completedTool = webSearchCallProgress('response.web_search_call.completed', 'ws_fake_1', 0);
  const completed = (annotations) =>
    jsonFrame(
      {
        type: 'response.completed',
        response: {
          id: 'resp_fake_search',
          status: 'completed',
          output: [
            webSearchToolItem('ws_fake_1', 'completed'),
            webSearchMessageItem('msg_fake_1', WEB_SEARCH_TEXT, annotations),
          ],
          usage: { input_tokens: 12, output_tokens: 6, total_tokens: 18 },
        },
      },
      'response.completed',
    );

  if (scenario === 'web-search-no-sources') {
    return [created, ...searching, ...textDeltas, completedTool, completed([])];
  }
  if (scenario === 'web-search-fabricated-citation') {
    return [
      created,
      ...textDeltas,
      jsonFrame(
        {
          type: 'response.output_text.annotation.added',
          item_id: 'msg_fake_1',
          output_index: 0,
          content_index: 0,
          annotation_index: 0,
          annotation: WEB_SEARCH_CITATIONS[0],
        },
        'response.output_text.annotation.added',
      ),
      jsonFrame(
        {
          type: 'response.completed',
          response: {
            id: 'resp_fake_search',
            status: 'completed',
            output: [
              webSearchMessageItem('msg_fake_1', WEB_SEARCH_TEXT, [WEB_SEARCH_CITATIONS[0]]),
            ],
            usage: { input_tokens: 12, output_tokens: 6, total_tokens: 18 },
          },
        },
        'response.completed',
      ),
    ];
  }
  if (scenario === 'web-search-malformed-citation') {
    const unsafe = {
      type: 'url_citation',
      title: 'Fake unsafe source',
      url: 'javascript:alert(1)',
      start_index: 0,
      end_index: 4,
    };
    return [
      created,
      ...searching,
      ...textDeltas,
      jsonFrame(
        {
          type: 'response.output_text.annotation.added',
          item_id: 'msg_fake_1',
          output_index: 0,
          content_index: 0,
          annotation_index: 0,
          annotation: unsafe,
        },
        'response.output_text.annotation.added',
      ),
      completed([unsafe]),
    ];
  }
  if (scenario === 'web-search-over-limit') {
    const frames = [created];
    for (let index = 1; index <= 6; index += 1) {
      const itemId = `ws_fake_${String(index)}`;
      frames.push(
        jsonFrame(
          { type: 'response.output_item.added', item: webSearchToolItem(itemId, 'in_progress') },
          'response.output_item.added',
        ),
      );
      frames.push(webSearchCallProgress('response.web_search_call.in_progress', itemId, index - 1));
    }
    return frames;
  }
  if (scenario === 'web-search-budget') {
    return [
      created,
      ...searching,
      jsonFrame(
        {
          type: 'response.failed',
          response: {
            id: 'resp_fake_budget',
            status: 'failed',
            error: {
              code: 'insufficient_quota',
              status: 429,
              message: 'fake provider: search budget exhausted',
            },
          },
        },
        'response.failed',
      ),
    ];
  }
  const annotationFrames = WEB_SEARCH_CITATIONS.map((annotation, index) =>
    jsonFrame(
      {
        type: 'response.output_text.annotation.added',
        item_id: 'msg_fake_1',
        output_index: 1,
        content_index: 0,
        annotation_index: index,
        annotation,
      },
      'response.output_text.annotation.added',
    ),
  );
  return [
    created,
    ...searching,
    ...textDeltas,
    ...annotationFrames,
    completedTool,
    completed([...WEB_SEARCH_CITATIONS]),
  ];
}

function validateWebSearchRequest(protocol, body) {
  if (protocol !== 'openai-responses') {
    return 'web_search requires the openai-responses protocol';
  }
  if (!Array.isArray(body.tools) || body.tools.length !== 1) {
    return 'tools must contain exactly one provider-hosted web_search tool';
  }
  const tool = body.tools[0];
  if (!exactKeys(tool, ['type']) || tool.type !== 'web_search') {
    return 'tools must be exactly [{ type: "web_search" }]';
  }
  if (body.max_tool_calls !== 5) {
    return 'max_tool_calls must be 5';
  }
  return null;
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
    expectedAttachments = null,
  } = options;

  /** @type {Array<{method: string, path: string, origin: string | null, headerNames: string[]}>} */
  const requests = [];
  /** @type {Array<{protocol: string, ok: boolean, files: Array<{kind: string, filename: string | null, mimeType: string, byteLength: number, sha256: string}>, error: string | null}>} */
  const attachmentChecks = [];
  /** @type {Array<{protocol: string, ok: boolean, error: string | null}>} */
  const searchChecks = [];
  /** Per-scenario state for the scripted partial listing scenario. */
  const listingActions = new Map();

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
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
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

  const sendRawText = (res, status, text, contentType) => {
    res.writeHead(status, {
      'Content-Type': contentType,
      'Content-Length': Buffer.byteLength(text),
    });
    res.end(text);
  };

  const listingEntries = (scenario) => {
    if (scenario === 'empty') {
      return [];
    }
    if (scenario === 'duplicates') {
      return [
        { id: 'family-model', display_name: 'Family model' },
        { id: 'vendor/shared-model', display_name: 'Vendor shared model' },
        { id: 'family-model', display_name: 'Family model duplicate' },
      ];
    }
    if (scenario === 'paging') {
      return [
        { id: 'page-model-1', display_name: 'Page model 1' },
        { id: 'page-model-2', display_name: 'Page model 2' },
        { id: 'vendor/page-model-3', display_name: 'Page model 3', context_window: 8192 },
        { id: 'page-model-4', display_name: 'Page model 4' },
        { id: 'page-model-5', display_name: 'Page model 5' },
      ];
    }
    return [
      {
        id: 'family-model',
        display_name: 'Family model',
        context_window: 8192,
        max_output_tokens: 1024,
      },
      { id: 'vendor/shared-model', display_name: 'Vendor shared model', context_length: 16384 },
      { id: 'vendor/incomplete' },
    ];
  };

  const write = (res, frame) => {
    if (res.destroyed || res.writableEnded) {
      return false;
    }
    res.write(frame);
    return true;
  };

  const readBody = (req, maxBytes = 40 * 1024 * 1024) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          reject(new Error('request body too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

  const validateProtocolRequest = (protocol, headers, rawBody) => {
    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return 'body must be JSON';
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return 'body must be an object';
    }
    if (typeof body.model !== 'string' || body.model.length === 0) {
      return 'model wire id is required';
    }
    if (body.stream !== true) {
      return 'stream must be true';
    }
    if (protocol === 'openai-completions') {
      if (!Number.isInteger(body.max_tokens) || body.max_tokens <= 0) {
        return 'max_tokens must be a positive integer';
      }
      if ('max_completion_tokens' in body) {
        return 'max_completion_tokens must not replace max_tokens';
      }
      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        return 'messages are required';
      }
      if ('reasoning_effort' in body) {
        if (typeof body.reasoning_effort !== 'string' || body.reasoning_effort.length === 0) {
          return 'reasoning_effort must be a non-empty string';
        }
      }
      return null;
    }
    if (protocol === 'openai-responses') {
      if (!Number.isInteger(body.max_output_tokens) || body.max_output_tokens <= 0) {
        return 'max_output_tokens must be a positive integer';
      }
      if (!Array.isArray(body.input) || body.input.length === 0) {
        return 'input is required';
      }
      if ('reasoning' in body) {
        if (
          typeof body.reasoning !== 'object' ||
          body.reasoning === null ||
          Array.isArray(body.reasoning)
        ) {
          return 'reasoning must be an object';
        }
        if (typeof body.reasoning.effort !== 'string' || body.reasoning.effort.length === 0) {
          return 'reasoning.effort must be a non-empty string';
        }
        if (body.reasoning.summary !== undefined && typeof body.reasoning.summary !== 'string') {
          return 'reasoning.summary must be a string when present';
        }
      }
      return null;
    }
    // anthropic-messages
    const version = headers['anthropic-version'];
    if (typeof version !== 'string' || version.length === 0) {
      return 'anthropic-version header is required';
    }
    if (!Number.isInteger(body.max_tokens) || body.max_tokens <= 0) {
      return 'max_tokens must be a positive integer';
    }
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return 'messages are required';
    }
    if ('thinking' in body) {
      const thinking = body.thinking;
      if (typeof thinking !== 'object' || thinking === null || Array.isArray(thinking)) {
        return 'thinking must be an object';
      }
      if (thinking.type === 'enabled') {
        if (!Number.isInteger(thinking.budget_tokens) || thinking.budget_tokens < 1024) {
          return 'thinking.budget_tokens must be at least 1024';
        }
        if (thinking.budget_tokens >= body.max_tokens) {
          return 'thinking.budget_tokens must be below max_tokens';
        }
      } else if (thinking.type !== 'disabled') {
        return 'thinking.type must be enabled or disabled';
      }
    }
    return null;
  };

  const handle = async (req, res) => {
    record(req);
    applyCors(req, res);

    const url = new URL(req.url ?? '/', 'http://loopback');
    const path = url.pathname;
    const route = resolveProtocolPath(path);
    const scenario = url.searchParams.get('scenario') ?? route?.pathScenario ?? defaultScenario;

    const isSearchScenario = scenario.startsWith('web-search');
    let requestBody = '';
    if (scenario === 'protocol-check' || scenario === 'typed-parts' || isSearchScenario) {
      try {
        requestBody = await readBody(req);
      } catch {
        sendJson(res, 413, {
          type: 'error',
          error: {
            type: 'invalid_request_error',
            message: 'fake provider: request body too large',
          },
        });
        return;
      }
    } else {
      req.resume();
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Content-Length': '0' });
      res.end();
      return;
    }

    if (route === null) {
      sendJson(res, 404, {
        type: 'error',
        error: { type: 'not_found_error', message: 'fake provider: unknown path' },
      });
      return;
    }
    const isListing = route.listing === true;
    const protocol = isListing ? null : route.protocol;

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
    if (scenario === '403') {
      sendJson(res, 403, {
        type: 'error',
        error: { type: 'permission_error', message: 'fake provider: credential not permitted' },
      });
      return;
    }
    if (scenario === '429') {
      sendJson(res, 429, {
        type: 'error',
        error: { type: 'rate_limit_error', message: 'fake provider: slow down' },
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
    if (scenario === 'listing-unavailable' && isListing) {
      sendJson(res, 404, {
        type: 'error',
        error: { type: 'not_found_error', message: 'fake provider: listing unavailable' },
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

    if (isSearchScenario && !isListing) {
      let parsedBody;
      try {
        parsedBody = JSON.parse(requestBody);
      } catch {
        parsedBody = null;
      }
      const invalid =
        parsedBody === null || typeof parsedBody !== 'object' || Array.isArray(parsedBody)
          ? 'body must be an object'
          : (validateProtocolRequest(protocol, req.headers, requestBody) ??
            validateWebSearchRequest(protocol, parsedBody));
      searchChecks.push({ protocol, ok: invalid === null, error: invalid });
      if (invalid !== null) {
        sendJson(res, 400, {
          type: 'error',
          error: { type: 'invalid_request_error', message: `fake provider: ${invalid}` },
        });
        return;
      }
    }

    if ((scenario === 'protocol-check' || scenario === 'typed-parts') && !isListing) {
      const invalid = validateProtocolRequest(protocol, req.headers, requestBody);
      if (invalid !== null) {
        if (scenario === 'typed-parts') {
          attachmentChecks.push({ protocol, ok: false, files: [], error: invalid });
        }
        sendJson(res, 400, {
          type: 'error',
          error: { type: 'invalid_request_error', message: `fake provider: ${invalid}` },
        });
        return;
      }
      if (scenario === 'typed-parts') {
        let parsedBody;
        try {
          parsedBody = JSON.parse(requestBody);
        } catch {
          parsedBody = null;
        }
        const parsed = parseTypedParts(protocol, parsedBody);
        let mismatch = parsed.error;
        if (mismatch === null) {
          mismatch = matchesExpectedAttachments(parsed.files, expectedAttachments);
        }
        const ok = mismatch === null;
        attachmentChecks.push({ protocol, ok, files: parsed.files, error: mismatch });
        if (!ok) {
          sendJson(res, 400, {
            type: 'error',
            error: { type: 'invalid_request_error', message: `fake provider: ${mismatch}` },
          });
          return;
        }
      }
    }

    if (isListing) {
      if (scenario === 'slow') {
        await delay(slowDelayMs);
        if (res.destroyed || res.writableEnded) {
          return;
        }
      }
      if (scenario === 'malformed') {
        sendRawText(res, 200, 'data: {not json\n', 'application/json; charset=utf-8');
        return;
      }
      if (scenario === 'oversized') {
        sendJson(res, 200, { data: [{ id: 'x'.repeat(oversizedBytes) }] });
        return;
      }
      if (scenario === 'partial') {
        const after = url.searchParams.get('after_id');
        const state = listingActions.get('partial') ?? { actions: 0 };
        if (after === null) {
          state.actions += 1;
          listingActions.set('partial', state);
          if (state.actions === 1) {
            sendJson(res, 200, {
              object: 'list',
              data: [
                { id: 'alpha-model', display_name: 'Alpha model' },
                { id: 'beta-model', display_name: 'Beta model' },
                { id: 'gamma-model', display_name: 'Gamma model' },
              ],
              has_more: false,
              last_id: 'gamma-model',
            });
            return;
          }
          sendJson(res, 200, {
            object: 'list',
            data: [{ id: 'beta-model', display_name: 'Beta model refreshed' }],
            has_more: true,
            last_id: 'partial-1',
          });
          return;
        }
        const stepMatch = /^partial-([0-9]+)$/.exec(after);
        const step = stepMatch === null ? 1 : Number(stepMatch[1]);
        sendJson(res, 200, {
          object: 'list',
          data: [{ id: `delta-${String(step)}`, display_name: `Delta ${String(step)}` }],
          has_more: true,
          last_id: `partial-${String(step + 1)}`,
        });
        return;
      }
      const entries = listingEntries(scenario);
      if (scenario === 'paging') {
        const pageSize = 2;
        const after = url.searchParams.get('after_id');
        let start = 0;
        if (after !== null) {
          const index = entries.findIndex((entry) => entry.id === after);
          start = index === -1 ? entries.length : index + 1;
        }
        const page = entries.slice(start, start + pageSize);
        const hasMore = start + pageSize < entries.length;
        sendJson(res, 200, {
          object: 'list',
          data: page,
          has_more: hasMore,
          first_id: page[0]?.id ?? null,
          last_id: page[page.length - 1]?.id ?? null,
        });
        return;
      }
      sendJson(res, 200, { object: 'list', data: entries, has_more: false });
      return;
    }

    res.writeHead(200, SSE_HEADERS);

    if (scenario === 'mid-stream-close') {
      write(res, partialFrame(protocol));
      res.destroy();
      return;
    }
    if (scenario === 'web-search-mid-stream-close') {
      write(
        res,
        jsonFrame(
          { type: 'response.created', response: { id: 'resp_fake_closed', status: 'in_progress' } },
          'response.created',
        ),
      );
      write(
        res,
        jsonFrame(
          {
            type: 'response.web_search_call.in_progress',
            item_id: 'ws_fake_closed',
            output_index: 0,
          },
          'response.web_search_call.in_progress',
        ),
      );
      res.destroy();
      return;
    }

    let frames;
    if (scenario === 'malformed') {
      frames = malformedFrames(protocol);
    } else if (scenario === 'oversized') {
      frames = oversizedFrames(protocol, oversizedBytes);
    } else if (isSearchScenario) {
      frames = webSearchFrames(scenario);
    } else {
      frames = okFrames(protocol);
    }

    for (const frame of frames) {
      if (!write(res, frame)) {
        return;
      }
      if (scenario === 'slow' || scenario === 'web-search-slow') {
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
    attachmentChecks,
    searchChecks,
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
      attachmentChecks.length = 0;
      searchChecks.length = 0;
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

    const listing = await httpRequest(baseUrl, LISTING_PATH, {
      method: 'GET',
      headers: originHeader,
    });
    ok('listing status is 200', listing.status === 200, String(listing.status));
    ok('listing returns JSON', String(listing.headers['content-type']).includes('json'));
    ok('listing includes a vendor/model wire id', listing.body.includes('vendor/shared-model'));
    ok('listing includes incomplete metadata', listing.body.includes('vendor/incomplete'));

    const prefixedListing = await httpRequest(baseUrl, '/team/v1/models', {
      method: 'GET',
      headers: originHeader,
    });
    ok('prefixed listing status is 200', prefixedListing.status === 200);

    const pagedFirst = await httpRequest(baseUrl, '/v1/models?scenario=paging&limit=50', {
      method: 'GET',
      headers: originHeader,
    });
    const pagedFirstJson = JSON.parse(pagedFirst.body);
    ok('paging first page has two entries', pagedFirstJson.data.length === 2);
    ok('paging first page has_more', pagedFirstJson.has_more === true);
    const pagedSecond = await httpRequest(
      baseUrl,
      `/v1/models?scenario=paging&limit=50&after_id=${encodeURIComponent(pagedFirstJson.last_id)}`,
      { method: 'GET', headers: originHeader },
    );
    const pagedSecondJson = JSON.parse(pagedSecond.body);
    ok(
      'paging second page advances with after_id',
      pagedSecondJson.data[0]?.id !== pagedFirstJson.data[0]?.id,
    );

    const emptyListing = await httpRequest(baseUrl, '/v1/models?scenario=empty', {
      method: 'GET',
      headers: originHeader,
    });
    ok('empty listing has no data', JSON.parse(emptyListing.body).data.length === 0);

    const duplicateListing = await httpRequest(baseUrl, '/v1/models?scenario=duplicates', {
      method: 'GET',
      headers: originHeader,
    });
    ok(
      'duplicates scenario includes a repeated id',
      JSON.stringify(
        JSON.parse(duplicateListing.body).data.filter((e) => e.id === 'family-model').length,
      ) === '2',
    );

    const rateLimitedListing = await httpRequest(baseUrl, '/v1/models?scenario=429', {
      method: 'GET',
      headers: originHeader,
    });
    ok('429 listing status', rateLimitedListing.status === 429, String(rateLimitedListing.status));
    const unavailableListing = await httpRequest(
      baseUrl,
      '/v1/models?scenario=listing-unavailable',
      { method: 'GET', headers: originHeader },
    );
    ok(
      'listing-unavailable listing status',
      unavailableListing.status === 404,
      String(unavailableListing.status),
    );
    const listingUnavailableChat = await httpRequest(
      baseUrl,
      '/v1/chat/completions?scenario=listing-unavailable',
      {
        headers: { ...originHeader, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'manual-model',
          messages: [{ role: 'user', content: 'hi' }],
          stream: true,
          max_tokens: 64,
        }),
      },
    );
    ok(
      'listing-unavailable chat still streams',
      listingUnavailableChat.status === 200 && listingUnavailableChat.body.includes('[DONE]'),
      String(listingUnavailableChat.status),
    );
    const forbiddenListing = await httpRequest(baseUrl, '/v1/models?scenario=403', {
      method: 'GET',
      headers: originHeader,
    });
    ok('403 listing status', forbiddenListing.status === 403, String(forbiddenListing.status));
    const malformedListing = await httpRequest(baseUrl, '/v1/models?scenario=malformed', {
      method: 'GET',
      headers: originHeader,
    });
    ok(
      'malformed listing is 200 invalid JSON',
      malformedListing.status === 200 && malformedListing.body.includes('{not json'),
    );
    const oversizedListing = await httpRequest(baseUrl, '/v1/models?scenario=oversized', {
      method: 'GET',
      headers: originHeader,
    });
    ok(
      'oversized listing exceeds the scripted size',
      Buffer.byteLength(oversizedListing.body) > 4096,
      `${Buffer.byteLength(oversizedListing.body)} bytes`,
    );

    const checkedCompletion = await httpRequest(
      baseUrl,
      '/scenario-protocol-check/v1/chat/completions',
      {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'vendor/model',
          messages: [{ role: 'user', content: 'hi' }],
          stream: true,
          max_tokens: 64,
          reasoning_effort: 'xhigh',
        }),
      },
    );
    ok('protocol-check accepts a valid Completions body', checkedCompletion.status === 200);
    const badCompletion = await httpRequest(
      baseUrl,
      '/scenario-protocol-check/v1/chat/completions',
      {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'vendor/model', messages: [], stream: true }),
      },
    );
    ok(
      'protocol-check refuses a Completions body without max_tokens',
      badCompletion.status === 400,
    );
    const checkedResponses = await httpRequest(baseUrl, '/scenario-protocol-check/v1/responses', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'vendor/model',
        input: [{ role: 'user', content: 'hi' }],
        stream: true,
        max_output_tokens: 64,
        reasoning: { effort: 'xhigh', summary: 'auto' },
      }),
    });
    ok('protocol-check accepts a valid Responses body', checkedResponses.status === 200);
    const checkedMessages = await httpRequest(baseUrl, '/scenario-protocol-check/v1/messages', {
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: 'vendor/model',
        max_tokens: 5000,
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
        thinking: { type: 'enabled', budget_tokens: 4096 },
      }),
    });
    ok(
      'protocol-check accepts a valid Messages body and version header',
      checkedMessages.status === 200,
    );
    const badMessages = await httpRequest(baseUrl, '/scenario-protocol-check/v1/messages', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'vendor/model',
        max_tokens: 10,
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
    ok('protocol-check refuses a Messages body without version header', badMessages.status === 400);

    const typedPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8');
    const typedParts = createFakeProvider({
      expectedAttachments: [
        {
          kind: 'file',
          filename: 'report.pdf',
          mimeType: 'application/pdf',
          byteLength: typedPdf.length,
          sha256: createHash('sha256').update(typedPdf).digest('hex'),
        },
      ],
    });
    const typedBase = await typedParts.listen(0);
    try {
      const goodTyped = await httpRequest(typedBase, '/scenario-typed-parts/v1/chat/completions', {
        headers: { ...originHeader, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'vendor/model',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'read' },
                {
                  type: 'file',
                  file: {
                    filename: 'report.pdf',
                    file_data: typedPdf.toString('base64'),
                  },
                },
              ],
            },
          ],
          stream: true,
          max_tokens: 64,
        }),
      });
      ok('typed-parts accepts exact inline PDF bytes', goodTyped.status === 200);
      ok(
        'typed-parts records only metadata checks',
        typedParts.attachmentChecks.length === 1 &&
          typedParts.attachmentChecks[0].ok === true &&
          typedParts.attachmentChecks[0].files[0].filename === 'report.pdf',
      );
      const invented = await httpRequest(typedBase, '/scenario-typed-parts/v1/chat/completions', {
        headers: { ...originHeader, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'vendor/model',
          messages: [
            {
              role: 'user',
              content: [{ type: 'file', file: { file_id: 'file-123', filename: 'report.pdf' } }],
            },
          ],
          stream: true,
          max_tokens: 64,
        }),
      });
      ok('typed-parts refuses invented file_id parts', invented.status === 400);
    } finally {
      await typedParts.close();
    }

    const searchBody = (patch = {}) =>
      JSON.stringify({
        model: 'vendor/model',
        input: [{ role: 'user', content: 'unique-query-marker-should-not-be-recorded' }],
        stream: true,
        max_output_tokens: 128,
        tools: [{ type: 'web_search' }],
        max_tool_calls: 5,
        ...patch,
      });
    const searchHeaders = {
      ...originHeader,
      'content-type': 'application/json',
      authorization: 'Bearer fake-search-not-a-real-secret',
    };
    const webSearch = await httpRequest(baseUrl, '/scenario-web-search/v1/responses', {
      headers: searchHeaders,
      body: searchBody(),
    });
    ok('web-search status is 200', webSearch.status === 200, String(webSearch.status));
    ok(
      'web-search streams searching progress and completed events',
      webSearch.body.includes('response.web_search_call.searching') &&
        webSearch.body.includes('response.output_text.annotation.added') &&
        webSearch.body.includes('response.completed'),
    );
    ok(
      'web-search returns deterministic citations and spans',
      webSearch.body.includes('Fake source A') &&
        webSearch.body.includes('"start_index":0') &&
        webSearch.body.includes('"end_index":4'),
    );
    ok(
      'web-search validates the exact tool and cap shape',
      fake.searchChecks.at(-1)?.ok === true &&
        fake.searchChecks.at(-1)?.protocol === 'openai-responses',
    );
    ok(
      'web-search recorder stores no query or secret value',
      !JSON.stringify(fake.requests).includes('unique-query-marker-should-not-be-recorded') &&
        !JSON.stringify(fake.requests).includes('fake-search-not-a-real-secret') &&
        !JSON.stringify(fake.searchChecks).includes('unique-query-marker-should-not-be-recorded') &&
        !JSON.stringify(fake.searchChecks).includes('fake-search-not-a-real-secret'),
    );
    const missingTools = await httpRequest(baseUrl, '/scenario-web-search/v1/responses', {
      headers: searchHeaders,
      body: searchBody({ tools: undefined }),
    });
    ok(
      'web-search refuses a missing tool',
      missingTools.status === 400,
      String(missingTools.status),
    );
    ok(
      'web-search records the missing-tool refusal',
      fake.searchChecks.at(-1)?.ok === false &&
        String(fake.searchChecks.at(-1)?.error).includes('tools'),
    );
    const wrongCap = await httpRequest(baseUrl, '/scenario-web-search/v1/responses', {
      headers: searchHeaders,
      body: searchBody({ max_tool_calls: 9 }),
    });
    ok('web-search refuses a widened cap', wrongCap.status === 400, String(wrongCap.status));
    const inventedTool = await httpRequest(baseUrl, '/scenario-web-search/v1/responses', {
      headers: searchHeaders,
      body: searchBody({ tools: [{ type: 'web_search_preview' }] }),
    });
    ok(
      'web-search refuses an invented tool type',
      inventedTool.status === 400,
      String(inventedTool.status),
    );
    const noSources = await httpRequest(baseUrl, '/scenario-web-search-no-sources/v1/responses', {
      headers: searchHeaders,
      body: searchBody(),
    });
    ok(
      'web-search-no-sources streams a search without citations',
      noSources.status === 200 &&
        noSources.body.includes('response.web_search_call.searching') &&
        !noSources.body.includes('url_citation'),
      String(noSources.status),
    );
    const fabricated = await httpRequest(
      baseUrl,
      '/scenario-web-search-fabricated-citation/v1/responses',
      { headers: searchHeaders, body: searchBody() },
    );
    ok(
      'web-search-fabricated-citation streams a citation without a search call',
      fabricated.status === 200 &&
        fabricated.body.includes('url_citation') &&
        !fabricated.body.includes('web_search_call'),
      String(fabricated.status),
    );
    const malformedCitation = await httpRequest(
      baseUrl,
      '/scenario-web-search-malformed-citation/v1/responses',
      { headers: searchHeaders, body: searchBody() },
    );
    ok(
      'web-search-malformed-citation streams an unsafe citation',
      malformedCitation.status === 200 && malformedCitation.body.includes('javascript:alert(1)'),
      String(malformedCitation.status),
    );
    const overLimit = await httpRequest(baseUrl, '/scenario-web-search-over-limit/v1/responses', {
      headers: searchHeaders,
      body: searchBody(),
    });
    ok(
      'web-search-over-limit streams six distinct tool calls',
      overLimit.status === 200 &&
        overLimit.body.includes('ws_fake_1') &&
        overLimit.body.includes('ws_fake_6'),
      String(overLimit.status),
    );
    const budget = await httpRequest(baseUrl, '/scenario-web-search-budget/v1/responses', {
      headers: searchHeaders,
      body: searchBody(),
    });
    ok(
      'web-search-budget reports provider budget exhaustion',
      budget.status === 200 && budget.body.includes('insufficient_quota'),
      String(budget.status),
    );
    const searchStarted = Date.now();
    const slowSearch = await httpRequest(baseUrl, '/scenario-web-search-slow/v1/responses', {
      headers: searchHeaders,
      body: searchBody(),
    });
    ok(
      'web-search-slow is delayed and completes',
      slowSearch.body.includes('response.completed') && Date.now() - searchStarted >= 15,
      `${String(Date.now() - searchStarted)}ms`,
    );
    await (async () => {
      let rejected = false;
      try {
        await httpRequest(baseUrl, '/scenario-web-search-mid-stream-close/v1/responses', {
          headers: searchHeaders,
          body: searchBody(),
        });
      } catch {
        rejected = true;
      }
      ok('web-search mid-stream close truncates the response', rejected);
    })();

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
