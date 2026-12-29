/**
 * Pure composer attachment tray state (plan step 19).
 *
 * The reducer holds only safe metadata and lifecycle state. It has no network
 * dependency and never transmits anything: selection, validation, preview and
 * removal are local state transitions only. Stale validation results are
 * discarded through an explicit epoch, and incognito is a flag the shells check
 * before any durable call.
 */
import { attachmentStateScope, canTransitionAttachment } from './lifecycle.js';
import type {
  AttachmentFormat,
  AttachmentMetadataRemoval,
  AttachmentRejectionCode,
  AttachmentState,
  AttachmentStateScope,
  ValidatedAttachmentDescriptor,
} from './types.js';

export interface AttachmentTrayEntry {
  readonly attachmentId: string;
  readonly filename: string;
  readonly format: AttachmentFormat | null;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly state: AttachmentState;
  readonly scope: AttachmentStateScope;
  readonly included: boolean;
  readonly metadataRemoval: AttachmentMetadataRemoval;
  readonly rejectionCode: AttachmentRejectionCode | null;
  /** Passive preview description only; no active content or remote URL. */
  readonly previewKind: 'image' | 'file' | null;
}

export interface AttachmentTrayState {
  readonly entries: readonly AttachmentTrayEntry[];
  readonly destination: string | null;
  readonly incognito: boolean;
  readonly epoch: number;
}

export interface AttachmentTraySelectedInput {
  readonly attachmentId: string;
  readonly filename: string;
  readonly declaredMimeType: string;
  readonly sizeHint?: number;
}

export type AttachmentTrayAction =
  | { readonly type: 'set-destination'; readonly destination: string | null }
  | { readonly type: 'select'; readonly items: readonly AttachmentTraySelectedInput[] }
  | { readonly type: 'mark-validating'; readonly attachmentIds: readonly string[] }
  | {
      readonly type: 'validation-result';
      readonly epoch: number;
      readonly accepted: readonly ValidatedAttachmentDescriptor[];
      readonly rejected: readonly {
        readonly attachmentId: string;
        readonly filename: string;
        readonly code: AttachmentRejectionCode;
        /** Optional validated metadata when the bytes were valid but route budgets failed. */
        readonly format?: AttachmentFormat | null;
        readonly mimeType?: string;
        readonly byteLength?: number;
        readonly metadataRemoval?: AttachmentMetadataRemoval;
        readonly previewKind?: 'image' | 'file' | null;
      }[];
    }
  | { readonly type: 'set-included'; readonly attachmentId: string; readonly included: boolean }
  | { readonly type: 'remove'; readonly attachmentId: string }
  | { readonly type: 'mark-sent'; readonly attachmentIds: readonly string[] }
  | { readonly type: 'retain'; readonly attachmentIds: readonly string[] }
  | { readonly type: 'clear-draft' }
  | { readonly type: 'discard' }
  | { readonly type: 'invalidate-epoch' }
  | {
      readonly type: 'recheck';
      readonly updates: readonly {
        readonly attachmentId: string;
        readonly code: AttachmentRejectionCode | null;
      }[];
    };

export function createAttachmentTrayState(
  init: { readonly destination?: string | null; readonly incognito?: boolean } = {},
): AttachmentTrayState {
  return Object.freeze({
    entries: Object.freeze([]),
    destination: init.destination ?? null,
    incognito: init.incognito ?? false,
    epoch: 0,
  });
}

function freezeEntry(entry: AttachmentTrayEntry): AttachmentTrayEntry {
  return Object.freeze({ ...entry, scope: attachmentStateScope(entry.state) });
}

function ensureEpoch(state: AttachmentTrayState, epoch: number): boolean {
  return state.epoch === epoch;
}

/**
 * Apply one tray action without side effects. Any transition that is illegal
 * in the lifecycle returns the previous state unchanged.
 */
