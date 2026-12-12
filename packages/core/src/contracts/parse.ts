import type { ZodError, ZodType } from 'zod';

import { resolveSecurityBudget, type SecurityBudget } from '../security/budget.js';
import { checkProviderCredentials } from '../security/credentials.js';
import { createDiagnostic, type SecurityDiagnostic } from '../security/diagnostics.js';
import {
  ARRAY_ELEMENT_SCHEMA_KEY,
  isNormalizedRecord,
  normalizeOwnData,
  type KnownPathTree,
  type NormalizedRecord,
  type NormalizedValue,
} from '../security/own-data.js';
import {
  appendSafePath,
  UNKNOWN_PATH_SEGMENT,
  type SafePath,
  type SafePathSegment,
} from '../security/paths.js';
import { isSecretRef } from '../security/secret-ref.js';
import { readProviderAuthority } from './authority.js';
import {
  contractError,
  prefixContractError,
  type ContractError,
  type ContractResult,
} from './errors.js';
import {
  PRODUCT_SCHEMA_VERSION,
  catalogKnownPaths,
  catalogSchema,
  configLayerKnownPaths,
  configLayerSchema,
  memoryKnownPaths,
  memorySchema,
  modelKnownPaths,
  modelSchema,
  profileKnownPaths,
  profileSchema,
  providerKnownPaths,
  providerSchema,
  PROVIDER_SECRET_REFERENCE_SLOTS,
  workspaceInputKnownPaths,
  workspaceSchema,
  type ConfigCatalog,
  type ConfigLayerDocument,
  type MemoryRecordDocument,
  type ModelDocument,
  type ProfileDocument,
  type ProviderDocument,
  type SchemaProvider,
  type WorkspaceDocument,
} from './schema.js';
import { upgradeV0Workspace } from './workspace-upgrade.js';

/**
 * Typed public parse boundary for the F0 contracts.
 *
 * Every entry point normalizes the **full** incoming value with Step 2's
 * own-data boundary before version dispatch, upgrade, projection or schema
 * validation. The raw Zod schemas never leave this package, and every failure
 * is a `ContractError` with a masked path: raw Zod issues, input values, URLs,
 * parser messages and arbitrary keys are never returned.
 */
export interface ParseOptions {
  readonly budget?: Partial<SecurityBudget>;
}

interface NormalizedDocument {
  readonly value: NormalizedRecord;
  readonly budget: SecurityBudget;
}

function at(base: SafePath, segment: SafePathSegment, budget: SecurityBudget): SafePath {
  return appendSafePath(base, segment, budget.maxPathSegments);
}

function hasOwn(record: NormalizedRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function normalizeDocument(
  input: unknown,
  knownPaths: KnownPathTree,
  options: ParseOptions,
): ContractResult<NormalizedDocument> {
  const budget = resolveSecurityBudget(options.budget);
  const normalized = normalizeOwnData(input, { budget, knownPaths });
  if (!normalized.ok) {
    return {
      ok: false,
      error: contractError(
        'InvalidDocument',
        normalized.error.path,
        'normalization',
        normalized.error,
      ),
    };
  }
  if (!isNormalizedRecord(normalized.value)) {
    return { ok: false, error: contractError('InvalidDocument', [], 'shape') };
  }
  return { ok: true, value: { value: normalized.value, budget } };
}

type VersionRead =
  | { readonly ok: true; readonly version: 0 | 1 }
  | { readonly ok: false; readonly error: ContractError };

function readVersion(document: NormalizedRecord): VersionRead {
  if (!hasOwn(document, 'schemaVersion')) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'missing-version'),
    };
  }
  const raw = document['schemaVersion'];
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'invalid-version'),
    };
  }
  if (raw > PRODUCT_SCHEMA_VERSION) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'newer-version'),
    };
  }
  if (raw === 0) {
    return { ok: true, version: 0 };
  }
  if (raw === 1) {
    return { ok: true, version: 1 };
  }
  return {
    ok: false,
    error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'invalid-version'),
  };
}

function isKnownTree(node: KnownPathTree | true | undefined): node is KnownPathTree {
  return typeof node === 'object' && node !== null;
}

/**
 * Mask one Zod issue path against the trusted schema-location tree. Known
 * segments survive; unknown object keys become `*`; array indices are
 * structural and survive. No arbitrary key can reach a diagnostic.
 */
