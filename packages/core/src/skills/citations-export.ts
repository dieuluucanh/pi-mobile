/**
 * Deterministic `citations.md` export from persisted Pi session results
 * (ADR 0010 Decision 6, plan step 24).
 *
 * Pure and clock-free: it reads only validated persisted citations carried by
 * assistant transcript messages, numbers them in transcript order exactly like
 * the rendered source lists, escapes Markdown/HTML/control text and never
 * includes provider ids, wire data, continuation ids, raw queries, keys or
 * page content. A session with no citations still yields deterministic,
 * honest Markdown, while shells offer the export only when citations exist.
 */

import { numberedCitationViews } from './citations.js';
import { transcriptMessages } from '../chat/transcript.js';
import type { SessionPayload } from '../session/payload.js';

export const CITATIONS_EXPORT_FILENAME = 'citations.md' as const;
export const CITATIONS_EXPORT_MAX_ANSWERS = 100 as const;
export const CITATIONS_EXPORT_MAX_CITATIONS = 256 as const;
export const CITATIONS_EXPORT_MAX_CHARS = 200_000 as const;

export interface CitationsMarkdownExport {
  readonly filename: typeof CITATIONS_EXPORT_FILENAME;
  readonly text: string;
}

const ESCAPE_PATTERN = /[\\`*_{}[\]()#+\-.!|<>]/g;
const ESCAPE_MAP: Readonly<Record<string, string>> = {
  '\\': '\\\\',
  '`': '\\`',
  '*': '\\*',
  _: '\\_',
  '{': '\\{',
  '}': '\\}',
  '[': '\\[',
  ']': '\\]',
  '(': '\\(',
  ')': '\\)',
  '#': '\\#',
  '+': '\\+',
  '-': '\\-',
  '.': '\\.',
  '!': '\\!',
  '|': '\\|',
  '<': '&lt;',
  '>': '&gt;',
  '&': '&amp;',
};

function escapeMarkdown(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(ESCAPE_PATTERN, (character) => ESCAPE_MAP[character] ?? character);
}

/** Escape one line while keeping exact text characters visible. */
function escapeBlock(value: string): string {
  return value
    .split(/\r\n|\r|\n/u)
    .map((line) => escapeMarkdown(line))
    .join('\n');
}

function present(value: string | undefined): string {
  return value === undefined ? 'Not provided' : escapeMarkdown(value);
}

/** True when the payload contains at least one validated persisted citation. */
export function sessionHasCitations(payload: SessionPayload): boolean {
  return transcriptMessages(payload).some(
    (message) => message.role === 'assistant' && message.citations.length > 0,
  );
}

/** Export deterministic `citations.md` matching the rendered transcript. */
export function exportCitationsMarkdown(payload: SessionPayload): CitationsMarkdownExport {
  const messages = transcriptMessages(payload);
  const numbered = numberedCitationViews(messages);
  const sections: string[] = [];
  let citationCount = 0;
  let answerIndex = 0;
  let truncated = false;

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    const views = numbered[index] ?? [];
    if (message.role !== 'assistant' || views.length === 0) {
      continue;
    }
    if (answerIndex >= CITATIONS_EXPORT_MAX_ANSWERS) {
      truncated = true;
      break;
    }
    const lines: string[] = [];
    answerIndex += 1;
    lines.push(
      `## Answer ${String(answerIndex)}`,
      '',
      escapeBlock(message.text),
      '',
      '### Sources',
      '',
    );
    for (const view of views) {
      if (citationCount >= CITATIONS_EXPORT_MAX_CITATIONS) {
        truncated = true;
        break;
      }
      citationCount += 1;
      const { citation } = view;
      lines.push(
        `${String(view.number)}. **${escapeMarkdown(citation.title)}** — <${citation.url}>`,
        `   - Cited text: "${escapeMarkdown(view.spanText)}"`,
        `   - Retrieved: ${present(citation.retrievedAt)}`,
        `   - Attribution: ${present(citation.attribution)}`,
        '',
      );
    }
    sections.push(lines.join('\n').trimEnd());
    if (truncated) {
      break;
    }
  }

  if (sections.length === 0) {
    return Object.freeze({
      filename: CITATIONS_EXPORT_FILENAME,
      text: '# Citations\n\nNo cited sources in this session.\n',
    });
  }

  let text = `# Citations\n\n${sections.join('\n\n')}\n`;
  if (truncated) {
    text += `\n_Export truncated at ${String(CITATIONS_EXPORT_MAX_CITATIONS)} citations._\n`;
  }
  if (text.length > CITATIONS_EXPORT_MAX_CHARS) {
    const notice = '\n_Export truncated at the size bound._\n';
    let end = CITATIONS_EXPORT_MAX_CHARS - notice.length;
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      end -= 1;
    }
    text = `${text.slice(0, end)}${notice}`;
  }
  return Object.freeze({ filename: CITATIONS_EXPORT_FILENAME, text });
}
