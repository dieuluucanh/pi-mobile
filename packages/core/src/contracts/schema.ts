import { z } from 'zod';

import type { KnownPathTree } from '../security/own-data.js';
import { ARRAY_ELEMENT_SCHEMA_KEY } from '../security/own-data.js';
import { isSecretRef, type SecretRef } from '../security/secret-ref.js';

/**
 * The single contract schema authority.
 *
 * Product `schemaVersion` is `2`, independent of any Pi release, database
 * schema or package version. Versioned documents are the workspace, the
 * config layer and the config catalog; provider/model/profile/memory records
 * are entities embedded in those documents and therefore carry no independent
 * version. A standalone persisted copy must be wrapped by a versioned document
 * owned by F1/F5.
 *
 * Raw Zod schemas are intentionally internal. `contracts/index.ts` publishes
 * only the inferred types, fixed constants and the typed `parse*`/`resolveConfig`
 * entry points, so callers cannot depend on a Zod version, issue shape or
 * partial parse.
 */

export const PRODUCT_SCHEMA_VERSION = 2 as const;

/** Display name of the one default project created for a legacy workspace. */
export const DEFAULT_PROJECT_NAME = 'My chats' as const;

/**
 * Version of the product-owned session metadata embedded in the Pi session
 * header. Independent of the Pi header version (`3`) and of the workspace
 * product schema version.
 */
export const SESSION_METADATA_VERSION = 1 as const;

export const MEMORY_SCOPES = ['off', 'workspace', 'global'] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export const WORKSPACE_TRUST_VALUES = ['untrusted', 'trusted'] as const;
export type WorkspaceTrust = (typeof WORKSPACE_TRUST_VALUES)[number];

export const PROVIDER_PROTOCOLS = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
] as const;
export type ProviderProtocol = (typeof PROVIDER_PROTOCOLS)[number];

/** Fixed modality order used by the model contract. */
export const INPUT_MODALITIES = ['text', 'image', 'audio', 'video', 'file'] as const;
export type InputModality = (typeof INPUT_MODALITIES)[number];

export const MODEL_SOURCES = ['declared', 'probed', 'user'] as const;
export type ModelSource = (typeof MODEL_SOURCES)[number];

/**
 * Service-reported wire model identifiers are kept separate from the safe
 * internal model id used for catalog keys and filenames. Wire ids may contain
 * `vendor/model` forms and other printable characters, are bounded to 200
 * characters and never contain control characters or whitespace.
 */
export const MODEL_WIRE_ID_MAX_LENGTH = 200 as const;
const WIRE_MODEL_ID_PATTERN = new RegExp(`^[\\x21-\\x7E]{1,${MODEL_WIRE_ID_MAX_LENGTH}}$`);

/** Capabilities tracking stores evidence for, per protocol/endpoint/model/version. */
export const CAPABILITY_NAMES = ['contextWindow', 'maxOutputTokens', 'input', 'thinking'] as const;
export type CapabilityName = (typeof CAPABILITY_NAMES)[number];

/** Honest capability evidence labels (ADR 0008 item 7). */
export const CAPABILITY_EVIDENCE_SOURCES = ['declared', 'probed', 'user', 'unknown'] as const;
export type CapabilityEvidenceSource = (typeof CAPABILITY_EVIDENCE_SOURCES)[number];

/** Closed evidence-record version; a newer value is refused by the schema. */
export const CAPABILITY_EVIDENCE_VERSION = 1 as const;
export const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high'] as const;
/**
 * Thinking level ids include the four canonical product levels plus bounded
 * provider-native choice ids (for example `xhigh`, `max`, `none`). The closed
 * schema validates the bounded token shape so legacy documents stay readable
 * while provider-native choices need no open string field.
 */
export const THINKING_LEVEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
export const thinkingLevelSchema = z.string().regex(THINKING_LEVEL_PATTERN);
export type ThinkingLevel = string;

export const WORKSPACE_SOURCE_KINDS = ['pi-folder', 'git', 'manual'] as const;
export type WorkspaceSourceKind = (typeof WORKSPACE_SOURCE_KINDS)[number];

export const MEMORY_PROVENANCE_SOURCES = ['user', 'assistant', 'import', 'system'] as const;
export type MemoryProvenanceSource = (typeof MEMORY_PROVENANCE_SOURCES)[number];

