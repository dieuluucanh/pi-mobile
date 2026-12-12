/**
 * F0 Step 7 capability matrix.
 *
 * One exhaustive protocol x modality table with pinned provenance and
 * application-limit budgets. The generated `docs/capability-matrix.md` is a
 * rendering of this data; there is no second table or evaluator.
 */
export {
  ANTHROPIC_MESSAGES_SOURCE,
  ANTHROPIC_SDK_SOURCE,
  CAPABILITY_MATRIX,
  CAPABILITY_MODALITIES,
  CAPABILITY_PROTOCOLS,
  MODEL_SUPPORT_LEVELS,
  OPENAI_OPENAPI_SOURCE,
  PROTOCOL_AFFORDANCES,
  PROTOCOL_SOURCES,
  type CapabilityBudget,
  type CapabilityCell,
  type CapabilityModality,
  type CapabilityProtocol,
  type DirectionCapability,
  type ModelSupportLevel,
  type ModalityCapability,
  type ProtocolAffordance,
  type ProtocolCapability,
  type ProtocolSource,
  type ProtocolSourceId,
} from './matrix.js';
