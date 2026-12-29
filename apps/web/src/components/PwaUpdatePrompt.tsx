/**
 * Safe service-worker update prompt.
 *
 * The prompt is rendered only when an update is waiting AND every active chat
 * stream (with its awaited finalization) has settled. Accepting it activates
 * the waiting worker and reloads the page; product data is never cleared.
 */
import { useSyncExternalStore } from 'react';
import { t } from '@pi-mobile/core';

import {
  applyServiceWorkerUpdate,
  getServiceWorkerState,
  subscribeServiceWorker,
} from '../lib/pwa.js';
import { getActiveStreamCount, subscribeActiveStreams } from '../lib/streams.js';

export function PwaUpdatePrompt() {
  const serviceWorker = useSyncExternalStore(
    subscribeServiceWorker,
    getServiceWorkerState,
    getServiceWorkerState,
  );
  const activeStreams = useSyncExternalStore(
    subscribeActiveStreams,
    getActiveStreamCount,
    getActiveStreamCount,
  );

  if (serviceWorker.status !== 'update-ready' || activeStreams > 0) {
    return null;
  }

  return (
    <div className="pwa-update notice row" role="status" aria-live="polite" data-pwa-update="ready">
      <span>{t('pwa.updateReady')}</span>
      <button
        className="button button-small"
        type="button"
        onClick={() => {
          applyServiceWorkerUpdate();
        }}
      >
        {t('pwa.updateReload')}
      </button>
    </div>
  );
}