/**
 * Provider-relative credential slots that may hold a `SecretRef`.
 *
 * Every other credential-bearing header/option/field is refused by Step 2's
 * structural credential policy; a valid reference in a sibling slot never
 * exempts another credential.
 */
export const PROVIDER_SECRET_REFERENCE_SLOTS: readonly string[] = Object.freeze([
  'headers.authorization',
  'headers.x-api-key',
  'options.apikey',
  'options.api_key',
  'credentials.apikey',
  'credentials.api_key',
]);

/** Bounded identifier used for provider/model/profile/use-case IDs and tags. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Bounded record key that is safe as one path segment or file stem. */
const RECORD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const idSchema = z.string().regex(ID_PATTERN);
const wireModelIdSchema = z.string().regex(WIRE_MODEL_ID_PATTERN);
const recordIdSchema = z.string().regex(RECORD_ID_PATTERN);
const uuidSchema = z.string().regex(UUID_PATTERN);
const isoTimestampSchema = z.iso.datetime();

const inertScalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
type InertScalar = string | number | boolean | null;
const inertScalarMapSchema = z.record(z.string(), inertScalarSchema);

/**
 * Schema-declared branded reference slot. A valid `SecretRef` shape is not a
 * vault ownership check (F1 owns issuance), but it is the only value the
 * schema accepts in a declared credential reference slot.
 */
const secretRefSchema = z.string().refine((value): value is SecretRef => isSecretRef(value), {
  message: 'invalid secret reference',
});

export const modelReferenceSchema = z.strictObject({
  provider: idSchema,
  model: idSchema,
});
export type ModelReference = z.infer<typeof modelReferenceSchema>;

/**
 * Thinking overrides are merged field-by-field. `enabled: false` is an
 * explicit value, not an omission; `level` may inherit independently.
 */
export const thinkingSchema = z.strictObject({
  enabled: z.boolean().optional(),
  level: thinkingLevelSchema.optional(),
});
export type ThinkingConfig = z.infer<typeof thinkingSchema>;

/**
 * Tool policy carried as data only. Resolved config always reports
 * `execution: false`; F4 and any opt-in audited action own behavior.
 */
export const toolPolicySchema = z.strictObject({
  enabled: z.boolean().default(false),
});
export type ToolPolicyData = z.infer<typeof toolPolicySchema>;

/** Preprocessing policy carried as data only; execution is never granted in v1. */
export const preprocessingPolicySchema = z.strictObject({
  enabled: z.boolean().default(false),
  label: z.string().nullable().default(null),
});
export type PreprocessingPolicyData = z.infer<typeof preprocessingPolicySchema>;

export const providerSchema = z.strictObject({
  id: idSchema,
  name: z.string().min(1),
  baseUrl: z.string().min(1),
  api: z.enum(PROVIDER_PROTOCOLS),
  headers: z.record(z.string(), z.string()).optional(),
  options: z.record(z.string(), inertScalarSchema).optional(),
  /**
   * Dedicated, schema-declared branded reference slots. Ordinary strings are
   * refused here, so a literal credential cannot masquerade as a reference.
   */
  credentials: z
    .strictObject({
      apiKey: secretRefSchema.optional(),
      api_key: secretRefSchema.optional(),
    })
    .optional(),
  /**
   * Data carried with the provider record. It is not a consent decision here:
   * Step 6 pairs the effective provider's own URL and this flag and classifies
   * them together. A config override can never change it.
   */
  allowLanHttp: z.boolean().default(false),
});
/** The schema-inferred provider record, internal to the contracts directory. */
export type SchemaProvider = z.infer<typeof providerSchema>;

/**
 * Branded public shapes for the four provider-relative credential slots that
 * `parse.ts` enforces at runtime.
 *
 * The Zod constants stay plain (`z.record(...)`): the runtime refusal is
 * `validateProviderRecord` -> `checkProviderCredentials`, not the schema
 * shape. These aliases are the *public type* of that same guarantee, so a
 * successfully parsed provider document from either parse entry point types
 * `headers.authorization`, `headers['x-api-key']`, `options.apikey` and
 * `options.api_key` as `SecretRef`.
 *
 * Runtime matching is case-insensitive (`checkProviderCredentials` lowercases
 * the key), while these aliases name only the canonical spellings. A case
 * variant such as `options.apiKey` is runtime-enforced but plain-typed: it
 * falls back to the `Record` index signature below.
 */
