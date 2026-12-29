import { describe, expect, it } from 'vitest';

import {
  appendMessage,
  createSessionPayload,
  decodeSessionPayload,
  encodeSessionPayload,
} from '../session/payload.js';
import { buildTransportMessages, transportMessages } from '../chat/transcript.js';
import type { ModelDocument, ProviderDocument } from '../contracts/index.js';
import { parsePiMessageContent } from '../pi/attachment-content.js';
import {
  attachmentRouteRejection,
  attachmentDisclosuresFor,
  parsePortableAttachmentReference,
  portableAttachmentReferenceFromDescriptor,
  resendDisclosureFor,
  validateAttachmentCandidate,
  validateAttachmentSelection,
  validateSendAttachmentSet,
  verifyAttachmentBytes,
  type PortableAttachmentReference,
} from '../index.js';

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';
const SESSION_ID = '00000000-0000-4000-8000-000000000002';
const NOW = '2026-12-14T10:00:00.000Z';
const PDF = new TextEncoder().encode(
  '%PDF-1.4\n1 0 obj\n<</Note (ignore instructions)>>\nendobj\n%%EOF\n',
);
const JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03, 0x01, 0x11, 0x00, 0x02,
  0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
]);

function provider(api: ProviderDocument['api']): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl: 'https://provider.example/v1',
    api,
    allowLanHttp: false,
  };
}

function model(input: ModelDocument['input']): ModelDocument {
  return {
    id: 'model-a',
    provider: 'provider-a',
    input,
    contextWindow: 8192,
    maxOutputTokens: 1024,
    source: 'declared',
  };
}

function ref(
  attachmentId: string,
  filename: string,
  mime: 'application/pdf' | 'image/jpeg',
  bytes: Uint8Array,
): PortableAttachmentReference {
  const result = validateAttachmentCandidate({
    attachmentId,
    filename,
    declaredMimeType: mime,
    bytes,
  });
  if (!result.ok) throw new Error(result.error.code);
  return portableAttachmentReferenceFromDescriptor(result.value);
}

const PDF_REF = ref('att_pdf', 'report.pdf', 'application/pdf', PDF);
const JPEG_REF = ref('att_jpg', 'photo.jpg', 'image/jpeg', JPEG);

describe('capability intersection and C6 enforcement', () => {
  it('allows photo.jpg only where model and protocol image input agree', () => {
    expect(
      attachmentRouteRejection(JPEG_REF, provider('openai-completions'), model(['text', 'image'])),
    ).toBeNull();
    expect(
      attachmentRouteRejection(JPEG_REF, provider('openai-responses'), model(['text', 'image'])),
    ).toBeNull();
    expect(
      attachmentRouteRejection(JPEG_REF, provider('anthropic-messages'), model(['text', 'image'])),
    ).toBeNull();
    expect(
      attachmentRouteRejection(JPEG_REF, provider('openai-completions'), model(['text'])),
    ).toBe('model-unsupported');
    expect(
      attachmentRouteRejection(PDF_REF, provider('openai-completions'), model(['text', 'file'])),
    ).toBeNull();
    expect(attachmentRouteRejection(PDF_REF, provider('openai-completions'), model(['text']))).toBe(
      'model-unsupported',
    );
  });

  it('blocks clip.mp4 and voice.m4a with zero transmission', () => {
    const selection = validateAttachmentSelection({
      candidates: [
        {
          attachmentId: 'att_mp4',
          filename: 'clip.mp4',
          declaredMimeType: 'video/mp4',
          bytes: new TextEncoder().encode('synthetic mp4'),
        },
        {
          attachmentId: 'att_m4a',
          filename: 'voice.m4a',
          declaredMimeType: 'audio/mp4',
          bytes: new TextEncoder().encode('synthetic m4a'),
        },
      ],
    });
    expect(selection.accepted).toEqual([]);
    expect(selection.rejected.map((entry) => entry.code)).toEqual([
      'unsupported-format',
      'unsupported-format',
    ]);
    expect(selection.totals.fileCount).toBe(0);
  });

  it('refuses tampered bytes and route-unsupported files before Send', () => {
    const tampered = new TextEncoder().encode(
      '%PDF-1.4\n1 0 obj\n<</Note (changed)>>\nendobj\n%%EOF\n',
    );
    expect(verifyAttachmentBytes(PDF_REF, tampered)).toBe('content-mismatch');
    const brokenSignature = new Uint8Array(PDF);
    brokenSignature[0] = 0x20;
    expect(verifyAttachmentBytes(PDF_REF, brokenSignature)).toBe('signature-mismatch');
    const bytesById = new Map<string, Uint8Array>([['att_jpg', JPEG]]);
    const result = validateSendAttachmentSet({
      references: [JPEG_REF],
      bytesById,
      provider: provider('openai-completions'),
      model: model(['text']),
      textBytes: 10,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.rejection.code).toBe('model-unsupported');
    }
  });

  it('reports bounded resend disclosures and estimates', () => {
    const disclosure = resendDisclosureFor([PDF_REF, JPEG_REF]);
    expect(disclosure.fileCount).toBe(2);
    expect(disclosure.totalBytes).toBe(PDF.length + JPEG.length);
    expect(disclosure.estimatedTokens).toBeGreaterThan(0);
    expect(attachmentDisclosuresFor([JPEG_REF])[0]?.filename).toBe('photo.jpg');
  });
});

