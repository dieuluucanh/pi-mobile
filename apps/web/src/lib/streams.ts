/**
 * In-memory active stream counter.
 *
 * The shell uses this only to decide when a waiting service-worker update may
 * be offered to the user: an update prompt appears only after every in-flight
 * stream (and its awaited finalization) has settled. It stores no content, no
 * key and nothing durable; unmounting a chat always releases its mark.
 */
type StreamListener = () => void;

let activeStreams = 0;
const listeners = new Set<StreamListener>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** Mark one stream active; the returned function releases it exactly once. */
export function trackActiveStream(): () => void {
  activeStreams += 1;
  notify();
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    activeStreams = Math.max(0, activeStreams - 1);
    notify();
  };
}

export function getActiveStreamCount(): number {
  return activeStreams;
}

export function subscribeActiveStreams(listener: StreamListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
