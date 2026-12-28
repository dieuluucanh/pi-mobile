/**
 * Incognito rail panel (split out of the chat screen, task 3.2).
 *
 * The ephemeral chat replaces the session history in the rail with its
 * unmistakable state and a CONFIRMED exit: discarding is always a deliberate
 * two-step action, and a streaming ephemeral turn cannot be exited by
 * accident.
 */
import { t } from '@pi-mobile/core';

export interface IncognitoPanelProps {
  readonly streaming: boolean;
  readonly confirming: boolean;
  readonly onRequestExit: () => void;
  readonly onCancel: () => void;
  readonly onConfirmExit: () => void;
}

export function IncognitoPanel({
  streaming,
  confirming,
  onRequestExit,
  onCancel,
  onConfirmExit,
}: IncognitoPanelProps) {
  return (
    <div className="stack">
      <p className="notice">{t('chat.incognitoHint')}</p>
      {confirming ? (
        <div className="stack" role="group" aria-label={t('chat.incognitoExit')}>
          <p className="alert">{t('chat.incognitoDiscardConfirm')}</p>
          <div className="row">
            <button className="button button-danger" type="button" onClick={onConfirmExit}>
              {t('common.confirm')}
            </button>
            <button className="button" type="button" onClick={onCancel}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <button className="button" type="button" disabled={streaming} onClick={onRequestExit}>
          {t('chat.incognitoExit')}
        </button>
      )}
    </div>
  );
}
