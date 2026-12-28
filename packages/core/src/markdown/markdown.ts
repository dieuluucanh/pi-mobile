/**
 * Safe Markdown subset — a pure, closed parser producing a typed AST.
 *
 * This is the reviewed rendering disposition from the dependency review: no
 * Markdown library is installed; the shells render THIS AST with framework
 * elements only. Nothing here (or anywhere in core) may emit HTML: the parser
 * has no node kind that represents markup, so raw HTML, scripts, images,
 * iframes and active content cannot enter the tree — a person typing HTML
 * sees its literal characters.
 *
 * The closed subset is exactly:
 *
 * - ATX headings (`#` … `######`);
 * - strong (`**…**`, `__…__`) and emphasis (`*…*`, `_…_`);
 * - flat lists (`-`, `*`, `+`, `1.`), one item per line, no nesting;
 * - fenced code blocks (``` fences, optional single-word language) and inline
 *   code spans (single-backtick pairs);
 * - links `[text](href)` whose scheme passes `isSafeMarkdownHref`.
 *
 * Everything outside the subset degrades to literal text on purpose:
 * unclosed fences and fence bodies without a closing fence, block quotes,
 * tables, autolinks, HTML tags, images (`![…]` renders the `!` plus a link
 * decision), setext headings, backslash escapes and nested lists are all
 * ordinary text. There are no automatic URL fetches, embeds, previews or
 * remote images anywhere in this module: it only transforms a bounded string.
 *
 * No clock, no I/O and no host global is read. The input is bounded by
 * `MARKDOWN_SOURCE_LIMIT`; beyond it the parser refuses with `RangeError`
 * instead of working without a bound.
 */

/** The one refusal for an over-long source; never a silent truncation. */
export const MARKDOWN_SOURCE_LIMIT = 200_000;

/** Inline nodes. There is no HTML, image, embed or raw-markup node kind. */
export type MarkdownInline =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'strong'; readonly children: readonly MarkdownInline[] }
  | { readonly kind: 'em'; readonly children: readonly MarkdownInline[] }
  | { readonly kind: 'code'; readonly text: string }
  | {
      readonly kind: 'link';
      /** Already validated by `isSafeMarkdownHref`; nothing else becomes a link. */
      readonly href: string;
      readonly children: readonly MarkdownInline[];
    };

/** Block nodes. Anything the subset does not know stays a paragraph of text. */
export type MarkdownBlock =
  | {
      readonly kind: 'heading';
      readonly level: 1 | 2 | 3 | 4 | 5 | 6;
      readonly children: readonly MarkdownInline[];
    }
  | { readonly kind: 'paragraph'; readonly children: readonly MarkdownInline[] }
  | {
      readonly kind: 'list';
      readonly ordered: boolean;
      readonly items: readonly (readonly MarkdownInline[])[];
    }
  | { readonly kind: 'code'; readonly lang: string | null; readonly text: string };

/**
 * Whether a link href may become an anchor at all. Only absolute `http`,
 * `https` and `mailto` destinations are safe; every other spelling —
 * `javascript:`, `data:`, schemeless or protocol-relative URLs, embedded
 * control characters or whitespace — is refused, and the shell renders the
 * original text instead. Case is irrelevant: the check is case-insensitive.
 */
export function isSafeMarkdownHref(href: string): boolean {
  if (href.length === 0) {
    return false;
  }
  // Any control character or whitespace (including tab/newline smuggling and
  // `java\tscript:` tricks) disqualifies the href outright.
  for (const char of href) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f) {
      return false;
    }
  }
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href);
  if (scheme === null) {
    // No scheme at all (relative or protocol-relative) never becomes a link:
    // an in-app navigation from chat content is an automatic fetch vector.
    return false;
  }
  const name = (scheme[1] ?? '').toLowerCase();
  return name === 'http' || name === 'https' || name === 'mailto';
}

const MAX_INLINE_DEPTH = 3;

/** Freeze an inline tree so a shell can never mutate the parse result. */
function freezeInlines(nodes: readonly MarkdownInline[]): readonly MarkdownInline[] {
  // (children arrays are the frozen variants; the cast-free walk is total)
  for (const node of nodes) {
    Object.freeze(node);
    if (node.kind === 'strong' || node.kind === 'em' || node.kind === 'link') {
      freezeInlines(node.children);
    }
  }
  return Object.freeze(nodes);
}

/** Accumulate a literal run into the parts buffer, merging adjacent text. */
function pushText(parts: MarkdownInline[], text: string): void {
  if (text.length === 0) {
    return;
  }
  const last = parts.at(-1);
  if (last !== undefined && last.kind === 'text') {
    parts[parts.length - 1] = { kind: 'text', text: last.text + text };
    return;
  }
  parts.push({ kind: 'text', text });
}

/**
 * Parse one inline run. Links are allowed only at the top level of a block
 * (or of a list item); emphasis nests up to `MAX_INLINE_DEPTH`. Unknown
 * syntax (including any `<tag>`) falls through as literal text.
 */
