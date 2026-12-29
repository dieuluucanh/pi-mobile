/**
 * Pi message content encoding/parsing for versioned attachment references.
 *
 * Kept inside the portable Pi module so the session payload wrapper only
 * depends on the Pi codec and contracts. The content carries metadata-only
 * references; blob bytes never enter JSONL.
 */
import {
  parsePortableAttachmentReference,
  portableAttachmentReferenceFromDescriptor,
} from '../attachments/manifest.js';
import type {
  AttachmentFormat,
  AttachmentRejectionCode,
  PortableAttachmentReference,
} from '../attachments/types.js';
import type { PiMessage } from './shapes.js';

/** Content-block type used inside a Pi user message for one attachment reference. */
export const PI_ATTACHMENT_BLOCK_TYPE = 'attachment' as const;

export interface PiAttachmentContentBlock {
  readonly type: typeof PI_ATTACHMENT_BLOCK_TYPE;
  readonly reference: PortableAttachmentReference;
}

export interface PiTextContentBlock {
  readonly type: 'text';
  readonly text: string;
}

export type PiEncodedContentBlock = PiTextContentBlock | PiAttachmentContentBlock;

export type TypedAttachmentKind = 'image' | 'file';

export type TypedMessagePart =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: TypedAttachmentKind;
      readonly reference: PortableAttachmentReference;
    };

export interface ParsedAttachmentIssue {
  readonly code: 'invalid-reference' | 'unsupported-version';
  readonly index: number;
}

export interface ParsedMessageContent {
  /** Text-only projection used by titles/previews/search. */
  readonly text: string;
  /** Ordered text and validated attachment parts (unknown blocks omitted). */
  readonly parts: readonly TypedMessagePart[];
  readonly references: readonly PortableAttachmentReference[];
  readonly issues: readonly ParsedAttachmentIssue[];
}

/** The provider-side modality slot one attachment format consumes. */
export function attachmentKindForFormat(format: AttachmentFormat): TypedAttachmentKind {
  return format === 'jpeg' ? 'image' : 'file';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse one Pi message content value into ordered typed parts. */
export function parsePiMessageContent(content: PiMessage['content']): ParsedMessageContent {
  if (typeof content === 'string') {
    return {
      text: content,
      parts: content.length === 0 ? [] : [{ type: 'text', text: content }],
      references: [],
      issues: [],
    };
  }
  const parts: TypedMessagePart[] = [];
  const references: PortableAttachmentReference[] = [];
  const textParts: string[] = [];
  const issues: ParsedAttachmentIssue[] = [];
  for (let index = 0; index < content.length; index += 1) {
    const block: unknown = content[index];
    if (!isRecord(block)) {
      continue;
    }
    const type = block['type'];
    if (type === 'text') {
      const text = block['text'];
      if (typeof text === 'string') {
        parts.push({ type: 'text', text });
        textParts.push(text);
      }
      continue;
    }
    if (type !== PI_ATTACHMENT_BLOCK_TYPE) {
      // Thinking, toolCall and unknown Pi blocks stay inert for transport.
      continue;
    }
    const keys = Object.keys(block);
    if (keys.some((key) => key !== 'type' && key !== 'reference')) {
      issues.push({ code: 'invalid-reference', index });
      continue;
    }
    const parsed = parsePortableAttachmentReference(block['reference']);
    if (!parsed.ok) {
      issues.push({
        code: parsed.code === 'unsupported-version' ? 'unsupported-version' : 'invalid-reference',
        index,
      });
      continue;
    }
    const reference = parsed.value;
    references.push(reference);
    parts.push({ type: attachmentKindForFormat(reference.format), reference });
  }
  return {
    text: textParts.join('\n'),
    parts,
    references,
    issues,
  };
}

/**
 * Encode Pi message content for one message.
 *
 * Text-only messages stay the exact string form for byte-compatible JSONL
 * round trips. A message with attachments becomes an ordered block array:
 * optional text block first, then one versioned attachment reference block per
 * attachment (metadata only).
 */
export function encodePiMessageContent(
  text: string,
  references: readonly PortableAttachmentReference[],
): string | PiEncodedContentBlock[] {
  if (references.length === 0) {
    return text;
  }
  const seen = new Set<string>();
  const blocks: PiEncodedContentBlock[] = [];
  if (text.length > 0) {
    blocks.push({ type: 'text', text });
  }
  for (const reference of references) {
    const parsed = parsePortableAttachmentReference(reference);
    if (!parsed.ok) {
      throw new RangeError('Attachment reference is not valid.');
    }
    if (seen.has(parsed.value.attachmentId)) {
      throw new RangeError('Duplicate attachment reference.');
    }
    seen.add(parsed.value.attachmentId);
    blocks.push({ type: PI_ATTACHMENT_BLOCK_TYPE, reference: parsed.value });
  }
  return blocks;
}

/** Validate a serialized reference and return it as an immutable value. */
export function validatedPortableReference(
  reference: PortableAttachmentReference,
): PortableAttachmentReference | null {
  const parsed = parsePortableAttachmentReference(reference);
  return parsed.ok ? parsed.value : null;
}

export { portableAttachmentReferenceFromDescriptor };
export type { AttachmentRejectionCode, PortableAttachmentReference };