export type ProviderHeaderSlots = {
  authorization?: SecretRef;
  'x-api-key'?: SecretRef;
} & Record<string, string>;

export type ProviderOptionSlots = {
  apikey?: SecretRef;
  api_key?: SecretRef;
} & Record<string, InertScalar>;

/**
 * Public provider record type.
 *
 * `parseProviderDocument` and `parseConfigCatalogDocument` return this type:
 * the schema-inferred record with the branded slot shapes above substituted
 * for the plain `headers`/`options` maps. Shape validation of a `SecretRef` is
 * not vault ownership; F1 still owns issuance and ownership checks at each
 * slot.
 */
export type ProviderDocument = Omit<SchemaProvider, 'headers' | 'options'> & {
  headers?: ProviderHeaderSlots;
  options?: ProviderOptionSlots;
};

const capabilityEvidenceValueSchema = z.union([
  z.number().int().positive(),
  z.array(z.enum(INPUT_MODALITIES)).min(1),
  z.record(z.string(), z.string()),
]);

/**
 * One capability fact qualified by its protocol, canonical endpoint, exact
 * service wire model id and evidence version. `unknown` entries carry no
 * value, so an unknown limit is never confused with the app's conservative
 * request budget.
 */
export const capabilityEvidenceSchema = z.strictObject({
  capability: z.enum(CAPABILITY_NAMES),
  source: z.enum(CAPABILITY_EVIDENCE_SOURCES),
  protocol: z.enum(PROVIDER_PROTOCOLS),
  endpoint: z.string().min(1),
  model: wireModelIdSchema,
  version: z.literal(CAPABILITY_EVIDENCE_VERSION),
  value: capabilityEvidenceValueSchema.optional(),
});
export type CapabilityEvidenceEntry = z.infer<typeof capabilityEvidenceSchema>;

export const modelSchema = z.strictObject({
  id: idSchema,
  provider: idSchema,
  name: z.string().min(1).optional(),
  input: z.array(z.enum(INPUT_MODALITIES)).min(1),
  contextWindow: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
  thinking: z.record(z.string(), z.string()).optional(),
  cost: z
    .strictObject({
      inputPerMTok: z.number().nonnegative().optional(),
      outputPerMTok: z.number().nonnegative().optional(),
    })
    .optional(),
  source: z.enum(MODEL_SOURCES),
  /** Exact service-reported model id when it differs from the safe internal id. */
  wireId: wireModelIdSchema.optional(),
  /** Capability evidence; absent means unknown legacy records. */
  capabilityEvidence: z.array(capabilityEvidenceSchema).max(64).optional(),
});
export type ModelDocument = z.infer<typeof modelSchema>;

export const profileSchema = z.strictObject({
  profile_id: idSchema,
  name: z.string().min(1),
  model: modelReferenceSchema.nullable().default(null),
  fallbackModels: z.array(modelReferenceSchema).default(() => []),
  systemPrompt: z.string().nullable().default(null),
  memory: z.enum(MEMORY_SCOPES).default('off'),
  tools: toolPolicySchema.default(() => ({ enabled: false })),
  preprocessing: preprocessingPolicySchema.default(() => ({ enabled: false, label: null })),
});
export type ProfileDocument = z.infer<typeof profileSchema>;

export const memoryScopeRefSchema = z.union([
  z.strictObject({ kind: z.literal('workspace'), workspaceId: uuidSchema }),
  z.strictObject({ kind: z.literal('global') }),
]);
export type MemoryScopeRef = z.infer<typeof memoryScopeRefSchema>;

/**
 * Memory record contract. F3 owns the Markdown codec and retention behavior.
 *
 * Record mapping (see `contracts/README.md`): the encrypted logical record is
 * `memory/<id>.md`; `id` is this record's file-stem key and never contains a
 * slash, backslash or dot. Frontmatter carries the scalar/enum/list fields
 * (`id`, `kind`, `scope`, `title`, `provenance`, `tags`, `confidence`,
 * `pinned`, `extensions`); the Markdown body is `body` verbatim.
 */
