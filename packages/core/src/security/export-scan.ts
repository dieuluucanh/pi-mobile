import { resolveSecurityBudget, type SecurityBudget } from './budget.js';
import { isCredentialName } from './credentials.js';
import { findJsonCredentialAssignment, findPemPrivateKey, findUrlUserinfo } from './linear-scan.js';

/** Fixed finding rule IDs. Additions are deliberate API changes. */
export type ScanRuleId =
  | 'scan.credential-header'
  | 'scan.credential-json'
  | 'scan.bearer-token'
  | 'scan.pem-private-key'
  | 'scan.url-userinfo'
  | 'scan.known-token-prefix'
  | 'scan.jwt'
  | 'scan.key-value-credential';

/**
 * A finding names a fixed rule and a position. It never contains the matched
 * text, so findings are safe to log or show in an export preview.
 */
export interface ScanFinding {
  readonly ruleId: ScanRuleId;
  readonly offset: number;
  readonly length: number;
}

/**
 * Whether the caller obtained the *entire* payload. Only `complete` text may
 * be scanned for a clean result. The Step 10 wrapper owns file/byte limits and
 * strict UTF-8 decoding, and reports `unreadable`/`incomplete` rather than
 * passing a prefix.
 */
export type ScanCompleteness = 'complete' | 'incomplete' | 'unsupported' | 'unreadable';

export interface ExportScanInput {
  readonly completeness: ScanCompleteness;
  readonly text?: string;
}

export type ScanRefusalCode =
  | 'ScanInputIncomplete'
  | 'ScanInputUnsupported'
  | 'ScanInputUnreadable'
  | 'ScanInputTypeInvalid'
  | 'ScanInputBudgetExceeded';

export interface ScanRefusal {
  readonly code: ScanRefusalCode;
  readonly ruleId: 'scan.input';
}

export type ScanResult =
  | { readonly ok: true; readonly findings: readonly ScanFinding[]; readonly truncated: boolean }
  | { readonly ok: false; readonly refusal: ScanRefusal };

export interface ScanOptions {
  readonly budget?: Partial<SecurityBudget>;
}

/**
 * Fail-closed cleanliness helper. A refusal, any finding, or a truncated
 * finding set is not clean. Callers must not export unless this is `true`.
 */
export function isCleanScanResult(result: ScanResult): boolean {
  return result.ok && !result.truncated && result.findings.length === 0;
}

interface ScanPattern {
  readonly ruleId: ScanRuleId;
  readonly pattern: RegExp;
}

