/**
 * Versioned persisted assistant-citation metadata (ADR 0010 Decision 6, plan
 * step 24).
 *
 * Citations are stored only as metadata on the assistant Pi message under the
 * reserved product key. Validation is strict at both write and read: an
 * unknown schema version, unknown field, unsafe URL, invalid span, injected
 * control content or duplicate entry is omitted closed. Text-only and uncited
 * messages carry no metadata key at all, so existing Pi fixtures stay
 * byte-identical. No provider id, wire shape, raw query, page content or
 * continuation value has a field here.
 */

import { WEB_SEARCH_LIMITS } from '../skills/registry.js';
import {
  WEB_SEARCH_SOURCE_ANNOTATION_VERSION,
  type WebSearchSourceAnnotation,
} from '../skills/types.js';
import {
  sanitizeWebSearchSourceUrl,
  validateWebSearchSourceAnnotation,
} from '../skills/web-search.js';

/** Reserved Pi message product-extension key carrying persisted citations. */
export const PI_ASSISTANT_CITATIONS_KEY = 'piMobileCitations' as const;

/** Strict schema version for persisted assistant citation metadata. */
export const ASSISTANT_CITATIONS_SCHEMA_VERSION = 1 as const;

export interface AssistantCitationsMetadata {
  readonly schemaVersion: typeof ASSISTANT_CITATIONS_SCHEMA_VERSION;
  readonly citations: readonly WebSearchSourceAnnotation[];
}

export interface CitationView {
  readonly number: number;
  readonly citation: WebSearchSourceAnnotation;
  readonly spanText: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && expected.every((key, index) => actual[index] === key);
}

/** Stable identity for deduping exact citation duplicates. */
export function citationDedupeKey(citation: WebSearchSourceAnnotation): string {
  return [
    citation.version,
    citation.title,
    citation.url,
    String(citation.startIndex),
    String(citation.endIndex),
    citation.retrievedAt ?? '',
    citation.attribution ?? '',
  ].join('\u0000');
}

/** Exact cited assistant-text span in UTF-16 code units. */
export function citationSpanText(text: string, citation: WebSearchSourceAnnotation): string {
  return text.slice(citation.startIndex, citation.endIndex);
}

/** Safe http/https check for a citation URL (for explicit user opens only). */
export function isSafeCitationUrl(url: unknown): url is string {
  return sanitizeWebSearchSourceUrl(url).ok;
}

/** Validate a persisted metadata value against the assistant text length. */
export function parseAssistantCitationsMetadata(
  value: unknown,
  assistantTextLength: number,
): readonly WebSearchSourceAnnotation[] {
  if (!isRecord(value) || !exactKeys(value, ['schemaVersion', 'citations'])) {
    return Object.freeze([]);
  }
  if (value['schemaVersion'] !== ASSISTANT_CITATIONS_SCHEMA_VERSION) {
    return Object.freeze([]);
  }
  const raw = value['citations'];
  if (!Array.isArray(raw)) {
    return Object.freeze([]);
  }
  const seen = new Set<string>();
  const accepted: WebSearchSourceAnnotation[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      continue;
    }
    const parsed = validateWebSearchSourceAnnotation(entry, assistantTextLength);
    if (!parsed.ok) {
      continue;
    }
    const key = citationDedupeKey(parsed.value);
    if (seen.has(key)) {
      continue;
    }
    if (accepted.length >= WEB_SEARCH_LIMITS.maxSources) {
      break;
    }
    seen.add(key);
    accepted.push(parsed.value);
  }
  return Object.freeze(accepted);
}

/** Build strict persisted metadata; invalid citations are omitted at write. */
export function encodeAssistantCitationsMetadata(
  citations: readonly WebSearchSourceAnnotation[],
  assistantTextLength: number,
): AssistantCitationsMetadata | null {
  if (!Number.isSafeInteger(assistantTextLength) || assistantTextLength < 0) {
    return null;
  }
  const seen = new Set<string>();
  const accepted: WebSearchSourceAnnotation[] = [];
  for (const candidate of citations) {
    const parsed = validateWebSearchSourceAnnotation(candidate, assistantTextLength);
    if (!parsed.ok) {
      continue;
    }
    const key = citationDedupeKey(parsed.value);
    if (seen.has(key)) {
      continue;
    }
    if (accepted.length >= WEB_SEARCH_LIMITS.maxSources) {
      break;
    }
    seen.add(key);
    accepted.push(parsed.value);
  }
  if (accepted.length === 0) {
    return null;
  }
  return Object.freeze({
    schemaVersion: ASSISTANT_CITATIONS_SCHEMA_VERSION,
    citations: Object.freeze(accepted),
  });
}

/** Read citations from one assistant Pi message metadata key, fail-closed. */
export function readAssistantCitations(
  message: Record<string, unknown>,
  assistantTextLength: number,
): readonly WebSearchSourceAnnotation[] {
  if (!Object.prototype.hasOwnProperty.call(message, PI_ASSISTANT_CITATIONS_KEY)) {
    return Object.freeze([]);
  }
  return parseAssistantCitationsMetadata(message[PI_ASSISTANT_CITATIONS_KEY], assistantTextLength);
}

/** Deterministic global numbering views across ordered transcripts. */
export function numberedCitationViews(
  messages: readonly {
    readonly role: string;
    readonly text: string;
    readonly citations: readonly WebSearchSourceAnnotation[];
  }[],
): readonly (readonly CitationView[])[] {
  let number = 0;
  return Object.freeze(
    messages.map((message) => {
      if (message.role !== 'assistant') {
        return Object.freeze([]);
      }
      const views = message.citations.map((citation) => {
        number += 1;
        return Object.freeze({
          number,
          citation,
          spanText: citationSpanText(message.text, citation),
        });
      });
      return Object.freeze(views);
    }),
  );
}

export { WEB_SEARCH_SOURCE_ANNOTATION_VERSION };
export type { WebSearchSourceAnnotation } from '../skills/types.js';