export const memorySchema = z.strictObject({
  id: recordIdSchema,
  kind: idSchema,
  scope: memoryScopeRefSchema,
  title: z.string().min(1),
  body: z.string(),
  provenance: z.strictObject({
    source: z.enum(MEMORY_PROVENANCE_SOURCES),
    sessionId: recordIdSchema.nullable().optional(),
    createdAt: isoTimestampSchema,
  }),
  tags: z.array(z.string().min(1)),
  confidence: z.number().min(0).max(1),
  pinned: z.boolean(),
  /** Flat inert metadata only; F3/F5 own any interpretation. */
  extensions: inertScalarMapSchema.optional(),
});
export type MemoryRecordDocument = z.infer<typeof memorySchema>;

export const sessionIndexEntrySchema = z.strictObject({
  id: recordIdSchema,
  title: z.string(),
  updatedAt: isoTimestampSchema,
  archived: z.boolean().default(false),
  /** Exactly one project membership inside this workspace. */
  projectId: uuidSchema,
  /** Canonical last-used provider location key, for destination-change confirmation. */
  lastDestination: z.string().min(1).max(2048).optional(),
});
export type SessionIndexEntry = z.infer<typeof sessionIndexEntrySchema>;

/**
 * Project defaults overlay inside the workspace configuration layer. The
 * closed allowlist carries no provider record, base URL, LAN consent,
 * credential reference, trust or execution permission, so a project default
 * can narrow workspace behaviour but never widen authority.
 */
export const projectDefaultsSchema = z.strictObject({
  provider: idSchema.nullable().optional(),
  model: modelReferenceSchema.nullable().optional(),
  profile: idSchema.nullable().optional(),
  thinking: thinkingSchema.optional(),
  useCase: idSchema.nullable().optional(),
  fallbackModels: z.array(modelReferenceSchema).optional(),
  systemPrompt: z.string().optional(),
  memory: z.enum(MEMORY_SCOPES).optional(),
  tools: toolPolicySchema.optional(),
  preprocessing: preprocessingPolicySchema.optional(),
});
export type ProjectDefaults = z.infer<typeof projectDefaultsSchema>;

/** One project inside a Workspace: stable opaque UUID, renameable name, archive and defaults. */
export const projectSchema = z.strictObject({
  id: uuidSchema,
  name: z.string().min(1),
  archived: z.boolean().default(false),
  instructions: z
    .strictObject({
      agentsMd: z.string().nullable().default(null),
      notes: z.string().nullable().default(null),
    })
    .default(() => ({ agentsMd: null, notes: null })),
  defaults: projectDefaultsSchema.optional(),
});
export type ProjectDocument = z.infer<typeof projectSchema>;

/** Bounded Pi entry id stored in trusted local context provenance. */
const sessionEntryIdSchema = z.string().min(1).max(256);

/** Active assistant/profile identity and version captured with the prompt. */
export const sessionAssistantIdentitySchema = z.strictObject({
  id: idSchema,
  version: z.number().int().positive(),
});
export type SessionAssistantIdentity = z.infer<typeof sessionAssistantIdentitySchema>;

/**
 * Product-owned session metadata stored under the Pi header's `piMobile`
 * extension field. `contextEntryIds` are trusted local ids for injected
 * context entries, kept separate from user-authored entries; `assistant`
 * records the active profile identity and version so labels never depend on
 * matching current prompt text. Legacy payloads have no such field and remain
 * readable through the frozen legacy resolver.
 */
export const sessionMetadataSchema = z.strictObject({
  schemaVersion: z.literal(SESSION_METADATA_VERSION),
  contextEntryIds: z.array(sessionEntryIdSchema),
  assistant: sessionAssistantIdentitySchema,
});
export type SessionMetadata = z.infer<typeof sessionMetadataSchema>;

export const workspaceSourceSchema = z.strictObject({
  kind: z.enum(WORKSPACE_SOURCE_KINDS),
  location: z.string().min(1),
});
export type WorkspaceSource = z.infer<typeof workspaceSourceSchema>;