const SCAN_PATTERNS: readonly ScanPattern[] = Object.freeze([
  {
    ruleId: 'scan.credential-header',
    pattern:
      /\b(authorization|proxy-authorization|x-api-key|api-key|apikey|x-goog-api-key|x-auth-token|x-access-token|cookie|set-cookie)\b[ \t]*:[ \t]*([^\s,}]+)/gi,
  },
  {
    ruleId: 'scan.jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  {
    ruleId: 'scan.known-token-prefix',
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{16,}|sk_live_[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b/g,
  },
  {
    ruleId: 'scan.bearer-token',
    pattern: /\bBearer[ \t]+[A-Za-z0-9\-._~+/]{16,}=*/gi,
  },
  {
    ruleId: 'scan.key-value-credential',
    pattern:
      /\b(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|client[_-]?secret|password)[ \t]*[=:][ \t]*([^\s&,"'<>]{12,})/gi,
  },
]);

function dedupeFindings(findings: readonly ScanFinding[]): ScanFinding[] {
  const ordered = [...findings].sort(
    (left, right) => left.offset - right.offset || right.length - left.length,
  );
  const kept: ScanFinding[] = [];
  for (const finding of ordered) {
    const end = finding.offset + finding.length;
    const contained = kept.some(
      (existing) => finding.offset >= existing.offset && end <= existing.offset + existing.length,
    );
    if (!contained) {
      kept.push(finding);
    }
  }
  return kept;
}

function collectFindings(
  text: string,
  maxFindings: number,
): { findings: ScanFinding[]; truncated: boolean } {
  const raw: ScanFinding[] = [];
  let truncated = false;

  const add = (ruleId: ScanRuleId, start: number, end: number): boolean => {
    if (raw.length >= maxFindings) {
      truncated = true;
      return false;
    }
    raw.push({ ruleId, offset: start, length: end - start });
    return true;
  };

  for (const scanPattern of SCAN_PATTERNS) {
    scanPattern.pattern.lastIndex = 0;
    let match = scanPattern.pattern.exec(text);
    while (match !== null) {
      if (!add(scanPattern.ruleId, match.index, match.index + match[0].length)) {
        break;
      }
      if (match[0].length === 0) {
        scanPattern.pattern.lastIndex += 1;
      }
      match = scanPattern.pattern.exec(text);
    }
    if (truncated) {
      break;
    }
  }

  if (!truncated) {
    for (let from = 0; ;) {
      const match = findJsonCredentialAssignment(text, from, isCredentialName);
      if (match === undefined) {
        break;
      }
      if (!add('scan.credential-json', match.start, match.valueEnd)) {
        break;
      }
      from = match.valueEnd > match.start ? match.valueEnd : match.start + 1;
    }
  }

  if (!truncated) {
    for (let from = 0; ;) {
      const match = findPemPrivateKey(text, from);
      if (match === undefined) {
        break;
      }
      if (!add('scan.pem-private-key', match.start, match.end)) {
        break;
      }
      from = match.end;
    }
  }

  if (!truncated) {
    for (let from = 0; ;) {
      const match = findUrlUserinfo(text, from);
      if (match === undefined) {
        break;
      }
      if (!add('scan.url-userinfo', match.start, match.end)) {
        break;
      }
      from = match.end;
    }
  }

  return { findings: dedupeFindings(raw), truncated };
}

function refuse(code: ScanRefusalCode): ScanResult {
  return { ok: false, refusal: { code, ruleId: 'scan.input' } };
}

type EnvelopeField =
  | { readonly kind: 'absent' }
  | { readonly kind: 'accessor' }
  | { readonly kind: 'data'; readonly value: unknown };

function readOwnEnvelopeField(container: Record<string, unknown>, key: string): EnvelopeField {
  const descriptor = Object.getOwnPropertyDescriptor(container, key);
  if (descriptor === undefined) {
    return { kind: 'absent' };
  }
  if (!Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
    return { kind: 'accessor' };
  }
  return { kind: 'data', value: descriptor.value as unknown };
}

/**
 * Fail-closed secret scan over one complete, already-bounded text payload.
 *
 * This function is pure and I/O-free. Refusals are not "clean": a caller must
 * only proceed when `isCleanScanResult(result)` is true. The pattern set
 * covers credential headers/values, bearer tokens, private-key PEM, URL
 * userinfo, known token prefixes, JWTs and `api_key=`-style assignments.
 * Quoted credential assignments use a shared escape-aware value-span finder;
 * PEM and URL userinfo use bounded linear helpers, not backtracking regexes.
 *
 * The envelope must be an ordinary plain object or a null-prototype record and
 * is read through own data descriptors only. Null, primitives, arrays, class
 * instances, exotic prototypes, inherited-only fields and accessor fields are
 * typed refusals; no accessor is invoked. This is a serialized/inert boundary,
 * not a live-object inspector.
 */
export function scanExportText(input: unknown, options: ScanOptions = {}): ScanResult {
  const budget = resolveSecurityBudget(options.budget);

  if (typeof input !== 'object' || input === null) {
    return refuse('ScanInputTypeInvalid');
  }

  const prototype = Object.getPrototypeOf(input);
  if (prototype !== null && prototype !== Object.prototype) {
    return refuse('ScanInputTypeInvalid');
  }

  const envelope = input as Record<string, unknown>;
  const completenessField = readOwnEnvelopeField(envelope, 'completeness');
  if (completenessField.kind !== 'data' || typeof completenessField.value !== 'string') {
    return refuse('ScanInputTypeInvalid');
  }

  const completeness = completenessField.value;
  if (completeness === 'incomplete') {
    return refuse('ScanInputIncomplete');
  }
  if (completeness === 'unsupported') {
    return refuse('ScanInputUnsupported');
  }
  if (completeness === 'unreadable') {
    return refuse('ScanInputUnreadable');
  }
  // Fail closed for runtime callers that bypass the TypeScript union.
  if (completeness !== 'complete') {
    return refuse('ScanInputUnsupported');
  }

  const textField = readOwnEnvelopeField(envelope, 'text');
  if (textField.kind !== 'data' || typeof textField.value !== 'string') {
    return refuse('ScanInputTypeInvalid');
  }

  const text = textField.value;
  if (text.length > budget.maxScanTextLength) {
    return refuse('ScanInputBudgetExceeded');
  }

  const { findings, truncated } = collectFindings(text, budget.maxScanFindings);
  return { ok: true, findings, truncated };
}
