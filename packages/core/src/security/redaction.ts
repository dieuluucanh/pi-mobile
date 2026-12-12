import { resolveSecurityBudget, type SecurityBudget } from './budget.js';
import { isCredentialName } from './credentials.js';
import { createDiagnostic, type SecurityDiagnostic } from './diagnostics.js';
import {
  findJsonCredentialAssignment,
  replacePemPrivateKeys,
  replaceUrlUserinfo,
} from './linear-scan.js';
import { truncateWithMarker } from './text.js';

export interface RedactOptions {
  readonly budget?: Partial<SecurityBudget>;
}

export type RedactResult =
  | {
      readonly ok: true;
      readonly text: string;
      readonly redactions: number;
      readonly truncated: boolean;
    }
  | { readonly ok: false; readonly error: SecurityDiagnostic };

interface RedactionStep {
  readonly pattern: RegExp;
  readonly replacer: (groups: readonly string[]) => string;
}

function replacePattern(
  text: string,
  pattern: RegExp,
  replacer: (groups: readonly string[]) => string,
): { text: string; count: number } {
  let count = 0;
  const replaced = text.replace(pattern, (_match: string, ...groups: string[]) => {
    count += 1;
    return replacer(groups);
  });
  return { text: replaced, count };
}

const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const KNOWN_TOKEN_PREFIX =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|sk_live_[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/g;
const CREDENTIAL_HEADER =
  /\b(authorization|proxy-authorization|x-api-key|api-key|apikey|x-goog-api-key|x-auth-token|x-access-token|cookie|set-cookie)\b([ \t]*:[ \t]*)([^\r\n]*)/gi;
const BEARER = /\bBearer([ \t]+)([A-Za-z0-9\-._~+/]{8,}=*)/gi;
const KEY_VALUE_CREDENTIAL =
  /\b(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|client[_-]?secret|password)([ \t]*[=:][ \t]*)([^\s&,"'<>]{4,})/gi;

const REDACTION_STEPS: readonly RedactionStep[] = Object.freeze([
  { pattern: JWT, replacer: () => '[REDACTED_JWT]' },
  { pattern: KNOWN_TOKEN_PREFIX, replacer: () => '[REDACTED_TOKEN]' },
  {
    pattern: CREDENTIAL_HEADER,
    replacer: (groups: readonly string[]) => `${groups[0] ?? ''}${groups[1] ?? ''}[REDACTED]`,
  },
  {
    pattern: BEARER,
    replacer: (groups: readonly string[]) => `Bearer${groups[0] ?? ''}[REDACTED_BEARER]`,
  },
  {
    pattern: KEY_VALUE_CREDENTIAL,
    replacer: (groups: readonly string[]) => `${groups[0] ?? ''}${groups[1] ?? ''}[REDACTED]`,
  },
]);

function redactJsonCredentials(text: string): { text: string; count: number } {
  const parts: string[] = [];
  let last = 0;
  let from = 0;
  let count = 0;
  for (;;) {
    const match = findJsonCredentialAssignment(text, from, isCredentialName);
    if (match === undefined) {
      break;
    }
    parts.push(
      text.slice(last, match.start),
      text.slice(match.start, match.valueStart),
      '[REDACTED]',
    );
    last = match.valueEnd;
    from = match.valueEnd > match.start ? match.valueEnd : match.start + 1;
    count += 1;
  }
  if (count === 0) {
    return { text, count: 0 };
  }
  parts.push(text.slice(last));
  return { text: parts.join(''), count };
}

/**
 * Bounded, best-effort redaction for diagnostics (F6 reuses this).
 *
 * This is deliberately separate from export scanning: redaction shapes text
 * that is about to be shown or logged, while `scanExportText` decides whether
 * a complete payload may leave the app at all. Redaction is not proof that a
 * payload is secret-free.
 *
 * Credential headers and options are matched both as bare assignments
 * (`Authorization: …`) and as JSON/JS-quoted keys (`{"Authorization":"…"}`),
 * including short fake values. Quoted values use the same escape-aware
 * value-span finder as the scanner; escaped quotes and backslashes are covered,
 * and an unclosed or composite value is suppressed to the end of the text
 * rather than echoing a partial credential. Private-key PEM and URL userinfo
 * use bounded linear helpers so adversarial near misses cannot trigger
 * quadratic scans. URL userinfo covers the full authority and the last `@`,
 * including multi-`@` and long ordinary HTTP(S) userinfo.
 *
 * Input is bounded before any replacement. If the input exceeds
 * `maxRedactionInputLength`, no content is retained and the fixed
 * `[TRUNCATED_INPUT]` marker is returned. Otherwise the redacted result is
 * bounded to `maxRedactionOutputLength`; a shortened result ends in
 * `[TRUNCATED]`. Neither marker contains input content.
 */
export function redactText(input: unknown, options: RedactOptions = {}): RedactResult {
  const budget = resolveSecurityBudget(options.budget);

  if (typeof input !== 'string') {
    return { ok: false, error: createDiagnostic('UnsupportedValue', [], 'not-a-string') };
  }

  if (input.length > budget.maxRedactionInputLength) {
    const bounded = truncateWithMarker('[TRUNCATED_INPUT]', budget.maxRedactionOutputLength);
    return {
      ok: true,
      text: bounded.text,
      redactions: 0,
      truncated: true,
    };
  }

  let text = input;
  let redactions = 0;

  const pem = replacePemPrivateKeys(text);
  text = pem.text;
  redactions += pem.count;

  const url = replaceUrlUserinfo(text);
  text = url.text;
  redactions += url.count;

  const json = redactJsonCredentials(text);
  text = json.text;
  redactions += json.count;

  for (const step of REDACTION_STEPS) {
    const result = replacePattern(text, step.pattern, step.replacer);
    text = result.text;
    redactions += result.count;
  }

  const bounded = truncateWithMarker(text, budget.maxRedactionOutputLength);
  return {
    ok: true,
    text: bounded.text,
    redactions,
    truncated: bounded.truncated,
  };
}