function maskZodPath(
  tree: KnownPathTree,
  rawPath: readonly PropertyKey[],
  budget: SecurityBudget,
): SafePath {
  let node: KnownPathTree | true | undefined = tree;
  let path: SafePath = [];
  for (const segment of rawPath) {
    if (typeof segment === 'number' && Number.isSafeInteger(segment) && segment >= 0) {
      path = appendSafePath(path, segment, budget.maxPathSegments);
      node = isKnownTree(node) ? node[ARRAY_ELEMENT_SCHEMA_KEY] : undefined;
      continue;
    }
    if (
      typeof segment === 'string' &&
      isKnownTree(node) &&
      Object.prototype.hasOwnProperty.call(node, segment)
    ) {
      path = appendSafePath(path, segment, budget.maxPathSegments);
      node = node[segment];
      continue;
    }
    path = appendSafePath(path, UNKNOWN_PATH_SEGMENT, budget.maxPathSegments);
    node = undefined;
  }
  return path;
}

function zodFailure(
  error: ZodError,
  tree: KnownPathTree,
  base: SafePath,
  budget: SecurityBudget,
): ContractError {
  const issue = error.issues[0];
  let path = base;
  if (issue !== undefined) {
    for (const segment of maskZodPath(tree, issue.path, budget)) {
      path = appendSafePath(path, segment, budget.maxPathSegments);
    }
  }
  return contractError('InvalidDocument', path, 'shape');
}

function parseWith<T>(
  schema: ZodType<T>,
  value: NormalizedValue,
  tree: KnownPathTree,
  base: SafePath,
  budget: SecurityBudget,
): ContractResult<T> {
  const result = schema.safeParse(value);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, error: zodFailure(result.error, tree, base, budget) };
}

function validateProviderRecord(
  provider: SchemaProvider,
  base: SafePath,
  budget: SecurityBudget,
): ContractResult<SchemaProvider> {
  // Step 4 owns the structural authority/userinfo check; Step 6 owns the
  // endpoint kind, LAN consent decision and peer verification.
  const authority = readProviderAuthority(provider.baseUrl, {
    path: at(base, 'baseUrl', budget),
    budget,
  });
  if (!authority.ok) {
    return authority;
  }

  // SAFETY: `provider` is the output of a Zod schema parsed from a value that
  // Step 2 own-data normalization already made inert, so it is a plain record
  // with own data descriptors only; TypeScript cannot see that provenance.
  const credentialInput = provider as unknown as NormalizedRecord;
  const credentials = checkProviderCredentials(
    credentialInput,
    { referenceSlots: PROVIDER_SECRET_REFERENCE_SLOTS },
    { path: base, budget },
  );
  if (!credentials.ok) {
    const issue = credentials.issues[0];
    return issue === undefined
      ? { ok: false, error: contractError('ProviderCredentialInvalid', base, 'credential') }
      : {
          ok: false,
          error: contractError('ProviderCredentialInvalid', issue.path, 'credential', issue),
        };
  }

  // A SecretRef-shaped value is legitimate only in a declared slot. Do not let
  // an ordinary header/option smuggle a reference past the credential policy.
  const smuggled = findUndeclaredReference(provider, base, budget);
  if (smuggled !== undefined) {
    return {
      ok: false,
      error: contractError('ProviderCredentialInvalid', smuggled.path, 'credential', smuggled),
    };
  }

  return { ok: true, value: provider };
}

/**
 * Present one already-validated schema provider as its public document type.
 *
 * This is the single narrowing boundary in the parse route. `ProviderDocument`
 * brands the four canonical credential slots (`headers.authorization`,
 * `headers['x-api-key']`, `options.apikey`, `options.api_key`) as `SecretRef`,
 * while the Zod-inferred `SchemaProvider` types those maps plainly: the runtime
 * refusal is `validateProviderRecord` -> `checkProviderCredentials`, not the
 * schema shape, so the brand lives in the public type only and the Zod
 * constants stay byte-identical.
 */
