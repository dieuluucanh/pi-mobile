import { resolveSecurityBudget, type SecurityBudget } from './budget.js';
import {
  createDiagnostic,
  type SecurityDetailToken,
  type SecurityDiagnostic,
} from './diagnostics.js';
import { appendSafePath, type SafePath } from './paths.js';
import { isNormalizedRecord, type NormalizedRecord, type NormalizedValue } from './own-data.js';
import { isSecretRef } from './secret-ref.js';

/**
 * Credential-bearing HTTP header names (lowercase). Matching is exact after
 * lowercasing: `x-api-key` matches, `x-api-key-hint` does not.
 */
export const CREDENTIAL_HEADER_NAMES: readonly string[] = Object.freeze([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'apikey',
  'x-goog-api-key',
  'x-auth-token',
  'x-access-token',
  'cookie',
  'set-cookie',
]);

/**
 * Credential-bearing JSON field/option names (lowercase). Matching is exact:
 * `apiKey` and `api_key` match, `maxTokens` and `totalTokens` do not.
 */
export const CREDENTIAL_FIELD_NAMES: readonly string[] = Object.freeze([
  'apikey',
  'api_key',
  'api-key',
  'password',
  'secret',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'privatekey',
  'private_key',
  'clientsecret',
  'client_secret',
  'authorization',
  'bearertoken',
  'bearer_token',
]);

export const DEFAULT_CREDENTIAL_RECORD_KEYS: readonly string[] = Object.freeze(['credentials']);

const CREDENTIAL_HEADER_SET: ReadonlySet<string> = new Set(CREDENTIAL_HEADER_NAMES);
const CREDENTIAL_FIELD_SET: ReadonlySet<string> = new Set(CREDENTIAL_FIELD_NAMES);
const CREDENTIAL_NAME_SET: ReadonlySet<string> = new Set([
  ...CREDENTIAL_HEADER_NAMES,
  ...CREDENTIAL_FIELD_NAMES,
]);

/**
 * Exact (case-insensitive) membership in the documented credential-name set.
 * Scanner and redaction value-span matchers share this single name authority.
 */
export function isCredentialName(value: string): boolean {
  return CREDENTIAL_NAME_SET.has(value.toLowerCase());
}

/**
 * Schema-declared configuration for the structural credential check.
 *
 * `referenceSlots` are lowercase, provider-relative dot paths such as
 * `headers.authorization`, `options.apikey`, `apikey` or `credentials.apikey`.
 * A credential-bearing key may hold a value only when its slot is declared; a
 * SecretRef-looking string in an undeclared slot does not exempt it.
 */
export interface ProviderCredentialPolicy {
  readonly referenceSlots: readonly string[];
  /** Nested credential-record keys to inspect. Defaults to `['credentials']`. */
  readonly credentialRecordKeys?: readonly string[];
}

export interface ProviderCredentialCheckOptions {
  /** Safe path of the provider record in the caller's normalized document. */
  readonly path?: SafePath;
  readonly budget?: Partial<SecurityBudget>;
}

export interface ProviderCredentialCheckResult {
  readonly ok: boolean;
  readonly issues: readonly SecurityDiagnostic[];
  readonly truncated: boolean;
}

type Surface =
  | { readonly kind: 'absent' }
  | { readonly kind: 'record'; readonly value: NormalizedRecord }
  | { readonly kind: 'invalid' };

type OwnDataRead =
  | { readonly kind: 'absent' }
  | { readonly kind: 'accessor' }
  | { readonly kind: 'data'; readonly value: NormalizedValue };

function readOwnDataValue(container: NormalizedRecord, key: string): OwnDataRead {
  const descriptor = Object.getOwnPropertyDescriptor(container, key);
  if (descriptor === undefined) {
    return { kind: 'absent' };
  }
  if (!Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
    return { kind: 'accessor' };
  }
  return { kind: 'data', value: descriptor.value as NormalizedValue };
}

