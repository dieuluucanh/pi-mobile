/**
 * F1 portable session payload surface.
 *
 * Wraps the single Pi v3 JSONL codec in `../pi` with deterministic session
 * identity and a bounded title. Pure and I/O-free.
 */
export {
  SESSION_ASSISTANT_CUSTOM_ID,
  SESSION_METADATA_HEADER_KEY,
  SESSION_TITLE_FALLBACK,
  SESSION_TITLE_MAX_LENGTH,
  SESSION_WORKSPACE_CWD_PREFIX,
  appendAssistantMessage,
  appendMessage,
  appendModelChange,
  appendModelChoiceChanges,
  appendThinkingLevelChange,
  createSessionPayload,
  decodeSessionPayload,
  encodeSessionPayload,
  piThinkingLevelFor,
  readSessionMetadata,
  sessionAssistantIdentity,
  sessionAssistantLabel,
  sessionAssistantLabelForIdentity,
  sessionChoiceFromPayload,
  sessionContextEntryIds,
  sessionModelSelection,
  sessionSystemPrompt,
  sessionTitle,
  type AppendAssistantMessageInput,
  type AppendMessageInput,
  type AppendModelChangeInput,
  type AppendThinkingLevelChangeInput,
  type AssistantMessageModel,
  type AssistantMessageUsage,
  type CreateSessionPayloadInput,
  type SessionDocumentSource,
  type SessionModelSelection,
  type SessionPayload,
  type SessionTimestamp,
  type SessionTitleSource,
} from './payload.js';