function toProviderDocument(provider: SchemaProvider): ProviderDocument {
  // SAFETY: `validateProviderRecord` has already refused, with
  // `ProviderCredentialInvalid`/`LiteralCredential`, every non-`SecretRef` value
  // in a declared credential slot before any caller can reach this helper, and
  // it has also refused ref smuggling outside those slots. TypeScript cannot
  // carry that control-flow guarantee across the helper boundary, so this cast
  // records it. No other cast is needed: the record's non-slot fields and both
  // `Record` index signatures are unchanged, so the value flows into
  // `CatalogMaps.providerById` and `ResolvedConfig.provider` as-is.
  return provider as ProviderDocument;
}

/**
 * Refuse a `SecretRef`-shaped value in a header/option key that the schema has
 * not declared as a reference slot. Only fixed credential names ever appear in
 * a diagnostic; an arbitrary key is masked as `*`.
 */
function findUndeclaredReference(
  provider: SchemaProvider,
  base: SafePath,
  budget: SecurityBudget,
): SecurityDiagnostic | undefined {
  const declared = new Set(PROVIDER_SECRET_REFERENCE_SLOTS);
  for (const surface of ['headers', 'options'] as const) {
    const values = provider[surface];
    if (values === undefined) {
      continue;
    }
    for (const key of Object.getOwnPropertyNames(values)) {
      const value = values[key];
      if (!isSecretRef(value)) {
        continue;
      }
      if (declared.has(`${surface}.${key.toLowerCase()}`)) {
        continue;
      }
      return createDiagnostic(
        'UndeclaredReferenceSlot',
        appendSafePath(at(base, surface, budget), UNKNOWN_PATH_SEGMENT, budget.maxPathSegments),
        surface === 'headers' ? 'credential-header' : 'credential-option',
      );
    }
  }
  return undefined;
}

function validateModelRecord(
  model: ModelDocument,
  base: SafePath,
  budget: SecurityBudget,
): ContractResult<ModelDocument> {
  const seen = new Set<string>();
  for (const modality of model.input) {
    if (seen.has(modality)) {
      return {
        ok: false,
        error: contractError('InvalidDocument', at(base, 'input', budget), 'duplicate'),
      };
    }
    seen.add(modality);
  }
  if (model.maxOutputTokens > model.contextWindow) {
    return {
      ok: false,
      error: contractError('InvalidDocument', at(base, 'maxOutputTokens', budget), 'range'),
    };
  }
  return { ok: true, value: model };
}

