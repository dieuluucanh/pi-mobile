/**
 * Native composer attachment tray (plan step 19).
 *
 * Removable chips show safe filename, size, type, passive type badge preview,
 * processing state, inclusion, destination and Remove. Picking/removing never
 * uploads anything; the one-shot document picker grants no standing
 * permission and incognito keeps everything in memory.
 */
import { StyleSheet, View, Text } from 'react-native';
import {
  t,
  type AttachmentState,
  type AttachmentTrayState,
  type MessageKey,
} from '@pi-mobile/core';

import { attachmentRejectionKey, formatAttachmentSize } from '../lib/attachments';
import { tokens, type Palette } from '../tokens';
import { AlertText, BodyText, Chip, DangerButton, SecondaryButton, usePaletteStyles } from './Ui';

export interface AttachmentTrayProps {
  readonly tray: AttachmentTrayState;
  readonly destination: string | null;
  readonly disabled: boolean;
  readonly incognito: boolean;
  readonly onPick: () => void;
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

function buildStyles(_palette: Palette) {
  return StyleSheet.create({
    container: {
      gap: tokens.space.sm,
    },
    chip: {
      borderWidth: 1,
      borderColor: _palette.border,
      borderRadius: tokens.radius.md,
      padding: tokens.space.sm,
      gap: tokens.space.xs,
    },
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: tokens.space.xs,
    },
    preview: {
      backgroundColor: _palette.surfaceSunken,
      borderRadius: tokens.radius.sm,
      paddingHorizontal: tokens.space.xs,
      paddingVertical: 2,
    },
  });
}

export function AttachmentTray({
  tray,
  destination,
  disabled,
  incognito,
  onPick,
  onRemove,
  onToggleIncluded,
  onChangeModel,
}: AttachmentTrayProps) {
  const styles = usePaletteStyles(buildStyles);
  return (
    <View style={styles.container} accessibilityLabel={t('attachments.add')}>
      <View style={styles.row}>
        <SecondaryButton label={t('attachments.add')} onPress={onPick} disabled={disabled} />
      </View>
      <BodyText muted>{t('attachments.dropHint')}</BodyText>
      <BodyText muted>{t('attachments.noUploads')}</BodyText>
      {incognito ? <BodyText muted>{t('attachments.incognitoTransient')}</BodyText> : null}
      {tray.entries.map((entry) => (
        <View key={entry.attachmentId} style={styles.chip}>
          <View style={styles.row}>
            <View style={styles.preview}>
              <Text accessibilityLabel={t('attachments.previewUnavailable')}>
                {entry.format === 'pdf' ? 'PDF' : 'JPG'}
              </Text>
            </View>
            <BodyText>{entry.filename}</BodyText>
          </View>
          <BodyText muted>
            {formatAttachmentSize(entry.byteLength)} · {entry.mimeType}
          </BodyText>
          <BodyText>{t(stateKey(entry.state))}</BodyText>
          {entry.rejectionCode === null ? null : (
            <AlertText>{t(attachmentRejectionKey(entry.rejectionCode))}</AlertText>
          )}
          {entry.rejectionCode === 'model-unsupported' ||
          entry.rejectionCode === 'protocol-unsupported' ||
          entry.rejectionCode === 'context-budget-exceeded' ||
          entry.rejectionCode === 'encoded-request-too-large' ? (
            <BodyText muted>{t('attachments.changeModelHint')}</BodyText>
          ) : null}
          <BodyText muted>
            {t(
              entry.metadataRemoval === 'removed'
                ? 'attachments.metadataRemoved'
                : 'attachments.metadataNotRemoved',
            )}
          </BodyText>
          <BodyText muted>
            {t('attachments.destination')}: {destination ?? t('chat.destinationChangeNone')}
          </BodyText>
          {entry.format !== null ? <Chip>{entry.format === 'pdf' ? 'PDF' : 'JPEG'}</Chip> : null}
          {entry.state === 'ready' ? (
            <SecondaryButton
              label={entry.included ? t('attachments.included') : t('attachments.excluded')}
              disabled={disabled}
              onPress={() => {
                onToggleIncluded(entry.attachmentId, !entry.included);
              }}
            />
          ) : null}
          {onChangeModel !== undefined &&
          (entry.rejectionCode === 'model-unsupported' ||
            entry.rejectionCode === 'protocol-unsupported' ||
            entry.rejectionCode === 'context-budget-exceeded' ||
            entry.rejectionCode === 'encoded-request-too-large') ? (
            <SecondaryButton label={t('attachments.changeModel')} onPress={onChangeModel} />
          ) : null}
          <DangerButton
            label={`${t('attachments.remove')}: ${entry.filename}`}
            disabled={disabled}
            onPress={() => {
              onRemove(entry.attachmentId);
            }}
          />
        </View>
      ))}
    </View>
  );
}