export function attachmentTrayReducer(
  state: AttachmentTrayState,
  action: AttachmentTrayAction,
): AttachmentTrayState {
  switch (action.type) {
    case 'set-destination':
      return Object.freeze({ ...state, destination: action.destination });
    case 'select': {
      if (action.items.length === 0) {
        return state;
      }
      const existingIds = new Set(state.entries.map((entry) => entry.attachmentId));
      const added: AttachmentTrayEntry[] = [];
      for (const item of action.items) {
        if (existingIds.has(item.attachmentId)) {
          continue;
        }
        existingIds.add(item.attachmentId);
        added.push(
          freezeEntry({
            attachmentId: item.attachmentId,
            filename: item.filename,
            format: null,
            mimeType: item.declaredMimeType,
            byteLength: item.sizeHint ?? 0,
            state: 'selected',
            scope: 'draft',
            included: true,
            metadataRemoval: 'not-removed',
            rejectionCode: null,
            previewKind: null,
          }),
        );
      }
      if (added.length === 0) {
        return state;
      }
      return Object.freeze({
        ...state,
        epoch: state.epoch + 1,
        entries: Object.freeze([...state.entries, ...added]),
      });
    }
    case 'mark-validating': {
      const ids = new Set(action.attachmentIds);
      return Object.freeze({
        ...state,
        entries: Object.freeze(
          state.entries.map((entry) =>
            ids.has(entry.attachmentId) && canTransitionAttachment(entry.state, 'validating')
              ? freezeEntry({ ...entry, state: 'validating' })
              : entry,
          ),
        ),
      });
    }
    case 'validation-result': {
      if (!ensureEpoch(state, action.epoch)) {
        return state;
      }
      const acceptedById = new Map(
        action.accepted.map((descriptor) => [descriptor.attachmentId, descriptor]),
      );
      const rejectedById = new Map(
        action.rejected.map((rejection) => [rejection.attachmentId, rejection]),
      );
      const entries = state.entries.map((entry) => {
        const accepted = acceptedById.get(entry.attachmentId);
        if (accepted !== undefined) {
          const next = canTransitionAttachment('selected', 'validating')
            ? canTransitionAttachment('validating', 'ready')
              ? 'ready'
              : null
            : null;
          if (next === null) {
            return entry;
          }
          return freezeEntry({
            ...entry,
            filename: accepted.filename,
            format: accepted.format,
            mimeType: accepted.mimeType,
            byteLength: accepted.byteLength,
            state: 'ready',
            scope: 'draft',
            metadataRemoval: accepted.metadataRemoval,
            rejectionCode: null,
            previewKind: accepted.format === 'jpeg' ? 'image' : 'file',
          });
        }
        const rejected = rejectedById.get(entry.attachmentId);
        if (rejected !== undefined) {
          return freezeEntry({
            ...entry,
            filename: rejected.filename || entry.filename,
            format: rejected.format === undefined ? entry.format : rejected.format,
            mimeType: rejected.mimeType ?? entry.mimeType,
            byteLength: rejected.byteLength ?? entry.byteLength,
            metadataRemoval: rejected.metadataRemoval ?? entry.metadataRemoval,
            previewKind:
              rejected.previewKind === undefined ? entry.previewKind : rejected.previewKind,
            state: 'rejected',
            scope: 'draft',
            included: false,
            rejectionCode: rejected.code,
          });
        }
        return entry;
      });
      return Object.freeze({ ...state, entries: Object.freeze(entries) });
    }
    case 'set-included': {
      return Object.freeze({
        ...state,
        entries: Object.freeze(
          state.entries.map((entry) =>
            entry.attachmentId === action.attachmentId &&
            (entry.state === 'ready' || entry.state === 'rejected')
              ? Object.freeze({ ...entry, included: action.included })
              : entry,
          ),
        ),
      });
    }
    case 'remove': {
      const target = state.entries.find((entry) => entry.attachmentId === action.attachmentId);
      if (target === undefined || !canTransitionAttachment(target.state, 'removed')) {
        return state;
      }
      return Object.freeze({
        ...state,
        entries: Object.freeze(
          state.entries.filter((entry) => entry.attachmentId !== action.attachmentId),
        ),
      });
    }
    case 'mark-sent': {
      const ids = new Set(action.attachmentIds);
      let changed = false;
      const entries = state.entries.map((entry) => {
        if (!ids.has(entry.attachmentId)) {
          return entry;
        }
        if (!canTransitionAttachment(entry.state, 'sent')) {
          return entry;
        }
        changed = true;
        return freezeEntry({ ...entry, state: 'sent' });
      });
      return changed ? Object.freeze({ ...state, entries: Object.freeze(entries) }) : state;
    }
    case 'retain': {
      const ids = new Set(action.attachmentIds);
      let changed = false;
      const entries = state.entries.map((entry) => {
        if (!ids.has(entry.attachmentId)) {
          return entry;
        }
        if (!canTransitionAttachment(entry.state, 'retained')) {
          return entry;
        }
        changed = true;
        return freezeEntry({ ...entry, state: 'retained' });
      });
      return changed ? Object.freeze({ ...state, entries: Object.freeze(entries) }) : state;
    }
    case 'clear-draft':
      return Object.freeze({
        ...state,
        epoch: state.epoch + 1,
        entries: Object.freeze(
          state.entries.filter((entry) => attachmentStateScope(entry.state) !== 'draft'),
        ),
      });
    case 'discard':
      return Object.freeze({
        ...state,
        epoch: state.epoch + 1,
        entries: Object.freeze([]),
      });
    case 'invalidate-epoch':
      return Object.freeze({ ...state, epoch: state.epoch + 1 });
    case 'recheck': {
      const updates = new Map(action.updates.map((update) => [update.attachmentId, update.code]));
      let changed = false;
      const entries = state.entries.map((entry) => {
        if (!updates.has(entry.attachmentId)) {
          return entry;
        }
        const code = updates.get(entry.attachmentId) ?? null;
        if (code !== null) {
          if (entry.state !== 'ready' && entry.state !== 'rejected') {
            return entry;
          }
          if (
            entry.state === 'rejected' &&
            entry.rejectionCode === code &&
            entry.included === false
          ) {
            return entry;
          }
          changed = true;
          return freezeEntry({
            ...entry,
            state: 'rejected',
            included: false,
            rejectionCode: code,
          });
        }
        // Restore a model/protocol-blocked file when the route allows it again.
        if (
          entry.state === 'rejected' &&
          entry.format !== null &&
          (entry.rejectionCode === 'model-unsupported' ||
            entry.rejectionCode === 'protocol-unsupported' ||
            entry.rejectionCode === 'context-budget-exceeded' ||
            entry.rejectionCode === 'encoded-request-too-large')
        ) {
          changed = true;
          return freezeEntry({
            ...entry,
            state: 'ready',
            included: true,
            rejectionCode: null,
          });
        }
        return entry;
      });
      return changed ? Object.freeze({ ...state, entries: Object.freeze(entries) }) : state;
    }
    default: {
      const unreachable: never = action;
      throw new Error(`Unknown attachment tray action: ${String(unreachable)}`);
    }
  }
}

/** Ready + included entries in selection order (the only sendable set). */
export function trayIncludedAttachments(
  state: AttachmentTrayState,
): readonly AttachmentTrayEntry[] {
  return state.entries.filter((entry) => entry.state === 'ready' && entry.included);
}

/** Sum of accepted bytes currently included. */
export function trayIncludedBytes(state: AttachmentTrayState): number {
  return trayIncludedAttachments(state).reduce((sum, entry) => sum + entry.byteLength, 0);
}

/** True when every included ready entry is in the ready state. */
export function trayReadyToSend(state: AttachmentTrayState): boolean {
  return trayIncludedAttachments(state).length > 0;
}
