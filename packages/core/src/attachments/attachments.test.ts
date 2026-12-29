import { describe, expect, it } from 'vitest';

import {
  ATTACHMENT_MANIFEST_VERSION,
  ATTACHMENT_MAX_ENCODED_REQUEST_BYTES,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_TOTAL_BYTES,
  attachmentMetadataFromDescriptor,
  attachmentReferenceFromMetadata,
  attachmentStateScope,
  attachmentTrayReducer,
  canTransitionAttachment,
  createAttachmentTrayState,
  emptyAttachmentManifest,
  estimateAttachmentTokens,
  explicitSendSequence,
  isDraftAttachmentState,
  isHistoricalAttachmentState,
  metadataRemovalDisposition,
  parseAttachmentManifest,
  parseAttachmentMetadata,
  pickAndValidateAttachments,
  removeManifestReference,
  resolveAttachmentAvailability,
  sanitizeAttachmentFilename,
  sha256Hex,
  transitionAttachment,
  trayIncludedAttachments,
  trayIncludedBytes,
  uniqueAttachmentFilename,
  upsertManifestReference,
  validateAttachmentCandidate,
  validateAttachmentSelection,
  type AttachmentCandidate,
  type AttachmentPickerPort,
  type AttachmentTrayAction,
  type ValidatedAttachmentDescriptor,
} from '../index.js';

const encoder = new TextEncoder();

function pdfBytes(extra = ''): Uint8Array {
  return encoder.encode(`%PDF-1.4\n1 0 obj\n<<>>\nendobj\n${extra}%%EOF\n`);
}

function jpegBytes(width = 200, height = 100): Uint8Array {
  const bytes = new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x11,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
    0xff,
    0xd9,
  ]);
  return bytes;
}

function candidate(
  overrides: Partial<AttachmentCandidate> & Pick<AttachmentCandidate, 'attachmentId'>,
): AttachmentCandidate {
  return {
    filename: 'report.pdf',
    declaredMimeType: 'application/pdf',
    bytes: pdfBytes(),
    ...overrides,
  };
}

function descriptor(
  attachmentId: string,
  overrides: Partial<ValidatedAttachmentDescriptor> = {},
): ValidatedAttachmentDescriptor {
  return {
    attachmentId,
    filename: `${attachmentId}.pdf`,
    format: 'pdf',
    mimeType: 'application/pdf',
    extension: '.pdf',
    byteLength: pdfBytes().length,
    sha256: sha256Hex(pdfBytes()),
    metadataRemoval: 'not-removed',
    ...overrides,
  };
}

