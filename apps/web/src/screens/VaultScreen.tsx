/**
 * Vault gate: first-launch passphrase creation with confirmation, unlock,
 * wrong-passphrase feedback and an explicitly confirmed destructive reset.
 *
 * The screen renders only externalized copy. It never sees a key or a stored
 * ciphertext: `onCreate`/`onUnlock`/`onReset` are the composition's vault
 * operations, and errors are mapped to catalog keys by the shell.
 */
import { useState, type FormEvent } from 'react';
import { t, type MessageKey } from '@pi-mobile/core';
import { MIN_PASSPHRASE_CODE_POINTS, type VaultState } from '@pi-mobile/storage';

export interface VaultScreenProps {
  /** `new` creates the first vault; `locked` unlocks an existing envelope. */
  readonly state: Extract<VaultState, 'new' | 'locked'>;
  readonly busy: boolean;
  /** Create with an already-confirmed passphrase. */
  readonly onCreate: (passphrase: string) => Promise<void>;
  readonly onUnlock: (passphrase: string) => Promise<void>;
  /** Destructive reset; the caller must have confirmed explicitly. */
  readonly onReset: () => Promise<void>;
  /**
   * Explicit-lock state of the automatic origin history key (ADR 0006).
   * When true the screen offers a transparent unlock of that key instead of
   * the passphrase form; the key class is never mixed with credentials.
   */
  readonly historyLocked?: boolean;
  readonly onUnlockHistory?: () => Promise<void> | undefined;
  /** Protected legacy vaults keep a separately labeled temporary chat. */
  readonly onTemporary?: (() => void) | undefined;
  readonly showProtectedHint?: boolean;
}

function passphraseLength(passphrase: string): number {
  return [...passphrase].length;
}

/** Two-step reset: the destructive action runs only after a second click. */
function VaultReset({
  busy,
  onReset,
}: {
  readonly busy: boolean;
  readonly onReset: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);

  async function handleReset(): Promise<void> {
    setFailed(false);
    try {
      await onReset();
      setConfirming(false);
    } catch {
      setFailed(true);
    }
  }

  if (!confirming) {
    return (
      <button
        className="button button-ghost"
        type="button"
        disabled={busy}
        onClick={() => {
          setConfirming(true);
        }}
      >
        {t('vault.reset')}
      </button>
    );
  }

  return (
    <div className="stack" role="group" aria-label={t('vault.reset')}>
      <p className="alert">{t('vault.resetConfirm')}</p>
      {failed ? (
        <p className="alert" role="alert">
          {t('error.generic')}
        </p>
      ) : null}
      <div className="row">
        <button
          className="button button-danger"
          type="button"
          disabled={busy}
          onClick={() => void handleReset()}
        >
          {t('common.confirm')}
        </button>
        <button
          className="button"
          type="button"
          disabled={busy}
          onClick={() => {
            setConfirming(false);
          }}
        >
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}

export function VaultScreen({
  state,
  busy,
  onCreate,
  onUnlock,
  onReset,
  historyLocked = false,
  onUnlockHistory,
  onTemporary,
  showProtectedHint = false,
}: VaultScreenProps) {
  const creating = state === 'new' && !historyLocked;
  const [passphrase, setPassphrase] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setErrorKey(null);
    if (!creating) {
      try {
        await onUnlock(passphrase);
        setPassphrase('');
      } catch {
        setErrorKey('vault.wrongPassphrase');
      }
      return;
    }
    if (passphraseLength(passphrase) < MIN_PASSPHRASE_CODE_POINTS) {
      setErrorKey('vault.passphraseTooShort');
      return;
    }
    if (passphrase !== confirmation) {
      setErrorKey('vault.passphraseMismatch');
      return;
    }
    try {
      await onCreate(passphrase);
      setPassphrase('');
      setConfirmation('');
    } catch {
      setErrorKey('vault.passphraseTooShort');
    }
  }

  const inputId = creating ? 'vault-passphrase-new' : 'vault-passphrase';

  async function handleUnlockHistory(): Promise<void> {
    if (onUnlockHistory === undefined) {
      return;
    }
    setErrorKey(null);
    try {
      await onUnlockHistory();
    } catch {
      setErrorKey('error.vaultCorrupted');
    }
  }

  return (
    <div className="centered">
      <section className="panel panel-narrow stack" aria-labelledby="vault-title">
        <h2 id="vault-title" className="panel-title">
          {historyLocked
            ? t('boot.historyLockedTitle')
            : creating
              ? t('vault.createTitle')
              : t('vault.unlockTitle')}
        </h2>
        {historyLocked ? (
          <p className="panel-description">{t('boot.savedInBrowser')}</p>
        ) : creating ? null : (
          <p className="panel-description">{t('vault.locked')}</p>
        )}
        {showProtectedHint ? <p className="notice">{t('boot.protectedHint')}</p> : null}
        {historyLocked ? (
          <button
            className="button button-primary"
            type="button"
            disabled={busy}
            onClick={() => void handleUnlockHistory()}
          >
            {t('boot.unlockHistory')}
          </button>
        ) : (
          <form className="stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
            <div className="field">
              <label className="field-label" htmlFor={inputId}>
                {t('vault.passphraseLabel')}
              </label>
              <input
                id={inputId}
                className="input"
                type="password"
                value={passphrase}
                autoComplete={creating ? 'new-password' : 'current-password'}
                autoFocus
                disabled={busy}
                onChange={(event) => {
                  setPassphrase(event.target.value);
                }}
              />
            </div>

            {creating ? (
              <div className="field">
                <label className="field-label" htmlFor="vault-passphrase-confirmation">
                  {t('vault.confirmPassphraseLabel')}
                </label>
                <input
                  id="vault-passphrase-confirmation"
                  className="input"
                  type="password"
                  value={confirmation}
                  autoComplete="new-password"
                  disabled={busy}
                  onChange={(event) => {
                    setConfirmation(event.target.value);
                  }}
                />
              </div>
            ) : null}

            {errorKey !== null ? (
              <p className="alert" role="alert">
                {t(errorKey)}
              </p>
            ) : null}

            <button className="button button-primary" type="submit" disabled={busy}>
              {creating ? t('vault.create') : t('vault.unlock')}
            </button>
          </form>
        )}

        {creating ? null : <VaultReset busy={busy} onReset={onReset} />}

        {onTemporary === undefined ? null : (
          <div className="stack">
            <p className="notice">{t('boot.protectedHint')}</p>
            <button className="button" type="button" disabled={busy} onClick={onTemporary}>
              {t('boot.protectedTemporary')}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