function readSurface(container: NormalizedRecord, key: string): Surface {
  const read = readOwnDataValue(container, key);
  if (read.kind === 'absent') {
    return { kind: 'absent' };
  }
  if (read.kind === 'accessor') {
    return { kind: 'invalid' };
  }
  return isNormalizedRecord(read.value)
    ? { kind: 'record', value: read.value }
    : { kind: 'invalid' };
}

function issueDetail(
  surface: 'credential-header' | 'credential-option' | 'credential-field',
): SecurityDetailToken {
  return surface;
}

/**
 * Own enumerable-or-not string keys, or `undefined` when the surface exceeds
 * `maxObjectEntries`. A normalized provider can never exceed the budget, but
 * this public check also receives hand-built records, so it refuses an
 * oversized surface instead of scanning an unbounded key list.
 */
function boundedOwnNames(
  value: NormalizedRecord,
  budget: SecurityBudget,
): readonly string[] | undefined {
  const names = Object.getOwnPropertyNames(value);
  return names.length > budget.maxObjectEntries ? undefined : names;
}

/**
 * Structural credential policy for one normalized provider record.
 *
 * Only the documented surfaces are inspected: the `headers` map, the `options`
 * map, provider-root credential fields and explicitly configured nested
 * credential records. Tool arguments, memory prose, extensions and any other
 * opaque nested data are deliberately *not* interpreted as credential
 * structures. This is a structural check, not proof that no secret exists;
 * the export scanner and vault ownership checks are separate controls.
 *
 * The provider and its surfaces are read through own data descriptors only.
 * An accessor anywhere on an inspected surface is a typed
 * `CredentialSurfaceInvalid` issue and is never invoked. A result is `ok` only
 * when it has no issues and was not truncated.
 *
 * Provider `baseUrl` userinfo is intentionally not handled here: Step 4 owns
 * that check and must use Step 6's shared authority reader.
 */
