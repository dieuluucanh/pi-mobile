/**
 * Composer attachment tray (plan step 19).
 *
 * Renders removable chips with safe filename, size, type, passive preview,
 * processing state, inclusion, destination and Remove. The file chooser,
 * paste and drop accept local files only; selecting, previewing or removing
 * calls no provider and uploads nothing.
 */
import { useRef, type DragEvent, type ChangeEvent } from 'react';
import {
  t,
  type AttachmentState,
  type AttachmentTrayState,
  type MessageKey,
} from '@pi-mobile/core';

import { attachmentRejectionKey, formatAttachmentSize } from '../lib/attachments.js';

export interface AttachmentTrayProps {
  readonly tray: AttachmentTrayState;
  readonly destination: string | null;
  readonly disabled: boolean;
  readonly incognito: boolean;
  readonly previewUrls: ReadonlyMap<string, string>;
  readonly onFiles: (files: readonly File[]) => void;
  readonly onRemove: (attachmentId: string) => void;
  readonly onToggleIncluded: (attachmentId: string, included: boolean) => void;
  readonly onChangeModel?: () => void;
}

function stateKey(state: AttachmentState): MessageKey {
  switch (state) {
    case 'selected':
      return 'attachments.selected';
    case 'validating':
      return 'attachments.validating';
    case 'ready':
      return 'attachments.ready';
    case 'rejected':
      return 'attachments.rejected';
    case 'sent':
      return 'attachments.sent';
    case 'retained':
      return 'attachments.retained';
    case 'removed':
      return 'attachments.removed';
  }
}

export function AttachmentTray({
  tray,
  destination,
  disabled,
  incognito,
  previewUrls,
  onFiles,
  onRemove,
  onToggleIncluded,
  onChangeModel,
}: AttachmentTrayProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  function handleInputChange(event: ChangeEvent<HTMLInputElement>): void {
    const files = event.target.files;
    if (files !== null && files.length > 0) {
      onFiles(Array.from(files));
    }
    // Allow choosing the same file again after a rejection/removal.
    event.target.value = '';
  }

  function handleDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    if (disabled) {
      return;
    }
    const files = event.dataTransfer.files;
    if (files.length > 0) {
      onFiles(Array.from(files));
    }
  }

  return (
    <div
      className="attachment-tray stack"
      aria-label={t('attachments.add')}
      onDragOver={(event) => {
        event.preventDefault();
      }}
      onDrop={handleDrop}
    >
      <div className="row">
        <input
          ref={inputRef}
          id="attachment-input"
          className="visually-hidden"
          type="file"
          multiple
          accept=".pdf,.jpg,.jpeg,application/pdf,image/jpeg"
          aria-label={t('attachments.add')}
          disabled={disabled}
          onChange={handleInputChange}
        />
        <button
          className="button button-small"
          type="button"
          disabled={disabled}
          onClick={() => {
            inputRef.current?.click();
          }}
        >
          {t('attachments.add')}
        </button>
        <span className="small muted">{t('attachments.dropHint')}</span>
      </div>
      <p className="small muted">{t('attachments.noUploads')}</p>
      {incognito ? <p className="small muted">{t('attachments.incognitoTransient')}</p> : null}
      {tray.entries.length === 0 ? null : (
        <ul className="attachment-chips" aria-label={t('attachments.add')}>
          {tray.entries.map((entry) => {
            const previewUrl = previewUrls.get(entry.attachmentId) ?? null;
            return (
              <li
                key={entry.attachmentId}
                className="attachment-chip"
                data-attachment-id={entry.attachmentId}
                data-state={entry.state}
              >
                {entry.previewKind === 'image' && previewUrl !== null ? (
                  <img
                    className="attachment-preview"
                    src={previewUrl}
                    alt={t('attachments.previewImageAlt')}
                  />
                ) : (
                  <span className="attachment-icon" aria-hidden="true">
                    {entry.format === 'pdf' ? 'PDF' : 'FILE'}
                  </span>
                )}
                <div className="attachment-meta stack">
                  <span className="attachment-name">{entry.filename}</span>
                  <span className="small muted">
                    {formatAttachmentSize(entry.byteLength)} · {entry.mimeType}
                  </span>
                  <span className="attachment-state small" aria-live="polite">
                    {t(stateKey(entry.state))}
                  </span>
                  {entry.rejectionCode === null ? null : (
                    <span className="alert small" role="alert">
                      {t(attachmentRejectionKey(entry.rejectionCode))}
                    </span>
                  )}
                  {entry.rejectionCode === 'model-unsupported' ||
                  entry.rejectionCode === 'protocol-unsupported' ||
                  entry.rejectionCode === 'context-budget-exceeded' ||
                  entry.rejectionCode === 'encoded-request-too-large' ? (
                    <span className="small muted">{t('attachments.changeModelHint')}</span>
                  ) : null}
                  <span className="small muted">
                    {t(
                      entry.metadataRemoval === 'removed'
                        ? 'attachments.metadataRemoved'
                        : 'attachments.metadataNotRemoved',
                    )}
                  </span>
                  <span className="small muted">
                    {t('attachments.destination')}: {destination ?? t('chat.destinationChangeNone')}
                  </span>
                  {entry.state === 'ready' ? (
                    <label className="row small">
                      <input
                        type="checkbox"
                        checked={entry.included}
                        disabled={disabled}
                        aria-label={`${t('attachments.include')}: ${entry.filename}`}
                        onChange={(event) => {
                          onToggleIncluded(entry.attachmentId, event.target.checked);
                        }}
                      />
                      {entry.included ? t('attachments.included') : t('attachments.excluded')}
                    </label>
                  ) : null}
                </div>
                {onChangeModel !== undefined &&
                (entry.rejectionCode === 'model-unsupported' ||
                  entry.rejectionCode === 'protocol-unsupported' ||
                  entry.rejectionCode === 'context-budget-exceeded' ||
                  entry.rejectionCode === 'encoded-request-too-large') ? (
                  <button className="button button-small" type="button" onClick={onChangeModel}>
                    {t('attachments.changeModel')}
                  </button>
                ) : null}
                <button
                  className="button button-small"
                  type="button"
                  disabled={disabled}
                  aria-label={`${t('attachments.remove')}: ${entry.filename}`}
                  onClick={() => {
                    onRemove(entry.attachmentId);
                  }}
                >
                  {t('attachments.remove')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
