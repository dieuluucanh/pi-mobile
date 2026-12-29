/**
 * Validation and normalization for typed transport content parts (plan step
 * 20). Encoders and request preparation call these helpers so a malformed,
 * mismatched, unsupported or non-user attachment part is refused before any
 * network I/O, and text-only content keeps its exact string shape.
 */
import { parsePortableAttachmentReference } from '../attachments/manifest.js';
import { attachmentKindForFormat, verifyAttachmentBytes } from '../attachments/parts.js';
import type { AttachmentRejectionCode } from '../attachments/types.js';
import type { TransportContentPart, TransportMessage, TransportMessageContent } from './port.js';

export type TransportPartValidation =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: 'invalid-request' | AttachmentRejectionCode;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const names = Object.keys(value);
  return (
    names.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

/** Convert a string or typed array into the normalized ordered part list. */
export function normalizeTransportContent(
  content: TransportMessageContent,
): readonly TransportContentPart[] {
  if (typeof content === 'string') {
    return content.length === 0 ? [] : [{ type: 'text', text: content }];
  }
  return content;
}

/** True when a message carries any attachment part. */
export function messageHasAttachmentParts(message: TransportMessage): boolean {
  if (typeof message.content === 'string') {
    return false;
  }
  return message.content.some((part) => part.type === 'image' || part.type === 'file');
}

/** True when any message in the request carries an attachment part. */
export function requestHasAttachmentParts(messages: readonly TransportMessage[]): boolean {
  return messages.some(messageHasAttachmentParts);
}

/**
 * Validate one transport message's typed parts.
 *
 * Text-only strings and text parts pass. An attachment part must be on a user
 * message, carry a closed valid portable reference, matching kind, and bytes
 * whose length/signature/MIME/hash equal the reference. Duplicate attachment
 * ids inside one message are refused.
 */
export function validateTransportMessageParts(message: TransportMessage): TransportPartValidation {
  if (typeof message.content === 'string') {
    return { ok: true };
  }
  if (!Array.isArray(message.content) || message.content.length === 0) {
    return { ok: false, code: 'invalid-request' };
  }
  const seen = new Set<string>();
  for (const rawPart of message.content as readonly unknown[]) {
    if (!isRecord(rawPart)) {
      return { ok: false, code: 'invalid-request' };
    }
    const type = rawPart['type'];
    if (type === 'text') {
      if (!hasOnlyKeys(rawPart, ['type', 'text']) || typeof rawPart['text'] !== 'string') {
        return { ok: false, code: 'invalid-request' };
      }
      continue;
    }
    if (type !== 'image' && type !== 'file') {
      return { ok: false, code: 'invalid-request' };
    }
    if (message.role !== 'user') {
      return { ok: false, code: 'invalid-request' };
    }
    if (!hasOnlyKeys(rawPart, ['type', 'attachment'])) {
      return { ok: false, code: 'invalid-request' };
    }
    const attachment = rawPart['attachment'];
    if (!isRecord(attachment) || !hasOnlyKeys(attachment, ['reference', 'bytes'])) {
      return { ok: false, code: 'invalid-request' };
    }
    const parsed = parsePortableAttachmentReference(attachment['reference']);
    if (!parsed.ok) {
      return {
        ok: false,
        code: parsed.code === 'unsupported-version' ? 'invalid-reference' : 'invalid-reference',
      };
    }
    const reference = parsed.value;
    if (attachmentKindForFormat(reference.format) !== type) {
      return { ok: false, code: 'invalid-reference' };
    }
    if (seen.has(reference.attachmentId)) {
      return { ok: false, code: 'invalid-reference' };
    }
    seen.add(reference.attachmentId);
    const bytes = attachment['bytes'];
    if (!(bytes instanceof Uint8Array)) {
      return { ok: false, code: 'missing-file' };
    }
    const failure = verifyAttachmentBytes(reference, bytes);
    if (failure !== null) {
      return { ok: false, code: failure };
    }
  }
  return { ok: true };
}

/** Validate every message in order. */
export function validateTransportMessages(
  messages: readonly TransportMessage[],
): TransportPartValidation {
  for (const message of messages) {
    const result = validateTransportMessageParts(message);
    if (!result.ok) {
      return result;
    }
  }
  return { ok: true };
}
