/**
 * Portable, explicit Markdown export for one inspected memory record.
 *
 * The stored representation is already the portable Pi memory document. This
 * module only validates the in-memory document and exposes its safe logical
 * filename; it never reads or writes storage and never includes chat snapshots.
 */
import type { MemoryRecordDocument } from '../contracts/index.js';
import { encodeMemoryDocument, memoryLogicalPath } from './codec.js';

export interface MemoryMarkdownExport {
  readonly filename: string;
  readonly text: string;
}

/** Export exactly one memory record as portable Markdown. */
export function exportMemoryMarkdown(document: MemoryRecordDocument): MemoryMarkdownExport {
  return {
    filename: memoryLogicalPath(document.id),
    text: encodeMemoryDocument(document),
  };
}
