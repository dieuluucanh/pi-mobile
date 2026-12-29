/**
 * Production service-worker registration and safe update state.
 *
 * The worker has root scope under the explicit `/` deployment base and serves
 * only the versioned static precache allowlist; see `apps/web/pwa/sw-template.js`.
 * Registration happens after the shell is rendered and never blocks boot.
 * A newly installed worker waits: the shell offers an update prompt after
 * active streams settle, and only an explicit user action posts SKIP_WAITING
 * and reloads the page. Registration never clears IndexedDB, caches product
 * data or reloads a stale tab automatically.
 */
export type ServiceWorkerUpdateStatus = 'idle' | 'update-ready' | 'updating';

export interface ServiceWorkerUpdateState {
  readonly status: ServiceWorkerUpdateStatus;
}

let state: ServiceWorkerUpdateState = { status: 'idle' };
const listeners = new Set<() => void>();
let registration: ServiceWorkerRegistration | null = null;
let waitingWorker: ServiceWorker | null = null;
let updateAccepted = false;
let reloadRequested = false;
let started = false;
let hadController = false;
let detach: (() => void) | null = null;

function setStatus(status: ServiceWorkerUpdateStatus): void {
  if (state.status === status) {
    return;
  }
  state = { status };
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeServiceWorker(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getServiceWorkerState(): ServiceWorkerUpdateState {
  return state;
}

function reloadOnce(): void {
  if (reloadRequested) {
    return;
  }
  reloadRequested = true;
  window.location.reload();
}

/** Activate the waiting update after the user accepts the prompt. */
export function applyServiceWorkerUpdate(): void {
  if (updateAccepted) {
    return;
  }
  updateAccepted = true;
  setStatus('updating');
  const waiting = registration?.waiting ?? waitingWorker;
  if (waiting !== null && waiting.state !== 'redundant' && waiting.state !== 'activated') {
    waiting.postMessage({ type: 'SKIP_WAITING' });
    return;
  }
  reloadOnce();
}

function watchInstallingWorker(worker: ServiceWorker): void {
  worker.addEventListener('statechange', () => {
    if (worker.state !== 'installed') {
      return;
    }
    if (hadController || navigator.serviceWorker.controller !== null) {
      hadController = true;
      waitingWorker = worker;
      setStatus('update-ready');
    }
  });
}

/**
 * Register the static service worker and track waiting updates. Returns a
 * cleanup used by HMR/dev; production boot calls this once.
 */
export async function startServiceWorker(): Promise<() => void> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {
    return () => {};
  }
  if (started) {
    return detach ?? (() => {});
  }
  started = true;
  hadController = navigator.serviceWorker.controller !== null;
  const handleControllerChange = (): void => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (updateAccepted) {
      reloadOnce();
      return;
    }
    // Another tab may have activated the update; this stale tab stays
    // mounted and offers a reload only after its own streams settle.
    setStatus('update-ready');
  };
  navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);
  detach = () => {
    navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
    started = false;
  };
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    });
    registration = reg;
    const watchRegistration = (): void => {
      if (reg.installing !== null) {
        watchInstallingWorker(reg.installing);
      }
    };
    reg.addEventListener('updatefound', watchRegistration);
    watchRegistration();
    if (reg.waiting !== null && (hadController || navigator.serviceWorker.controller !== null)) {
      hadController = true;
      waitingWorker = reg.waiting;
      setStatus('update-ready');
    }
  } catch {
    // The shell remains usable; an unavailable worker never blocks the app.
  }
  return detach;
}