export function checkProviderCredentials(
  provider: NormalizedRecord,
  policy: ProviderCredentialPolicy,
  options: ProviderCredentialCheckOptions = {},
): ProviderCredentialCheckResult {
  const budget = resolveSecurityBudget(options.budget);
  const basePath = options.path ?? [];

  if (!isNormalizedRecord(provider)) {
    return {
      ok: false,
      issues: [createDiagnostic('CredentialSurfaceInvalid', basePath, 'surface-invalid')],
      truncated: false,
    };
  }

  const declared = new Set(policy.referenceSlots.map((slot) => slot.toLowerCase()));
  const recordKeys = policy.credentialRecordKeys ?? DEFAULT_CREDENTIAL_RECORD_KEYS;
  const issues: SecurityDiagnostic[] = [];
  let truncated = false;

  const at = (...segments: readonly string[]): SafePath => {
    let path = basePath;
    for (const segment of segments) {
      path = appendSafePath(path, segment, budget.maxPathSegments);
    }
    return path;
  };

  const add = (
    code: 'LiteralCredential' | 'UndeclaredReferenceSlot' | 'CredentialSurfaceInvalid',
    path: SafePath,
    detail: SecurityDetailToken,
  ): void => {
    if (issues.length < budget.maxIssues) {
      issues.push(createDiagnostic(code, path, detail));
    } else {
      truncated = true;
    }
  };

  const providerNames = boundedOwnNames(provider, budget);
  if (providerNames === undefined) {
    return {
      ok: false,
      issues: [createDiagnostic('CredentialSurfaceInvalid', basePath, 'object-entries')],
      truncated: false,
    };
  }

  const headers = readSurface(provider, 'headers');
  if (headers.kind === 'invalid') {
    add('CredentialSurfaceInvalid', at('headers'), 'surface-invalid');
  } else if (headers.kind === 'record') {
    const headerNames = boundedOwnNames(headers.value, budget);
    if (headerNames === undefined) {
      add('CredentialSurfaceInvalid', at('headers'), 'object-entries');
    } else {
      for (const key of headerNames) {
        const normalizedKey = key.toLowerCase();
        if (!CREDENTIAL_HEADER_SET.has(normalizedKey)) {
          continue;
        }
        const slot = `headers.${normalizedKey}`;
        const path = at('headers', normalizedKey);
        const read = readOwnDataValue(headers.value, key);
        if (read.kind !== 'data') {
          add('CredentialSurfaceInvalid', path, 'surface-invalid');
          continue;
        }
        if (!declared.has(slot)) {
          add('UndeclaredReferenceSlot', path, issueDetail('credential-header'));
        } else if (!isSecretRef(read.value)) {
          add('LiteralCredential', path, issueDetail('credential-header'));
        }
      }
    }
  }

  const optionsValue = readSurface(provider, 'options');
  if (optionsValue.kind === 'invalid') {
    add('CredentialSurfaceInvalid', at('options'), 'surface-invalid');
  } else if (optionsValue.kind === 'record') {
    const optionNames = boundedOwnNames(optionsValue.value, budget);
    if (optionNames === undefined) {
      add('CredentialSurfaceInvalid', at('options'), 'object-entries');
    } else {
      for (const key of optionNames) {
        const normalizedKey = key.toLowerCase();
        if (!CREDENTIAL_FIELD_SET.has(normalizedKey)) {
          continue;
        }
        const slot = `options.${normalizedKey}`;
        const path = at('options', normalizedKey);
        const read = readOwnDataValue(optionsValue.value, key);
        if (read.kind !== 'data') {
          add('CredentialSurfaceInvalid', path, 'surface-invalid');
          continue;
        }
        if (!declared.has(slot)) {
          add('UndeclaredReferenceSlot', path, issueDetail('credential-option'));
        } else if (!isSecretRef(read.value)) {
          add('LiteralCredential', path, issueDetail('credential-option'));
        }
      }
    }
  }

  for (const key of providerNames) {
    const normalizedKey = key.toLowerCase();
    if (!CREDENTIAL_FIELD_SET.has(normalizedKey)) {
      continue;
    }
    const path = at(normalizedKey);
    const read = readOwnDataValue(provider, key);
    if (read.kind !== 'data') {
      add('CredentialSurfaceInvalid', path, 'surface-invalid');
      continue;
    }
    if (!declared.has(normalizedKey)) {
      add('UndeclaredReferenceSlot', path, issueDetail('credential-field'));
    } else if (!isSecretRef(read.value)) {
      add('LiteralCredential', path, issueDetail('credential-field'));
    }
  }

  for (const recordKey of recordKeys) {
    const normalizedRecordKey = recordKey.toLowerCase();
    const surface = readSurface(provider, recordKey);
    if (surface.kind === 'absent') {
      continue;
    }
    if (surface.kind === 'invalid') {
      add('CredentialSurfaceInvalid', at(normalizedRecordKey), 'credential-record');
      continue;
    }
    const credentialNames = boundedOwnNames(surface.value, budget);
    if (credentialNames === undefined) {
      add('CredentialSurfaceInvalid', at(normalizedRecordKey), 'object-entries');
      continue;
    }
    for (const key of credentialNames) {
      const normalizedKey = key.toLowerCase();
      if (!CREDENTIAL_FIELD_SET.has(normalizedKey)) {
        continue;
      }
      const slot = `${normalizedRecordKey}.${normalizedKey}`;
      const path = at(normalizedRecordKey, normalizedKey);
      const read = readOwnDataValue(surface.value, key);
      if (read.kind !== 'data') {
        add('CredentialSurfaceInvalid', path, 'surface-invalid');
        continue;
      }
      if (!declared.has(slot)) {
        add('UndeclaredReferenceSlot', path, 'credential-field');
      } else if (!isSecretRef(read.value)) {
        add('LiteralCredential', path, 'credential-field');
      }
    }
  }

  return { ok: issues.length === 0 && !truncated, issues, truncated };
}
