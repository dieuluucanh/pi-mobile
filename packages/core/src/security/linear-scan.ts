/**
 * Linear, bounded text matchers for patterns that are too easy to make
 * quadratic with a backtracking regular expression: private-key PEM blocks,
 * URL userinfo, and JSON/JS-quoted credential assignments.
 *
 * These helpers are pure and I/O-free. They are used by the export scanner and
 * by diagnostic redaction. Every search starts at an explicit offset and
 * advances past each match, so the caller can process a complete bounded text
 * in linear time. Match lengths are bounded by explicit constants or by the
 * caller's complete-text budget.
 */
export const MAX_PEM_LABEL_LENGTH = 64;
export const MAX_URL_SCHEME_LENGTH = 32;
export const MAX_JSON_CREDENTIAL_KEY_LENGTH = 64;

import { isSecretRef } from './secret-ref.js';

const PEM_BEGIN = '-----BEGIN ';
const PEM_DELIMITER = '-----';

export interface TextRange {
  readonly start: number;
  readonly end: number;
}

export interface UrlUserinfoRange extends TextRange {
  /** Offset just after the `://` separator. */
  readonly schemeEnd: number;
}

/**
 * A matched quoted credential key and its value span. `valueEnd` is exclusive.
 * `closed` is false when a quoted value is unclosed or the value is a
 * composite/ambiguous form; in that case `valueEnd` is the end of the text so
 * callers can suppress the remainder rather than echo a partial credential.
 */
export interface JsonCredentialSpan {
  readonly start: number;
  readonly valueStart: number;
  readonly valueEnd: number;
  readonly closed: boolean;
}

