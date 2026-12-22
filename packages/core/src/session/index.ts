/**
 * F1 portable session payload surface.
 *
 * Wraps the single Pi v3 JSONL codec in `../pi` with deterministic session
 * identity and a bounded title. Pure and I/O-free.
 */
export {
  SESSION_TITLE_FALLBACK,
  SESSION_TITLE_MAX_LENGTH,
  SESSION_WORKSPACE_CWD_PREFIX,
  appendMessage,
  createSessionPayload,
  decodeSessionPayload,
  encodeSessionPayload,
  sessionTitle,
  type AppendMessageInput,
  type CreateSessionPayloadInput,
  type SessionPayload,
  type SessionTimestamp,
} from './payload.js';