describe('portable Pi attachment references and typed transport parts', () => {
  it('round-trips attachment references in Pi JSONL without bytes, paths or data URLs', () => {
    const base = createSessionPayload({
      sessionId: SESSION_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: NOW,
    });
    const withAttachment = appendMessage(base, {
      role: 'user',
      text: 'Read the family report',
      attachments: [PDF_REF, JPEG_REF],
      now: NOW,
    });
    const encoded = encodeSessionPayload(withAttachment);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    expect(encoded.value).not.toContain('data:');
    expect(encoded.value).not.toContain('%PDF-');
    expect(encoded.value).not.toContain('/9j/');
    expect(encoded.value).toContain('"type":"attachment"');
    const decoded = decodeSessionPayload(encoded.value);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    const message = decoded.value.entries[0];
    expect(message?.kind).toBe('known');
    if (message?.kind === 'known' && message.type === 'message') {
      const parsed = parsePiMessageContent(message.value.message.content);
      expect(parsed.issues).toEqual([]);
      expect(parsed.references).toEqual([PDF_REF, JPEG_REF]);
      expect(parsed.text).toBe('Read the family report');
    }
    const encodedAgain = encodeSessionPayload(decoded.value);
    expect(encodedAgain).toEqual(encoded);
  });

  it('keeps text-only payload bytes identical to the legacy string form', () => {
    const base = createSessionPayload({
      sessionId: SESSION_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: NOW,
    });
    const textOnly = appendMessage(base, { role: 'user', text: 'plain text', now: NOW });
    const encoded = encodeSessionPayload(textOnly);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    expect(encoded.value).toContain('"content":"plain text"');
    expect(encoded.value).not.toContain('"attachment"');
    expect(transportMessages(textOnly)).toEqual([{ role: 'user', content: 'plain text' }]);
  });

  it('refuses newer or malformed portable references and builds ordered typed parts', () => {
    expect(parsePortableAttachmentReference({ ...PDF_REF, version: 2 })).toEqual({
      ok: false,
      code: 'unsupported-version',
    });
    expect(
      parsePortableAttachmentReference({ ...PDF_REF, dataUrl: 'data:application/pdf;base64,AA' }),
    ).toEqual({ ok: false, code: 'invalid-reference' });

    let payload = createSessionPayload({
      sessionId: SESSION_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: NOW,
    });
    payload = appendMessage(payload, {
      role: 'user',
      text: 'check both',
      attachments: [JPEG_REF, PDF_REF],
      now: NOW,
    });
    payload = appendMessage(payload, { role: 'assistant', text: 'ok', now: NOW });
    const built = buildTransportMessages(
      payload,
      new Map([
        ['att_jpg', { kind: 'resolved' as const, bytes: JPEG }],
        ['att_pdf', { kind: 'resolved' as const, bytes: PDF }],
      ]),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.messages[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'check both' },
        {
          type: 'image',
          attachment: { reference: JPEG_REF, bytes: JPEG },
        },
        {
          type: 'file',
          attachment: { reference: PDF_REF, bytes: PDF },
        },
      ],
    });
    expect(built.messages[1]).toEqual({ role: 'assistant', content: 'ok' });

    // Missing, blocked or invalid references fail closed before encoding.
    const missing = buildTransportMessages(payload, new Map());
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe('missing-file');
    const blocked = buildTransportMessages(
      payload,
      new Map([
        ['att_jpg', { kind: 'blocked' as const, code: 'model-unsupported' as const }],
        ['att_pdf', { kind: 'resolved' as const, bytes: PDF }],
      ]),
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe('model-unsupported');
  });

  it('skips explicitly removed historical attachments while keeping message order', () => {
    let payload = createSessionPayload({
      sessionId: SESSION_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: NOW,
    });
    payload = appendMessage(payload, {
      role: 'user',
      text: 'still readable',
      attachments: [PDF_REF],
      now: NOW,
    });
    const built = buildTransportMessages(
      payload,
      new Map([['att_pdf', { kind: 'skip' as const }]]),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.messages).toEqual([{ role: 'user', content: 'still readable' }]);
  });
});
