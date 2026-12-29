/**
 * F0 contract and configuration precedence surface.
 *
 * Raw Zod schemas stay internal to this directory. The public API is the
 * inferred types, fixed version/enum constants and the normalized typed
 * `parse*`/`resolveConfig` entry points. See `README.md` for scope, the v0
 * upgrade, memory record mapping and portable projection ownership.
 */
export {
  formatContractError,
  type ContractError,
  type ContractErrorCode,
  type ContractErrorDetail,
  type ContractResult,
} from './errors.js';

// `readProviderAuthority` is deliberately package-internal: Step 6 imports it
// through this directory (`./authority.js` or `../contracts/authority.js`),
// not through the root `@pi-mobile/core` API.
export {
  CAPABILITY_EVIDENCE_SOURCES,
  CAPABILITY_EVIDENCE_VERSION,
  CAPABILITY_NAMES,
  DEFAULT_PROJECT_NAME,
  INPUT_MODALITIES,
  MEMORY_PROVENANCE_SOURCES,
  MEMORY_SCOPES,
  MODEL_SOURCES,
  MODEL_WIRE_ID_MAX_LENGTH,
  PRODUCT_SCHEMA_VERSION,
  PROVIDER_PROTOCOLS,
  PROVIDER_SECRET_REFERENCE_SLOTS,
  SESSION_METADATA_VERSION,
  THINKING_LEVELS,
  WORKSPACE_SOURCE_KINDS,
  WORKSPACE_TRUST_VALUES,
  type CapabilityEvidenceEntry,
  type CapabilityEvidenceSource,
  type CapabilityName,
  type ConfigCatalog,
  type ConfigLayerDocument,
  type InputModality,
  type MemoryProvenanceSource,
  type MemoryRecordDocument,
  type MemoryScope,
  type MemoryScopeRef,
  type ModelDocument,
  type ModelReference,
  type ModelSource,
  type PreprocessingPolicyData,
  type ProfileDocument,
  type ProjectDefaults,
  type ProjectDocument,
  type ProviderDocument,
  type ProviderProtocol,
  type SessionAssistantIdentity,
  type SessionIndexEntry,
  type SessionMetadata,
  type ThinkingConfig,
  type ThinkingLevel,
  type ToolPolicyData,
  type WorkspaceDocument,
  type WorkspaceSource,
  type WorkspaceSourceKind,
  type WorkspaceTrust,
} from './schema.js';

export {
  parseConfigCatalogDocument,
  parseConfigLayerDocument,
  parseMemoryDocument,
  parseModelDocument,
  parseProfileDocument,
  parseProviderDocument,
  parseSessionMetadataDocument,
  parseWorkspaceDocument,
  type ParseOptions,
} from './parse.js';

export {
  resolveConfig,
  type ResolveConfigInput,
  type ResolvedConfig,
  type ResolvedFallback,
} from './config.js';
