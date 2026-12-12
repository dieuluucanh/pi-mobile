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
  INPUT_MODALITIES,
  MEMORY_PROVENANCE_SOURCES,
  MEMORY_SCOPES,
  MODEL_SOURCES,
  PRODUCT_SCHEMA_VERSION,
  PROVIDER_PROTOCOLS,
  PROVIDER_SECRET_REFERENCE_SLOTS,
  THINKING_LEVELS,
  WORKSPACE_SOURCE_KINDS,
  WORKSPACE_TRUST_VALUES,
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
  type ProviderDocument,
  type ProviderProtocol,
  type SessionIndexEntry,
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
  parseWorkspaceDocument,
  type ParseOptions,
} from './parse.js';

export {
  resolveConfig,
  type ResolveConfigInput,
  type ResolvedConfig,
  type ResolvedFallback,
} from './config.js';