export interface LinearReplacement {
  readonly text: string;
  readonly count: number;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isSchemeChar(code: number): boolean {
  return (
    isAsciiLetter(code) ||
    (code >= 48 && code <= 57) ||
    code === 43 /* + */ ||
    code === 45 /* - */ ||
    code === 46 /* . */
  );
}

function isJsonWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function isHexDigit(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

const SIMPLE_JSON_ESCAPES: Readonly<Record<string, string>> = Object.freeze({
  '"': '"',
  "'": "'",
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
});

/**
 * Decode one bounded quoted-key slice for credential-name comparison.
 *
 * Credential-equivalent keys are compared *after* decoding, so an escaped
 * spelling such as `"Authoriz\\u0061tion"` cannot smuggle a credential key past
 * the scanner or redaction. JSON escapes, `\\'` for JS single-quoted keys and
 * `\\xNN` are decoded. A truncated or unsupported escape yields `undefined`, so
 * the caller treats the key as non-credential rather than guessing: this is a
 * bounded pattern matcher, not a general decoder (see README residuals).
 */
export function decodeQuotedKey(text: string, start: number, end: number): string | undefined {
  let decoded = '';
  for (let index = start; index < end; index += 1) {
    const code = text.charCodeAt(index);
    if (code !== 92 /* \\ */) {
      if (Number.isNaN(code)) {
        return undefined;
      }
      decoded += String.fromCharCode(code);
      continue;
    }
    if (index + 1 >= end) {
      return undefined;
    }
    const escape = text[index + 1];
    if (escape === undefined) {
      return undefined;
    }
    const simple = SIMPLE_JSON_ESCAPES[escape];
    if (simple !== undefined) {
      decoded += simple;
      index += 1;
      continue;
    }
    if (escape === 'u') {
      if (index + 5 >= end) {
        return undefined;
      }
      let unit = 0;
      for (let offset = 2; offset <= 5; offset += 1) {
        const hexCode = text.charCodeAt(index + offset);
        if (!isHexDigit(hexCode)) {
          return undefined;
        }
        unit = unit * 16 + Number.parseInt(String.fromCharCode(hexCode), 16);
      }
      decoded += String.fromCharCode(unit);
      index += 5;
      continue;
    }
    if (escape === 'x') {
      if (index + 3 >= end) {
        return undefined;
      }
      let unit = 0;
      for (let offset = 2; offset <= 3; offset += 1) {
        const hexCode = text.charCodeAt(index + offset);
        if (!isHexDigit(hexCode)) {
          return undefined;
        }
        unit = unit * 16 + Number.parseInt(String.fromCharCode(hexCode), 16);
      }
      decoded += String.fromCharCode(unit);
      index += 3;
      continue;
    }
    return undefined;
  }
  return decoded;
}

function skipJsonWhitespace(text: string, index: number): number {
  let current = index;
  while (current < text.length && isJsonWhitespace(text.charCodeAt(current))) {
    current += 1;
  }
  return current;
}

/**
 * Find the matching unescaped quote. The scan is capped at `maxContentLength`
 * characters after `start`; values in the caller's bounded text may pass the
 * remaining text length.
 */
function findClosingQuote(
  text: string,
  start: number,
  quoteCode: number,
  maxContentLength: number,
): number {
  const limit = Math.min(text.length, start + maxContentLength + 1);
  let escaped = false;
  for (let index = start; index < limit; index += 1) {
    const code = text.charCodeAt(index);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (code === 92 /* \ */) {
      escaped = true;
      continue;
    }
    if (code === quoteCode) {
      return index;
    }
  }
  return -1;
}

/**
 * Find the next private-key PEM block at or after `from`.
 *
 * A closed block ends at the matching `-----END <label>-----`; an unclosed
 * block extends to the end of the text and is reported so the caller can fail
 * closed. Non-private labels are skipped without scanning the body. Labels
 * longer than `MAX_PEM_LABEL_LENGTH` are ignored rather than reflected.
 */
export function findPemPrivateKey(text: string, from: number): TextRange | undefined {
  let begin = text.indexOf(PEM_BEGIN, from);
  while (begin !== -1) {
    const labelStart = begin + PEM_BEGIN.length;
    const labelEnd = text.indexOf(PEM_DELIMITER, labelStart);
    if (labelEnd === -1) {
      return undefined;
    }
    const labelLength = labelEnd - labelStart;
    if (labelLength > 0 && labelLength <= MAX_PEM_LABEL_LENGTH) {
      const label = text.slice(labelStart, labelEnd);
      if (label.endsWith('PRIVATE KEY')) {
        const endMarker = `-----END ${label}-----`;
        const end = text.indexOf(endMarker, labelEnd + PEM_DELIMITER.length);
        return end === -1
          ? { start: begin, end: text.length }
          : { start: begin, end: end + endMarker.length };
      }
    }
    begin = text.indexOf(PEM_BEGIN, labelEnd + PEM_DELIMITER.length);
  }
  return undefined;
}

/**
 * Find the next URL with userinfo at or after `from`.
 *
 * The scheme is bounded to `MAX_URL_SCHEME_LENGTH`. The entire authority is
 * scanned once to the first whitespace, `/`, `?` or `#`, tracking the last
 * `@`, so multi-`@` userinfo and long ordinary HTTP(S) userinfo are covered
 * without a second pass or a userinfo length cap. A failed authority advances
 * past the scanned region instead of rescanning it.
 */
export function findUrlUserinfo(text: string, from: number): UrlUserinfoRange | undefined {
  let separator = text.indexOf('://', from);
  while (separator !== -1) {
    let start = separator;
    let steps = 0;
    while (start > 0 && steps < MAX_URL_SCHEME_LENGTH) {
      const code = text.charCodeAt(start - 1);
      if (!isSchemeChar(code)) {
        break;
      }
      start -= 1;
      steps += 1;
    }
    const schemeLength = separator - start;
    const beforeCode = start > 0 ? text.charCodeAt(start - 1) : -1;
    const schemeValid =
      start >= from &&
      schemeLength >= 1 &&
      schemeLength <= MAX_URL_SCHEME_LENGTH &&
      isAsciiLetter(text.charCodeAt(start)) &&
      (start === 0 || !isSchemeChar(beforeCode));

    let lastAt = -1;
    let authorityEnd = separator + 3;
    if (schemeValid) {
      for (let index = separator + 3; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code <= 32 || code === 47 || code === 63 || code === 35) {
          authorityEnd = index;
          break;
        }
        if (code === 64 /* @ */) {
          lastAt = index;
        }
        authorityEnd = index + 1;
      }
    }

    if (schemeValid && lastAt !== -1) {
      return { start, end: lastAt + 1, schemeEnd: separator + 3 };
    }

    const nextFrom = authorityEnd > separator + 3 ? authorityEnd : separator + 3;
    separator = text.indexOf('://', nextFrom);
  }
  return undefined;
}

/**
 * Find the next quoted credential assignment at or after `from`.
 *
 * This is a bounded pattern matcher, not a JSON decoder: it recognizes a
 * quoted key that the trusted predicate declares credential-bearing, an
 * optional JSON-whitespace run, a colon, and a value span. The key is compared
 * after decoding bounded JSON/JS string escapes, so an escaped-equivalent key
 * spelling is still recognized. Quoted values are
 * scanned with escape awareness (`\"`, `\\`, …) so a value containing escaped
 * quotes is covered completely. An unclosed quoted value or a composite
 * (`{`/`[`) value is reported as `closed: false` to the end of the text so
 * redaction can suppress the remainder instead of echoing a partial
 * credential. Empty unquoted values are skipped.
 */
export function findJsonCredentialAssignment(
  text: string,
  from: number,
  isCredentialName: (key: string) => boolean,
): JsonCredentialSpan | undefined {
  let index = from;
  while (index < text.length) {
    const quoteCode = text.charCodeAt(index);
    if (quoteCode !== 34 /* " */ && quoteCode !== 39 /* ' */) {
      index += 1;
      continue;
    }

    const keyStart = index;
    const keyEnd = findClosingQuote(text, keyStart + 1, quoteCode, MAX_JSON_CREDENTIAL_KEY_LENGTH);
    if (keyEnd === -1) {
      index = keyStart + 1;
      continue;
    }

    const key = decodeQuotedKey(text, keyStart + 1, keyEnd);
    index = keyEnd + 1;
    if (key === undefined || !isCredentialName(key)) {
      continue;
    }

    let cursor = skipJsonWhitespace(text, keyEnd + 1);
    if (text.charCodeAt(cursor) !== 58 /* : */) {
      continue;
    }
    cursor = skipJsonWhitespace(text, cursor + 1);
    if (cursor >= text.length) {
      continue;
    }

    const valueStart = cursor;
    const valueCode = text.charCodeAt(valueStart);

    if (valueCode === 34 /* " */ || valueCode === 39 /* ' */) {
      const valueEndQuote = findClosingQuote(text, valueStart + 1, valueCode, text.length);
      if (valueEndQuote === -1) {
        return { start: keyStart, valueStart, valueEnd: text.length, closed: false };
      }
      // A well-formed SecretRef is opaque metadata, not a secret value. Only
      // the reference itself is exempt; the surrounding object is still scanned.
      if (isSecretRef(text.slice(valueStart + 1, valueEndQuote))) {
        index = valueEndQuote + 1;
        continue;
      }
      return { start: keyStart, valueStart, valueEnd: valueEndQuote + 1, closed: true };
    }

    if (valueCode === 123 /* { */ || valueCode === 91 /* [ */) {
      return { start: keyStart, valueStart, valueEnd: text.length, closed: false };
    }

    let valueEnd = valueStart;
    while (valueEnd < text.length) {
      const code = text.charCodeAt(valueEnd);
      if (
        isJsonWhitespace(code) ||
        code === 44 /* , */ ||
        code === 93 /* ] */ ||
        code === 125 /* } */
      ) {
        break;
      }
      valueEnd += 1;
    }
    if (valueEnd === valueStart) {
      index = valueStart + 1;
      continue;
    }
    if (isSecretRef(text.slice(valueStart, valueEnd))) {
      index = valueEnd;
      continue;
    }
    return { start: keyStart, valueStart, valueEnd, closed: true };
  }
  return undefined;
}

/** Replace every private-key PEM block, including an unclosed final block. */
export function replacePemPrivateKeys(
  text: string,
  replacement = '[REDACTED_PEM]',
): LinearReplacement {
  const parts: string[] = [];
  let last = 0;
  let from = 0;
  let count = 0;
  for (;;) {
    const match = findPemPrivateKey(text, from);
    if (match === undefined) {
      break;
    }
    parts.push(text.slice(last, match.start), replacement);
    last = match.end;
    from = match.end;
    count += 1;
  }
  if (count === 0) {
    return { text, count: 0 };
  }
  parts.push(text.slice(last));
  return { text: parts.join(''), count };
}

/** Replace every URL userinfo, preserving the scheme and the host once. */
export function replaceUrlUserinfo(
  text: string,
  replacement = '[REDACTED_USERINFO]',
): LinearReplacement {
  const parts: string[] = [];
  let last = 0;
  let from = 0;
  let count = 0;
  for (;;) {
    const match = findUrlUserinfo(text, from);
    if (match === undefined) {
      break;
    }
    const scheme = text.slice(match.start, match.schemeEnd);
    parts.push(text.slice(last, match.start), scheme, replacement, '@');
    last = match.end;
    from = match.end;
    count += 1;
  }
  if (count === 0) {
    return { text, count: 0 };
  }
  parts.push(text.slice(last));
  return { text: parts.join(''), count };
}
