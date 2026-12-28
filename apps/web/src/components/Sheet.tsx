/**
 * Dismissible dialog sheet (web shell, task 3.2).
 *
 * Every settings/memory/picker surface opens INSIDE this component so the
 * chat underneath stays mounted: route, focus owner, draft, reading position
 * and any in-flight turn survive opening and closing a sheet. The dialog is
 * labelled, modal to the keyboard (Tab is trapped and cycles inside) and
 * closes on Escape; the caller restores focus to the triggering control.
 *
 * There is deliberately no click-outside close: an accidental click must not
 * hide the only affordance of a surface that holds user choices.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { t } from '@pi-mobile/core';

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export interface SheetProps {
  /** Accessible name of the dialog (also its visible heading unless hidden). */
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  /** Extra class for sizing (e.g. the wide providers surface). */
  readonly className?: string;
  /**
   * Suppress the sheet's own heading when the embedded screen already owns
   * one, so the dialog stays labelled without duplicating its heading.
   */
  readonly hideHeading?: boolean;
}

export function Sheet({ title, onClose, children, className, hideHeading }: SheetProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Move focus into the dialog as soon as it opens.
  useEffect(() => {
    const element = dialogRef.current;
    if (element === null) {
      return;
    }
    const first = element.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? element).focus();
  }, []);

  // Keyboard trap + Escape. The listener is on the dialog itself: while a
  // sheet is open, the shell's own Escape handler stays behind it in the
  // event path, so only the top sheet closes here.
  useEffect(() => {
    const element = dialogRef.current;
    if (element === null) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') {
        return;
      }
      const focusable = [...element.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (candidate) => candidate.offsetParent !== null || candidate === document.activeElement,
      );
      if (focusable.length === 0) {
        event.preventDefault();
        element.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === element)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      } else if (!element.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    element.addEventListener('keydown', onKeyDown);
    return () => {
      element.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <div className="sheet-backdrop">
      <div
        ref={dialogRef}
        className={`sheet panel stack ${className ?? ''}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <div className="sheet-head">
          {hideHeading ? null : <h2 className="panel-title">{title}</h2>}
          <button
            className="button button-small sheet-close"
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
          >
            {t('common.close')}
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