/**
 * Portable workspace manifest (`workspace.json`).
 *
 * The override-shaped fields are the workspace layer in config resolution:
 * omit to inherit, `null` clears a reference, `""` clears the prompt, and an
 * explicit fallback array replaces the lower layer. `memoryScope` is the
 * validated scope **ceiling only**; the optional `memory` leaf is the
 * workspace's own memory request (omitted inherits, `off` clears). `trust` and
 * `policy` are workspace metadata: `trust` defaults to `untrusted`,
 * `policy.allowGlobalMemory` grants nothing, and neither grants credentials,
 * network, tool or preprocessing authority.
 */
export const workspaceSchema = z.strictObject({
  schemaVersion: z.literal(PRODUCT_SCHEMA_VERSION),
  workspace_id: uuidSchema,
  name: z.string().min(1),
  icon: z.string().nullable().default(null),
  source: workspaceSourceSchema.nullable().default(null),
  provider: idSchema.nullable().optional(),
  model: modelReferenceSchema.nullable().optional(),
  profile: idSchema.nullable().optional(),
  thinking: thinkingSchema.optional(),
  useCase: idSchema.nullable().optional(),
  fallbackModels: z.array(modelReferenceSchema).optional(),
  systemPrompt: z.string().optional(),
  instructions: z
    .strictObject({
      agentsMd: z.string().nullable().default(null),
      notes: z.string().nullable().default(null),
    })
    .default(() => ({ agentsMd: null, notes: null })),
  memoryScope: z.enum(MEMORY_SCOPES).default('off'),
  memory: z.enum(MEMORY_SCOPES).optional(),
  /** Project list inside this workspace. At least one project always exists. */
  projects: z.array(projectSchema).min(1),
  defaultProjectId: uuidSchema,
  lastActiveProjectId: uuidSchema,
  sessionIndex: z.array(sessionIndexEntrySchema).default(() => []),
  trust: z.enum(WORKSPACE_TRUST_VALUES).default('untrusted'),
  policy: z
    .strictObject({
      allowGlobalMemory: z.boolean().default(false),
      tools: toolPolicySchema.nullable().default(null),
      preprocessing: preprocessingPolicySchema.nullable().default(null),
    })
    .default(() => ({ allowGlobalMemory: false, tools: null, preprocessing: null })),
});
export type WorkspaceDocument = z.infer<typeof workspaceSchema>;

/**
 * Closed v1 override allowlist for global/workspace/use-case/session layers.
 *
 * Whole provider records, `baseUrl`, `allowLanHttp`, credential
 * refs/headers/options, trust, workspace scope grants and tool/preprocessing
 * execution are deliberately absent: strict objects refuse them.
 */
export const configLayerSchema = z.strictObject({
  schemaVersion: z.literal(PRODUCT_SCHEMA_VERSION),
  provider: idSchema.nullable().optional(),
  model: modelReferenceSchema.nullable().optional(),
  profile: idSchema.nullable().optional(),
  thinking: thinkingSchema.optional(),
  useCase: idSchema.nullable().optional(),
  fallbackModels: z.array(modelReferenceSchema).optional(),
  systemPrompt: z.string().optional(),
  memory: z.enum(MEMORY_SCOPES).optional(),
  tools: toolPolicySchema.optional(),
  preprocessing: preprocessingPolicySchema.optional(),
});
export type ConfigLayerDocument = z.infer<typeof configLayerSchema>;

export const catalogSchema = z.strictObject({
  schemaVersion: z.literal(PRODUCT_SCHEMA_VERSION),
  providers: z.array(providerSchema),
  models: z.array(modelSchema),
});
type SchemaCatalog = z.infer<typeof catalogSchema>;

/**
 * Public config catalog type: every catalog provider entry keeps the branded
 * `ProviderDocument` slots, so resolving a provider out of the catalog cannot
 * erase the credential-slot brand.
 */
export type ConfigCatalog = Omit<SchemaCatalog, 'providers'> & {
  providers: ProviderDocument[];
};

/* ------------------------------------------------------------------------- */
/* Trusted schema-location trees for Step 2 own-data diagnostics.             */
/* A `true` leaf means descendants are not declared and are masked as `*`.    */
/* ------------------------------------------------------------------------- */

export const providerKnownPaths: KnownPathTree = {
  id: true,
  name: true,
  baseUrl: true,
  api: true,
  headers: true,
  options: true,
  credentials: { apiKey: true, api_key: true },
  allowLanHttp: true,
};

