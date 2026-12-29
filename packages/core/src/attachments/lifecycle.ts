/**
 * Explicit attachment lifecycle (plan step 19 / ADR 0009).
 *
 * Draft states (`selected`, `validating`, `ready`, `rejected`) are never
 * mistaken for historical states (`sent`, `retained`, `removed`). A ready
 * attachment becomes historical only through the explicit send transition.
 */
import type { AttachmentState, AttachmentStateScope } from './types.js';

const TRANSITIONS: Readonly<Record<AttachmentState, readonly AttachmentState[]>> = {
  selected: ['validating', 'rejected', 'removed'],
  validating: ['ready', 'rejected', 'removed'],
  ready: ['sent', 'removed'],
  rejected: ['removed'],
  sent: ['retained', 'removed'],
  retained: ['removed'],
  removed: [],
};

export type AttachmentLifecycleEvent =
  'start-validation' | 'validated' | 'reject' | 'send' | 'retain' | 'remove';

const EVENT_TARGET: Readonly<Record<AttachmentLifecycleEvent, AttachmentState>> = Object.freeze({
  'start-validation': 'validating',
  validated: 'ready',
  reject: 'rejected',
  send: 'sent',
  retain: 'retained',
  remove: 'removed',
});

/** True when `from -> to` is an allowed lifecycle edge. */
export function canTransitionAttachment(from: AttachmentState, to: AttachmentState): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Apply one event, returning `null` when the transition is refused. */
export function transitionAttachment(
  from: AttachmentState,
  event: AttachmentLifecycleEvent,
): AttachmentState | null {
  const target = EVENT_TARGET[event];
  return canTransitionAttachment(from, target) ? target : null;
}

/** Draft states exist only in the composer; they are never sent history. */
export function isDraftAttachmentState(state: AttachmentState): boolean {
  return (
    state === 'selected' || state === 'validating' || state === 'ready' || state === 'rejected'
  );
}

/** Historical states exist only after explicit send or explicit removal. */
export function isHistoricalAttachmentState(state: AttachmentState): boolean {
  return state === 'sent' || state === 'retained' || state === 'removed';
}

export function attachmentStateScope(state: AttachmentState): AttachmentStateScope {
  if (isDraftAttachmentState(state)) {
    return 'draft';
  }
  return state === 'sent' ? 'sent' : 'historical';
}

/**
 * The exact explicit-send sequence for one ready attachment:
 * `ready -> sent -> retained`. Calling code must persist both edges
 * atomically (or keep the draft unchanged on failure).
 */
export function explicitSendSequence(from: AttachmentState): readonly ['sent', 'retained'] | null {
  if (from !== 'ready') {
    return null;
  }
  if (!canTransitionAttachment('ready', 'sent') || !canTransitionAttachment('sent', 'retained')) {
    return null;
  }
  return Object.freeze(['sent', 'retained'] as const);
}
