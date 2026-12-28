/**
 * F1 use-case surface: the built-in catalog, its resolver and the chat
 * prompt snapshot.
 *
 * Pure and I/O-free; profiles are validated through the contract parser and
 * prompts through the F0 configuration precedence.
 */
export {
  BUILT_IN_USE_CASES,
  USE_CASE_IDS,
  USE_CASE_REFUSAL_CODE,
  resolveUseCase,
  type ResolveUseCaseResult,
  type UseCase,
  type UseCaseId,
  type UseCaseRefusal,
} from './catalog.js';
export {
  CHAT_ACTIVE_LABEL_CUSTOM,
  UNCONFIGURED_PROVIDER_CATALOG,
  WORKSPACE_DATA_BEGIN,
  WORKSPACE_DATA_END,
  WORKSPACE_DATA_NOTICE,
  createChatSession,
  type ChatSession,
  type CreateChatSessionInput,
} from './session.js';