/** Parse one provider entity record (no independent version). */
export function parseProviderDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<ProviderDocument> {
  const normalized = normalizeDocument(input, providerKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  const parsed = parseWith(
    providerSchema,
    normalized.value.value,
    providerKnownPaths,
    [],
    normalized.value.budget,
  );
  if (!parsed.ok) {
    return parsed;
  }
  const checked = validateProviderRecord(parsed.value, [], normalized.value.budget);
  if (!checked.ok) {
    return checked;
  }
  return { ok: true, value: toProviderDocument(checked.value) };
}

/** Parse one model entity record (no independent version). */
export function parseModelDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<ModelDocument> {
  const normalized = normalizeDocument(input, modelKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  const parsed = parseWith(
    modelSchema,
    normalized.value.value,
    modelKnownPaths,
    [],
    normalized.value.budget,
  );
  if (!parsed.ok) {
    return parsed;
  }
  return validateModelRecord(parsed.value, [], normalized.value.budget);
}

/** Parse one profile/use-case entity record (no independent version). */
export function parseProfileDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<ProfileDocument> {
  const normalized = normalizeDocument(input, profileKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  return parseWith(
    profileSchema,
    normalized.value.value,
    profileKnownPaths,
    [],
    normalized.value.budget,
  );
}

/** Parse one memory entity record (no independent version). */
export function parseMemoryDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<MemoryRecordDocument> {
  const normalized = normalizeDocument(input, memoryKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  return parseWith(
    memorySchema,
    normalized.value.value,
    memoryKnownPaths,
    [],
    normalized.value.budget,
  );
}

/**
 * Parse the portable `workspace.json` contract.
 *
 * `schemaVersion: 1` is validated directly. `schemaVersion: 0` follows the one
 * explicit pure upgrade (fresh value, missing/unknown trust becomes
 * `untrusted`, no LAN consent carried) and is then revalidated as v1. Numeric
 * versions newer than 1 fail `UnsupportedSchemaVersion`.
 */
export function parseWorkspaceDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<WorkspaceDocument> {
  const normalized = normalizeDocument(input, workspaceInputKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  const budget = normalized.value.budget;
  const version = readVersion(normalized.value.value);
  if (!version.ok) {
    return version;
  }

  const candidate =
    version.version === 1 ? normalized.value.value : upgradeV0Workspace(normalized.value.value);
  return parseWith(workspaceSchema, candidate, workspaceInputKnownPaths, [], budget);
}

/**
 * Parse one versioned config layer document over the closed v1 allowlist.
 * Unknown override groups (URL, consent, credentials, trust, scope grants,
 * provider records, execution permissions) are refused by the strict schema.
 */
export function parseConfigLayerDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<ConfigLayerDocument> {
  return parseConfigLayerAt(input, [], options);
}

function parseConfigLayerAt(
  input: unknown,
  base: SafePath,
  options: ParseOptions,
): ContractResult<ConfigLayerDocument> {
  const budget = resolveSecurityBudget(options.budget);
  const normalized = normalizeDocument(input, configLayerKnownPaths, { budget });
  if (!normalized.ok) {
    return { ok: false, error: prefixContractError(normalized.error, base, budget) };
  }
  const document = normalized.value.value;
  const version = readVersion(document);
  if (!version.ok) {
    return { ok: false, error: prefixContractError(version.error, base, budget) };
  }
  if (version.version !== 1) {
    return {
      ok: false,
      error: contractError(
        'UnsupportedSchemaVersion',
        at(base, 'schemaVersion', budget),
        'older-version',
      ),
    };
  }
  return parseWith(configLayerSchema, document, configLayerKnownPaths, base, budget);
}

/**
 * Parse the versioned config catalog and validate every provider before any
 * selection: structural authority/userinfo, declared credential slots and
 * duplicate provider IDs. Model records are then checked for duplicate
 * provider-qualified IDs and declared provider references.
 */
export function parseConfigCatalogDocument(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<ConfigCatalog> {
  const normalized = normalizeDocument(input, catalogKnownPaths, options);
  if (!normalized.ok) {
    return normalized;
  }
  const budget = normalized.value.budget;
  const version = readVersion(normalized.value.value);
  if (!version.ok) {
    return version;
  }
  if (version.version !== 1) {
    return {
      ok: false,
      error: contractError('UnsupportedSchemaVersion', ['schemaVersion'], 'older-version'),
    };
  }

  const parsed = parseWith(catalogSchema, normalized.value.value, catalogKnownPaths, [], budget);
  if (!parsed.ok) {
    return parsed;
  }
  const catalog = parsed.value;

  for (let index = 0; index < catalog.providers.length; index += 1) {
    const provider = catalog.providers[index];
    if (provider === undefined) {
      continue;
    }
    const checked = validateProviderRecord(provider, ['providers', index], budget);
    if (!checked.ok) {
      return checked;
    }
  }

  const providerIds = new Set<string>();
  for (let index = 0; index < catalog.providers.length; index += 1) {
    const provider = catalog.providers[index];
    if (provider === undefined) {
      continue;
    }
    if (providerIds.has(provider.id)) {
      return {
        ok: false,
        error: contractError('DuplicateProviderId', ['providers', index, 'id'], 'duplicate'),
      };
    }
    providerIds.add(provider.id);
  }

  const modelKeys = new Set<string>();
  for (let index = 0; index < catalog.models.length; index += 1) {
    const model = catalog.models[index];
    if (model === undefined) {
      continue;
    }
    const checked = validateModelRecord(model, ['models', index], budget);
    if (!checked.ok) {
      return checked;
    }
    const key = `${model.provider}\u0000${model.id}`;
    if (modelKeys.has(key)) {
      return {
        ok: false,
        error: contractError('DuplicateModelId', ['models', index, 'id'], 'duplicate'),
      };
    }
    modelKeys.add(key);
    if (!providerIds.has(model.provider)) {
      return {
        ok: false,
        error: contractError(
          'UnknownProviderId',
          ['models', index, 'provider'],
          'missing-reference',
        ),
      };
    }
  }

  return { ok: true, value: { ...catalog, providers: catalog.providers.map(toProviderDocument) } };
}