export const modelKnownPaths: KnownPathTree = {
  id: true,
  provider: true,
  name: true,
  input: { [ARRAY_ELEMENT_SCHEMA_KEY]: true },
  contextWindow: true,
  maxOutputTokens: true,
  thinking: true,
  cost: { inputPerMTok: true, outputPerMTok: true },
  source: true,
  wireId: true,
  capabilityEvidence: {
    [ARRAY_ELEMENT_SCHEMA_KEY]: {
      capability: true,
      source: true,
      protocol: true,
      endpoint: true,
      model: true,
      version: true,
      value: true,
    },
  },
};

export const modelReferenceKnownPaths: KnownPathTree = { provider: true, model: true };

export const profileKnownPaths: KnownPathTree = {
  profile_id: true,
  name: true,
  model: modelReferenceKnownPaths,
  fallbackModels: { [ARRAY_ELEMENT_SCHEMA_KEY]: modelReferenceKnownPaths },
  systemPrompt: true,
  memory: true,
  tools: { enabled: true },
  preprocessing: { enabled: true, label: true },
};

export const memoryKnownPaths: KnownPathTree = {
  id: true,
  kind: true,
  scope: { kind: true, workspaceId: true },
  title: true,
  body: true,
  provenance: { source: true, sessionId: true, createdAt: true },
  tags: { [ARRAY_ELEMENT_SCHEMA_KEY]: true },
  confidence: true,
  pinned: true,
  extensions: true,
};

const configLayerValueKnownPaths: KnownPathTree = {
  schemaVersion: true,
  provider: true,
  model: modelReferenceKnownPaths,
  profile: true,
  thinking: { enabled: true, level: true },
  useCase: true,
  fallbackModels: { [ARRAY_ELEMENT_SCHEMA_KEY]: modelReferenceKnownPaths },
  systemPrompt: true,
  memory: true,
  tools: { enabled: true },
  preprocessing: { enabled: true, label: true },
};

/**
 * Workspace input tree also declares the historical v0-only keys so a v0
 * document can be normalized before version dispatch. The v1 schema (strict)
 * still refuses those keys after a v0 upgrade is not applied.
 */
export const projectDefaultsKnownPaths: KnownPathTree = {
  provider: true,
  model: modelReferenceKnownPaths,
  profile: true,
  thinking: { enabled: true, level: true },
  useCase: true,
  fallbackModels: { [ARRAY_ELEMENT_SCHEMA_KEY]: modelReferenceKnownPaths },
  systemPrompt: true,
  memory: true,
  tools: { enabled: true },
  preprocessing: { enabled: true, label: true },
};

export const projectKnownPaths: KnownPathTree = {
  id: true,
  name: true,
  archived: true,
  instructions: { agentsMd: true, notes: true },
  defaults: projectDefaultsKnownPaths,
};

export const workspaceInputKnownPaths: KnownPathTree = {
  ...configLayerValueKnownPaths,
  workspace_id: true,
  name: true,
  icon: true,
  source: { kind: true, location: true },
  instructions: { agentsMd: true, notes: true },
  memoryScope: true,
  projects: { [ARRAY_ELEMENT_SCHEMA_KEY]: projectKnownPaths },
  defaultProjectId: true,
  lastActiveProjectId: true,
  sessionIndex: {
    [ARRAY_ELEMENT_SCHEMA_KEY]: {
      id: true,
      title: true,
      updatedAt: true,
      archived: true,
      projectId: true,
      lastDestination: true,
    },
  },
  trust: true,
  policy: {
    allowGlobalMemory: true,
    tools: { enabled: true },
    preprocessing: { enabled: true, label: true },
  },
  // v0-only locations (upgrade inputs are normalized, then upgraded).
  allowLanHttp: true,
  defaults: true,
};

export const catalogKnownPaths: KnownPathTree = {
  schemaVersion: true,
  providers: { [ARRAY_ELEMENT_SCHEMA_KEY]: providerKnownPaths },
  models: { [ARRAY_ELEMENT_SCHEMA_KEY]: modelKnownPaths },
};

export const configLayerKnownPaths: KnownPathTree = configLayerValueKnownPaths;

export const sessionMetadataKnownPaths: KnownPathTree = {
  schemaVersion: true,
  contextEntryIds: { [ARRAY_ELEMENT_SCHEMA_KEY]: true },
  assistant: { id: true, version: true },
};