function parseInlines(
  source: string,
  allowLinks: boolean,
  depth: number,
): readonly MarkdownInline[] {
  const parts: MarkdownInline[] = [];
  let buffer = '';
  let index = 0;
  const flush = (): void => {
    pushText(parts, buffer);
    buffer = '';
  };

  while (index < source.length) {
    const char = source[index]!;

    // Inline code: a single-backtick pair; the body is literal (no emphasis,
    // no links) and a closing backtick is mandatory or it stays text.
    if (char === '`') {
      const end = source.indexOf('`', index + 1);
      if (end > index + 1) {
        flush();
        parts.push({ kind: 'code', text: source.slice(index + 1, end) });
        index = end + 1;
        continue;
      }
      buffer += char;
      index += 1;
      continue;
    }

    // Strong and emphasis: two-character markers win over one-character.
    if (depth < MAX_INLINE_DEPTH && (char === '*' || char === '_')) {
      const doubled = source[index + 1] === char;
      const marker = doubled ? char + char : char;
      const start = index + marker.length;
      const end = source.indexOf(marker, start);
      if (end > start) {
        flush();
        const children = freezeInlines(parseInlines(source.slice(start, end), false, depth + 1));
        parts.push(doubled ? { kind: 'strong', children } : { kind: 'em', children });
        index = end + marker.length;
        continue;
      }
      buffer += marker;
      index += marker.length;
      continue;
    }

    // Links: `[text](href)`. A closing `)` must follow the `](`, the href
    // must pass the scheme check, and link text never nests another link.
    if (allowLinks && depth < MAX_INLINE_DEPTH && char === '[') {
      const closeBracket = source.indexOf('](', index + 1);
      const closeParen = closeBracket === -1 ? -1 : source.indexOf(')', closeBracket + 2);
      if (closeBracket > index && closeParen > closeBracket) {
        const text = source.slice(index + 1, closeBracket);
        const href = source.slice(closeBracket + 2, closeParen).trim();
        if (isSafeMarkdownHref(href)) {
          flush();
          parts.push({
            kind: 'link',
            href,
            children: freezeInlines(parseInlines(text, false, depth + 1)),
          });
          index = closeParen + 1;
          continue;
        }
        // Unsafe destination: the ORIGINAL markup text renders verbatim.
        buffer += source.slice(index, closeParen + 1);
        index = closeParen + 1;
        continue;
      }
      buffer += char;
      index += 1;
      continue;
    }

    buffer += char;
    index += 1;
  }
  flush();
  return parts;
}

const HEADING_RE = /^(#{1,6})(?:\s+.*|\s*$)/;
const FENCE_RE = /^```(.*)$/;
const UNORDERED_RE = /^[-*+]\s+(.*)$/;
const ORDERED_RE = /^\d+\.\s+(.*)$/;

/** Parse a fenced block starting at `start`. `null` means: NOT closed. */
function parseFence(
  lines: readonly string[],
  start: number,
): { readonly block: MarkdownBlock; readonly next: number } | null {
  const open = FENCE_RE.exec(lines[start]!);
  if (open === null) {
    return null;
  }
  const lang = open[1]!.trim();
  const body: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    if (FENCE_RE.test(lines[index]!) && lines[index]!.trim() === '```') {
      return {
        block: {
          kind: 'code',
          lang: lang.length > 0 ? lang : null,
          text: body.join('\n'),
        },
        next: index + 1,
      };
    }
    body.push(lines[index]!);
  }
  // Unclosed fence: the caller falls back to text for the whole run.
  return null;
}

/**
 * Parse one source string into the closed block AST. Deterministic, pure and
 * total: every input either parses or refuses on the length bound.
 */
export function parseMarkdown(source: string): readonly MarkdownBlock[] {
  if (source.length > MARKDOWN_SOURCE_LIMIT) {
    throw new RangeError(`markdown source exceeds ${String(MARKDOWN_SOURCE_LIMIT)} characters`);
  }
  const lines = source.split(/\r\n|\r|\n/);
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];

  const flushParagraph = (): void => {
    if (paragraph.length === 0) {
      return;
    }
    const children = freezeInlines(parseInlines(paragraph.join('\n'), true, 0));
    blocks.push({ kind: 'paragraph', children });
    paragraph = [];
  };

  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;

    if (line.trim().length === 0) {
      flushParagraph();
      index += 1;
      continue;
    }

    // Fenced code, only at the start of a "fresh" block.
    if (FENCE_RE.test(line)) {
      const fenced = parseFence(lines, index);
      if (fenced !== null) {
        flushParagraph();
        blocks.push(Object.freeze(fenced.block));
        index = fenced.next;
        continue;
      }
      // Unclosed: the fence line is ordinary text.
    }

    const heading = HEADING_RE.exec(line);
    if (heading !== null) {
      flushParagraph();
      blocks.push(
        Object.freeze({
          kind: 'heading' as const,
          level: heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6,
          children: freezeInlines(parseInlines(line.slice(heading[1]!.length).trim(), true, 0)),
        }),
      );
      index += 1;
      continue;
    }

    const unordered = UNORDERED_RE.exec(line);
    const ordered = unordered === null ? ORDERED_RE.exec(line) : null;
    if (unordered !== null || ordered !== null) {
      flushParagraph();
      const isOrdered = ordered !== null;
      const items: (readonly MarkdownInline[])[] = [];
      while (index < lines.length) {
        const itemLine = lines[index]!;
        const match = isOrdered ? ORDERED_RE.exec(itemLine) : UNORDERED_RE.exec(itemLine);
        if (match === null || (isOrdered && UNORDERED_RE.test(itemLine))) {
          break;
        }
        items.push(freezeInlines(parseInlines(match[1]!, true, 0)));
        index += 1;
      }
      blocks.push(
        Object.freeze({ kind: 'list' as const, ordered: isOrdered, items: Object.freeze(items) }),
      );
      continue;
    }

    paragraph.push(line);
    index += 1;
  }
  flushParagraph();

  // The list parser may start an unordered run on a line whose bullet was
  // already consumed as text when ordered/unordered alternate: re-merging is
  // unnecessary because each run consumed its own contiguous lines.
  return Object.freeze(blocks);
}