describe('attachment descriptors and signatures', () => {
  it('computes the standard SHA-256 vector', () => {
    expect(sha256Hex(encoder.encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('accepts a valid PDF and JPEG with matching MIME and extension', () => {
    const pdf = validateAttachmentCandidate(candidate({ attachmentId: 'att_pdf_1' }));
    expect(pdf.ok).toBe(true);
    if (pdf.ok) {
      expect(pdf.value.format).toBe('pdf');
      expect(pdf.value.mimeType).toBe('application/pdf');
      expect(pdf.value.extension).toBe('.pdf');
      expect(pdf.value.filename).toBe('report.pdf');
      expect(pdf.value.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    const jpeg = validateAttachmentCandidate({
      attachmentId: 'att_jpg_1',
      filename: 'photo.JPG',
      declaredMimeType: 'image/jpeg',
      bytes: jpegBytes(640, 480),
    });
    expect(jpeg.ok).toBe(true);
    if (jpeg.ok) {
      expect(jpeg.value.format).toBe('jpeg');
      expect(jpeg.value.dimensions).toEqual({ width: 640, height: 480 });
      expect(jpeg.value.extension).toBe('.jpg');
    }
  });

  it('rejects misleading types, signatures, unsupported formats and mismatches', () => {
    const cases: Array<[AttachmentCandidate, string]> = [
      [
        {
          attachmentId: 'att_txt',
          filename: 'photo.jpg',
          declaredMimeType: 'image/jpeg',
          bytes: encoder.encode('not a jpeg at all'),
        },
        'signature-mismatch',
      ],
      [
        {
          attachmentId: 'att_pdf_as_jpg',
          filename: 'photo.jpg',
          declaredMimeType: 'image/jpeg',
          bytes: pdfBytes(),
        },
        'signature-mismatch',
      ],
      [
        {
          attachmentId: 'att_jpg_as_pdf',
          filename: 'report.pdf',
          declaredMimeType: 'application/pdf',
          bytes: jpegBytes(),
        },
        'signature-mismatch',
      ],
      [
        {
          attachmentId: 'att_mime',
          filename: 'report.pdf',
          declaredMimeType: 'image/jpeg',
          bytes: pdfBytes(),
        },
        'mime-mismatch',
      ],
      [
        {
          attachmentId: 'att_mp4',
          filename: 'clip.mp4',
          declaredMimeType: 'video/mp4',
          bytes: encoder.encode('fake mp4'),
        },
        'unsupported-format',
      ],
      [
        {
          attachmentId: 'att_m4a',
          filename: 'voice.m4a',
          declaredMimeType: 'audio/mp4',
          bytes: encoder.encode('fake m4a'),
        },
        'unsupported-format',
      ],
      [
        {
          attachmentId: 'att_png',
          filename: 'image.png',
          declaredMimeType: 'image/png',
          bytes: encoder.encode('\x89PNG\r\n\x1a\n'),
        },
        'unsupported-format',
      ],
      [
        {
          attachmentId: 'att_empty',
          filename: 'empty.pdf',
          declaredMimeType: 'application/pdf',
          bytes: new Uint8Array(),
        },
        'empty-file',
      ],
      [
        {
          attachmentId: 'att_truncated_pdf',
          filename: 'truncated.pdf',
          declaredMimeType: 'application/pdf',
          bytes: encoder.encode('%PDF-1.7\nbody without eof'),
        },
        'signature-mismatch',
      ],
    ];
    for (const [input, code] of cases) {
      const result = validateAttachmentCandidate(input);
      expect(result.ok, input.filename).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe(code);
      }
    }
  });

  it('rejects invalid JPEG dimensions and oversized dimensions without decoding', () => {
    const zero = jpegBytes(0, 100);
    const invalid = validateAttachmentCandidate({
      attachmentId: 'att_zero',
      filename: 'zero.jpg',
      declaredMimeType: 'image/jpeg',
      bytes: zero,
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error.code).toBe('dimensions-invalid');
    }
    const huge = validateAttachmentCandidate({
      attachmentId: 'att_huge',
      filename: 'huge.jpg',
      declaredMimeType: 'image/jpeg',
      bytes: jpegBytes(20_000, 20_000),
    });
    expect(huge.ok).toBe(false);
    if (!huge.ok) {
      expect(huge.error.code).toBe('dimensions-too-large');
    }
  });

  it('sanitizes untrusted names and disambiguates duplicate names', () => {
    expect(sanitizeAttachmentFilename('../../etc/passwd.pdf')).toBe('passwd.pdf');
    expect(sanitizeAttachmentFilename('dir\\photo.jpg')).toBe('photo.jpg');
    expect(sanitizeAttachmentFilename('bad\u0000name.pdf')).toBe('badname.pdf');
    expect(sanitizeAttachmentFilename('...')).toBe('');
    const used = new Set(['photo.jpg']);
    expect(uniqueAttachmentFilename('photo.jpg', used)).toBe('photo (2).jpg');
    const result = validateAttachmentSelection({
      candidates: [
        candidate({
          attachmentId: 'att_dup_1',
          filename: 'photo.jpg',
          declaredMimeType: 'image/jpeg',
          bytes: jpegBytes(),
        }),
        candidate({
          attachmentId: 'att_dup_2',
          filename: 'photo.jpg',
          declaredMimeType: 'image/jpeg',
          bytes: jpegBytes(),
        }),
      ],
    });
    expect(result.accepted.map((entry) => entry.filename)).toEqual(['photo.jpg', 'photo (2).jpg']);
    expect(result.rejected).toEqual([]);
  });

  it('rejects failed and missing reads and invalid ids', () => {
    const failed = validateAttachmentCandidate(
      candidate({ attachmentId: 'att_failed', bytes: null, readError: 'failed' }),
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe('read-failed');
    const missing = validateAttachmentCandidate(
      candidate({ attachmentId: 'att_missing', bytes: null, readError: 'missing' }),
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe('missing-file');
    const badId = validateAttachmentCandidate(candidate({ attachmentId: '../bad' }));
    expect(badId.ok).toBe(false);
    if (!badId.ok) expect(badId.error.code).toBe('invalid-id');
  });
});

describe('attachment budgets and context validation', () => {
  it('refuses oversized files before hashing and keeps stricter overrides', () => {
    const oversized = new Uint8Array(ATTACHMENT_MAX_FILE_BYTES + 1);
    const result = validateAttachmentSelection({
      candidates: [
        candidate({ attachmentId: 'att_big', bytes: oversized, sizeHint: oversized.length }),
      ],
    });
    expect(result.accepted).toEqual([]);
    expect(result.rejected[0]?.code).toBe('file-too-large');

    const stricter = validateAttachmentSelection({
      maxFileBytes: 100,
      candidates: [candidate({ attachmentId: 'att_small', bytes: pdfBytes('x'.repeat(200)) })],
    });
    expect(stricter.rejected[0]?.code).toBe('file-too-large');
  });

  it('enforces count and aggregate byte budgets while keeping accepted entries intact', () => {
    const six = validateAttachmentSelection({
      candidates: Array.from({ length: 6 }, (_, index) =>
        candidate({ attachmentId: `att_${String(index)}` }),
      ),
    });
    expect(six.accepted).toHaveLength(5);
    expect(six.rejected).toEqual([
      expect.objectContaining({ attachmentId: 'att_5', code: 'too-many-files' }),
    ]);

    const aggregate = validateAttachmentSelection({
      existing: [
        {
          attachmentId: 'att_existing',
          filename: 'existing.pdf',
          format: 'pdf',
          byteLength: ATTACHMENT_MAX_TOTAL_BYTES - 10,
        },
      ],
      candidates: [candidate({ attachmentId: 'att_extra' })],
    });
    expect(aggregate.accepted).toEqual([]);
    expect(aggregate.rejected[0]?.code).toBe('total-too-large');
  });

  it('enforces encoded request, context, model modality and free-space budgets', () => {
    const encoded = validateAttachmentSelection({
      maxEncodedRequestBytes: 100,
      candidates: [candidate({ attachmentId: 'att_encoded' })],
    });
    expect(encoded.rejected[0]?.code).toBe('encoded-request-too-large');
    expect(ATTACHMENT_MAX_ENCODED_REQUEST_BYTES).toBeGreaterThan(25 * 1024 * 1024);

    const context = validateAttachmentSelection({
      contextWindow: 1000,
      maxOutputTokens: 900,
      candidates: [candidate({ attachmentId: 'att_context' })],
    });
    expect(context.rejected[0]?.code).toBe('context-budget-exceeded');

    const modality = validateAttachmentSelection({
      modelInput: ['text', 'image'],
      candidates: [candidate({ attachmentId: 'att_modality' })],
    });
    expect(modality.rejected[0]?.code).toBe('model-unsupported');

    const space = validateAttachmentSelection({
      freeBytes: 10,
      candidates: [candidate({ attachmentId: 'att_space' })],
    });
    expect(space.rejected[0]?.code).toBe('insufficient-space');
    expect(space.spaceVerified).toBe(true);

    const unknownSpace = validateAttachmentSelection({
      freeBytes: null,
      candidates: [candidate({ attachmentId: 'att_unknown_space' })],
    });
    expect(unknownSpace.accepted).toHaveLength(1);
    expect(unknownSpace.spaceVerified).toBe(false);
  });

  it('estimates image and PDF token cost deterministically', () => {
    expect(
      estimateAttachmentTokens({
        format: 'jpeg',
        byteLength: 100,
        dimensions: { width: 750, height: 750 },
      }),
    ).toBe(255);
    expect(estimateAttachmentTokens({ format: 'pdf', byteLength: 2048 })).toBe(258);
  });
});

describe('metadata removal honesty', () => {
  it('never claims removal unless the platform explicitly guarantees it', () => {
    expect(metadataRemovalDisposition({ platform: 'web' })).toEqual({
      optionAvailable: false,
      removed: 'not-removed',
      messageKey: 'attachments.metadataNotRemoved',
    });
    expect(
      metadataRemovalDisposition({ platform: 'native', stripGuaranteed: false, preference: true }),
    ).toEqual({
      optionAvailable: false,
      removed: 'not-removed',
      messageKey: 'attachments.metadataNotRemoved',
    });
    expect(metadataRemovalDisposition({ stripGuaranteed: true, preference: true })).toEqual({
      optionAvailable: true,
      removed: 'removed',
      messageKey: 'attachments.metadataRemoved',
    });
    expect(metadataRemovalDisposition({ stripGuaranteed: true, preference: false })).toEqual({
      optionAvailable: true,
      removed: 'not-removed',
      messageKey: 'attachments.metadataOption',
    });
  });
});

describe('attachment lifecycle', () => {
  it('separates draft and historical states and requires explicit send', () => {
    expect(isDraftAttachmentState('selected')).toBe(true);
    expect(isDraftAttachmentState('ready')).toBe(true);
    expect(isHistoricalAttachmentState('retained')).toBe(true);
    expect(isHistoricalAttachmentState('ready')).toBe(false);
    expect(attachmentStateScope('sent')).toBe('sent');
    expect(attachmentStateScope('retained')).toBe('historical');

    expect(transitionAttachment('selected', 'start-validation')).toBe('validating');
    expect(transitionAttachment('validating', 'validated')).toBe('ready');
    expect(transitionAttachment('validating', 'reject')).toBe('rejected');
    expect(transitionAttachment('ready', 'retain')).toBeNull();
    expect(explicitSendSequence('ready')).toEqual(['sent', 'retained']);
    expect(explicitSendSequence('accepted' as never)).toBeNull();
    expect(canTransitionAttachment('ready', 'sent')).toBe(true);
    expect(canTransitionAttachment('sent', 'retained')).toBe(true);
    expect(canTransitionAttachment('retained', 'sent')).toBe(false);
    expect(canTransitionAttachment('removed', 'ready')).toBe(false);
  });
});

describe('versioned portable manifest and missing-file behavior', () => {
  it('builds and parses a versioned manifest, refusing newer versions and duplicates', () => {
    const meta = attachmentMetadataFromDescriptor({
      descriptor: descriptor('att_manifest_1'),
      state: 'ready',
      createdAt: '2026-12-28T00:00:00.000Z',
      hasThumbnail: false,
    });
    expect(parseAttachmentMetadata(meta).ok).toBe(true);
    const ref = attachmentReferenceFromMetadata('ws_1', 'sess_1', meta);
    const manifest = upsertManifestReference(emptyAttachmentManifest('ws_1', 'sess_1'), ref);
    expect(manifest.version).toBe(ATTACHMENT_MANIFEST_VERSION);
    expect(parseAttachmentManifest(manifest).ok).toBe(true);

    expect(parseAttachmentManifest({ ...manifest, version: 2 })).toEqual({
      ok: false,
      code: 'unsupported-version',
    });
    expect(parseAttachmentManifest({ ...manifest, extra: true }).ok).toBe(false);
    expect(parseAttachmentManifest({ ...manifest, entries: [ref, ref] }).ok).toBe(false);
    expect(
      parseAttachmentManifest({ ...manifest, entries: [{ ...ref, workspaceId: 'ws_2' }] }).ok,
    ).toBe(false);
    expect(parseAttachmentManifest(removeManifestReference(manifest, 'att_manifest_1'))).toEqual({
      ok: true,
      value: expect.objectContaining({ entries: [] }),
    });
  });

  it('reports present, missing and removed attachments without dropping history', () => {
    const meta = attachmentMetadataFromDescriptor({
      descriptor: descriptor('att_manifest_1'),
      state: 'retained',
      createdAt: '2026-12-28T00:00:00.000Z',
      hasThumbnail: true,
    });
    const kept = attachmentReferenceFromMetadata('ws_1', 'sess_1', meta);
    const removed = attachmentReferenceFromMetadata('ws_1', 'sess_1', {
      ...meta,
      attachmentId: 'att_manifest_2',
      state: 'removed',
    });
    const manifest = upsertManifestReference(
      upsertManifestReference(emptyAttachmentManifest('ws_1', 'sess_1'), kept),
      removed,
    );
    expect(resolveAttachmentAvailability(manifest, new Set(['att_manifest_1:original']))).toEqual([
      { attachmentId: 'att_manifest_1', state: 'retained', availability: 'present' },
      { attachmentId: 'att_manifest_2', state: 'removed', availability: 'removed' },
    ]);
    expect(resolveAttachmentAvailability(manifest, new Set())).toEqual([
      { attachmentId: 'att_manifest_1', state: 'retained', availability: 'missing' },
      { attachmentId: 'att_manifest_2', state: 'removed', availability: 'removed' },
    ]);
  });
});

describe('attachment tray reducer', () => {
  const descriptorA = descriptor('att_tray_1', { filename: 'a.pdf' });
  const descriptorB = descriptor('att_tray_2', {
    filename: 'b.jpg',
    format: 'jpeg',
    mimeType: 'image/jpeg',
    extension: '.jpg',
    byteLength: jpegBytes().length,
    sha256: sha256Hex(jpegBytes()),
    dimensions: { width: 200, height: 100 },
  });

  function reduce(
    state: ReturnType<typeof createAttachmentTrayState>,
    actions: readonly AttachmentTrayAction[],
  ): ReturnType<typeof createAttachmentTrayState> {
    return actions.reduce(attachmentTrayReducer, state);
  }

  it('runs selected -> validating -> ready -> sent -> retained with stale epochs ignored', () => {
    let state = createAttachmentTrayState({
      destination: 'https://api.example.com',
      incognito: false,
    });
    state = reduce(state, [
      {
        type: 'select',
        items: [
          {
            attachmentId: 'att_tray_1',
            filename: 'a.pdf',
            declaredMimeType: 'application/pdf',
            sizeHint: 10,
          },
        ],
      },
    ]);
    const epoch = state.epoch;
    state = attachmentTrayReducer(state, {
      type: 'mark-validating',
      attachmentIds: ['att_tray_1'],
    });
    expect(state.entries[0]?.state).toBe('validating');
    state = attachmentTrayReducer(state, {
      type: 'validation-result',
      epoch: epoch + 99,
      accepted: [descriptorA],
      rejected: [],
    });
    expect(state.entries[0]?.state).toBe('validating');
    state = attachmentTrayReducer(state, {
      type: 'validation-result',
      epoch,
      accepted: [descriptorA],
      rejected: [],
    });
    expect(state.entries[0]).toEqual(
      expect.objectContaining({
        state: 'ready',
        scope: 'draft',
        included: true,
        previewKind: 'file',
      }),
    );
    expect(trayIncludedAttachments(state)).toHaveLength(1);
    expect(trayIncludedBytes(state)).toBe(descriptorA.byteLength);
    state = attachmentTrayReducer(state, { type: 'mark-sent', attachmentIds: ['att_tray_1'] });
    expect(state.entries[0]?.state).toBe('sent');
    state = attachmentTrayReducer(state, { type: 'retain', attachmentIds: ['att_tray_1'] });
    expect(state.entries[0]).toEqual(
      expect.objectContaining({ state: 'retained', scope: 'historical' }),
    );
    expect(trayIncludedAttachments(state)).toHaveLength(0);
  });

  it('tracks rejected entries, inclusion and removal without touching sent history', () => {
    let state = createAttachmentTrayState();
    state = attachmentTrayReducer(state, {
      type: 'select',
      items: [
        { attachmentId: 'att_tray_1', filename: 'a.pdf', declaredMimeType: 'application/pdf' },
        { attachmentId: 'att_tray_2', filename: 'b.jpg', declaredMimeType: 'image/jpeg' },
      ],
    });
    const epoch = state.epoch;
    state = attachmentTrayReducer(state, {
      type: 'validation-result',
      epoch,
      accepted: [descriptorA, descriptorB],
      rejected: [],
    });
    state = attachmentTrayReducer(state, {
      type: 'set-included',
      attachmentId: 'att_tray_1',
      included: false,
    });
    expect(trayIncludedAttachments(state).map((entry) => entry.attachmentId)).toEqual([
      'att_tray_2',
    ]);
    state = attachmentTrayReducer(state, { type: 'remove', attachmentId: 'att_tray_1' });
    expect(state.entries.map((entry) => entry.attachmentId)).toEqual(['att_tray_2']);
    state = attachmentTrayReducer(state, { type: 'mark-sent', attachmentIds: ['att_tray_2'] });
    state = attachmentTrayReducer(state, { type: 'retain', attachmentIds: ['att_tray_2'] });
    state = attachmentTrayReducer(state, { type: 'clear-draft' });
    expect(state.entries.map((entry) => entry.attachmentId)).toEqual(['att_tray_2']);
    state = attachmentTrayReducer(state, { type: 'discard' });
    expect(state.entries).toEqual([]);
  });

  it('records rejection reasons and refuses illegal transitions', () => {
    let state = createAttachmentTrayState();
    state = attachmentTrayReducer(state, {
      type: 'select',
      items: [
        { attachmentId: 'att_tray_1', filename: 'a.pdf', declaredMimeType: 'application/pdf' },
      ],
    });
    const epoch = state.epoch;
    state = attachmentTrayReducer(state, {
      type: 'validation-result',
      epoch,
      accepted: [],
      rejected: [{ attachmentId: 'att_tray_1', filename: 'a.pdf', code: 'signature-mismatch' }],
    });
    expect(state.entries[0]).toEqual(
      expect.objectContaining({
        state: 'rejected',
        included: false,
        rejectionCode: 'signature-mismatch',
      }),
    );
    expect(attachmentTrayReducer(state, { type: 'mark-sent', attachmentIds: ['att_tray_1'] })).toBe(
      state,
    );
  });
});

describe('picker orchestration', () => {
  function port(
    sources: Parameters<AttachmentPickerPort['pick']>[0] extends never
      ? never
      : Array<{
          filename: string;
          declaredMimeType: string;
          sizeHint?: number;
          missing?: boolean;
          read: () => Promise<Uint8Array>;
        }>,
    canceled = false,
  ): AttachmentPickerPort {
    return {
      async pick() {
        return {
          canceled,
          aborted: false,
          sources: sources.map((source) => ({
            filename: source.filename,
            declaredMimeType: source.declaredMimeType,
            ...(source.sizeHint === undefined ? {} : { sizeHint: source.sizeHint }),
            ...(source.missing === undefined ? {} : { missing: source.missing }),
            readBytes: source.read,
          })),
        };
      },
    };
  }

  it('reads, rejects failed/oversized/missing candidates and returns descriptors', async () => {
    let readCalls = 0;
    const outcome = await pickAndValidateAttachments({
      port: port([
        {
          filename: 'report.pdf',
          declaredMimeType: 'application/pdf',
          read: async () => {
            readCalls += 1;
            return pdfBytes();
          },
        },
        {
          filename: 'broken.jpg',
          declaredMimeType: 'image/jpeg',
          read: async () => {
            throw new Error('stale permission');
          },
        },
        {
          filename: 'missing.pdf',
          declaredMimeType: 'application/pdf',
          missing: true,
          read: async () => pdfBytes(),
        },
        {
          filename: 'huge.pdf',
          declaredMimeType: 'application/pdf',
          sizeHint: ATTACHMENT_MAX_FILE_BYTES + 1,
          read: async () => {
            readCalls += 1;
            return pdfBytes();
          },
        },
      ]),
      createAttachmentId: (() => {
        let counter = 0;
        return () => `att_pick_${String((counter += 1))}`;
      })(),
    });
    expect(outcome.accepted).toHaveLength(1);
    expect(outcome.accepted[0]?.filename).toBe('report.pdf');
    expect(outcome.rejected.map((entry) => entry.code)).toEqual([
      'read-failed',
      'missing-file',
      'file-too-large',
    ]);
    expect(readCalls).toBe(1);
  });

  it('covers the native document-picker flow through injected assets with honest metadata labels', async () => {
    let readCount = 0;
    const outcome = await pickAndValidateAttachments({
      platform: 'native',
      modelInput: ['text', 'image', 'file'],
      contextWindow: 8192,
      maxOutputTokens: 1024,
      port: port([
        {
          filename: 'report.pdf',
          declaredMimeType: 'application/pdf',
          read: async () => {
            readCount += 1;
            return pdfBytes();
          },
        },
        {
          filename: 'photo.jpg',
          declaredMimeType: 'image/jpeg',
          read: async () => jpegBytes(),
        },
        {
          filename: 'stale-permission.jpg',
          declaredMimeType: 'image/jpeg',
          read: async () => {
            throw new Error('permission expired');
          },
        },
      ]),
      createAttachmentId: (() => {
        let counter = 0;
        return () => `att_native_${String((counter += 1))}`;
      })(),
    });
    expect(readCount).toBe(1);
    expect(outcome.accepted.map((entry) => entry.filename)).toEqual(['report.pdf', 'photo.jpg']);
    expect(outcome.accepted.every((entry) => entry.metadataRemoval === 'not-removed')).toBe(true);
    expect(outcome.rejected).toEqual([
      expect.objectContaining({ attachmentId: 'att_native_3', code: 'read-failed' }),
    ]);
  });

  it('cleans up native copied artifacts on success, pre-read rejection, read failure, abort, cancel and picker throw', async () => {
    const makeCleanup = (
      copies: Map<string, Uint8Array>,
    ): { readonly cleanup: () => void; readonly calls: () => number } => {
      let cleaned = false;
      let count = 0;
      return {
        cleanup: () => {
          if (cleaned) {
            return;
          }
          cleaned = true;
          count += 1;
          copies.clear();
        },
        calls: () => count,
      };
    };
    let counter = 0;
    const nextId = (): string => `att_cleanup_${String((counter += 1))}`;

    // Success: result cleanup and port cleanup are the same idempotent hook.
    {
      const copies = new Map([['cache://picked-1', pdfBytes()]]);
      const cleanup = makeCleanup(copies);
      let sourceCleanupCalls = 0;
      const port: AttachmentPickerPort = {
        cleanup: cleanup.cleanup,
        async pick() {
          return {
            canceled: false,
            aborted: false,
            cleanup: cleanup.cleanup,
            sources: [
              {
                filename: 'report.pdf',
                declaredMimeType: 'application/pdf',
                cleanup: () => {
                  sourceCleanupCalls += 1;
                },
                readBytes: async () => copies.get('cache://picked-1')!,
              },
            ],
          };
        },
      };
      const outcome = await pickAndValidateAttachments({ port, createAttachmentId: nextId });
      expect(outcome.accepted).toHaveLength(1);
      expect(cleanup.calls()).toBe(1);
      expect(sourceCleanupCalls).toBe(1);
      expect(copies.size).toBe(0);
    }

    // Pre-read rejection (oversized): no read, cleanup still runs.
    {
      const copies = new Map([['cache://picked-2', pdfBytes()]]);
      const cleanup = makeCleanup(copies);
      let readCalls = 0;
      const port: AttachmentPickerPort = {
        cleanup: cleanup.cleanup,
        async pick() {
          return {
            canceled: false,
            aborted: false,
            cleanup: cleanup.cleanup,
            sources: [
              {
                filename: 'huge.pdf',
                declaredMimeType: 'application/pdf',
                sizeHint: ATTACHMENT_MAX_FILE_BYTES + 1,
                readBytes: async () => {
                  readCalls += 1;
                  return copies.get('cache://picked-2')!;
                },
              },
            ],
          };
        },
      };
      const outcome = await pickAndValidateAttachments({ port, createAttachmentId: nextId });
      expect(outcome.rejected[0]?.code).toBe('file-too-large');
      expect(readCalls).toBe(0);
      expect(cleanup.calls()).toBe(1);
      expect(copies.size).toBe(0);
    }

    // Read failure / stale permission.
    {
      const copies = new Map([['cache://picked-3', pdfBytes()]]);
      const cleanup = makeCleanup(copies);
      const port: AttachmentPickerPort = {
        cleanup: cleanup.cleanup,
        async pick() {
          return {
            canceled: false,
            aborted: false,
            cleanup: cleanup.cleanup,
            sources: [
              {
                filename: 'report.pdf',
                declaredMimeType: 'application/pdf',
                readBytes: async () => {
                  throw new Error('stale permission');
                },
              },
            ],
          };
        },
      };
      const outcome = await pickAndValidateAttachments({ port, createAttachmentId: nextId });
      expect(outcome.rejected[0]?.code).toBe('read-failed');
      expect(cleanup.calls()).toBe(1);
      expect(copies.size).toBe(0);
    }

    // Abort after the picker returned copies.
    {
      const copies = new Map([['cache://picked-4', pdfBytes()]]);
      const cleanup = makeCleanup(copies);
      const signal = { aborted: false };
      const port: AttachmentPickerPort = {
        cleanup: cleanup.cleanup,
        async pick() {
          signal.aborted = true;
          return {
            canceled: false,
            aborted: false,
            cleanup: cleanup.cleanup,
            sources: [
              {
                filename: 'report.pdf',
                declaredMimeType: 'application/pdf',
                readBytes: async () => copies.get('cache://picked-4')!,
              },
            ],
          };
        },
      };
      const outcome = await pickAndValidateAttachments({
        port,
        signal,
        createAttachmentId: nextId,
      });
      expect(outcome.canceled).toBe(true);
      expect(outcome.accepted).toEqual([]);
      expect(cleanup.calls()).toBe(1);
      expect(copies.size).toBe(0);
    }

    // Picker cancel can still carry a cleanup hook for any created copies.
    {
      const copies = new Map([['cache://picked-5', pdfBytes()]]);
      const cleanup = makeCleanup(copies);
      const port: AttachmentPickerPort = {
        cleanup: cleanup.cleanup,
        async pick() {
          return {
            canceled: true,
            aborted: false,
            cleanup: cleanup.cleanup,
            sources: [],
          };
        },
      };
      const outcome = await pickAndValidateAttachments({ port, createAttachmentId: nextId });
      expect(outcome.canceled).toBe(true);
      expect(cleanup.calls()).toBe(1);
      expect(copies.size).toBe(0);
    }

    // A thrown picker error still runs the port cleanup fallback.
    {
      const copies = new Map([['cache://picked-6', pdfBytes()]]);
      const cleanup = makeCleanup(copies);
      const port: AttachmentPickerPort = {
        cleanup: cleanup.cleanup,
        async pick() {
          throw new Error('picker failed');
        },
      };
      const outcome = await pickAndValidateAttachments({ port, createAttachmentId: nextId });
      expect(outcome.canceled).toBe(false);
      expect(outcome.accepted).toEqual([]);
      expect(outcome.rejected).toEqual([]);
      expect(cleanup.calls()).toBe(1);
      expect(copies.size).toBe(0);
    }
  });

  it('returns no accepted entries when canceled or aborted', async () => {
    const canceled = await pickAndValidateAttachments({
      port: port([], true),
      createAttachmentId: () => 'att_cancel_1',
    });
    expect(canceled.canceled).toBe(true);
    expect(canceled.accepted).toEqual([]);

    const signal = { aborted: false };
    const aborted = await pickAndValidateAttachments({
      port: {
        async pick() {
          signal.aborted = true;
          return {
            canceled: false,
            aborted: false,
            sources: [
              {
                filename: 'report.pdf',
                declaredMimeType: 'application/pdf',
                readBytes: async () => pdfBytes(),
              },
            ],
          };
        },
      },
      signal,
      createAttachmentId: () => 'att_abort_1',
    });
    expect(aborted.canceled).toBe(true);
    expect(aborted.accepted).toEqual([]);
  });
});
