/**
 * Native preview-first import/export (plan step 21 / Entry 35).
 *
 * Uses only the approved SDK 54 `expo-document-picker` and `expo-file-system`
 * modules for local import selection/reading and the shared storage archive
 * services for preview + atomic confirmation. After a clean export preview,
 * explicit confirmation opens the system folder picker and saves exactly
 * `workspace.zip` through the shared native-save orchestration (cancel is
 * silent, an existing file is never overwritten, and write failures clean up
 * only the newly created partial file).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Redirect, useFocusEffect, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { getDocumentAsync } from 'expo-document-picker';
import { File as ExpoFile } from 'expo-file-system';
import { t, type ImportConflict, type ImportKind, type PortabilityError } from '@pi-mobile/core';
import {
  confirmImport,
  previewImport,
  previewWorkspaceArchive,
  saveWorkspaceArchiveToChosenDirectory,
  type ImportPreview,
  type ImportRequest,
  type WorkspaceExportPreview,
  type StoredWorkspace,
} from '@pi-mobile/storage';

import { mobileErrorMessageKey } from '../components/Errors';
import { useStorageContext } from '../components/StorageProvider';
import {
  AlertText,
  BodyText,
  Heading,
  Panel,
  PrimaryButton,
  Screen,
  SecondaryButton,
  StatusText,
  usePaletteStyles,
} from '../components/Ui';
import { createExpoNativeArchiveSavePort } from '../lib/native-save';
import { createId } from '../lib/storage';
import { tokens, type Palette } from '../tokens';

type FormatChoice = 'auto' | ImportKind;

interface PickedFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

function basename(name: string): string {
  return name.split(/[\\/]/).at(-1) ?? name;
}

function detectKind(name: string, bytes: Uint8Array): ImportKind {
  const lower = basename(name).toLowerCase();
  if (
    lower.endsWith('.zip') ||
    (bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04)
  ) {
    return 'workspace-archive';
  }
  if (lower.endsWith('.jsonl')) {
    return 'pi-session';
  }
  if (lower.endsWith('.md') || lower.endsWith('.txt')) {
    return 'prompt';
  }
  if (lower.endsWith('.json')) {
    if (lower.includes('model-profile')) {
      return 'model-profile';
    }
    if (lower === 'models.json' || lower.includes('models')) {
      return 'pi-models';
    }
    return 'profile';
  }
  return 'workspace-archive';
}

function errorText(error: PortabilityError): string {
  const parts: string[] = [error.code];
  if (error.detail !== undefined) {
    parts.push(error.detail);
  }
  if (error.ruleId !== undefined) {
    parts.push(error.ruleId);
  }
  if (error.scanCode !== undefined) {
    parts.push(error.scanCode);
  }
  if (error.contractCode !== undefined) {
    parts.push(error.contractCode);
  }
  if (error.piCode !== undefined) {
    parts.push(error.piCode);
  }
  if (error.conflicts !== undefined && error.conflicts.length > 0) {
    parts.push(
      ...error.conflicts.map(
        (conflict: ImportConflict) => `${conflict.kind}:${conflict.id}:${conflict.reason}`,
      ),
    );
  }
  return parts.join(' · ');
}

function deleteCopiedCacheUri(uri: string): void {
  try {
    const copied = new ExpoFile(uri);
    if (copied.exists) {
      copied.delete();
    }
  } catch {
    // Best-effort cache cleanup only; never masks an import outcome.
  }
}

export default function TransferScreen() {
  const router = useRouter();
  const styles = usePaletteStyles(buildStyles);
  const { storage, vaultState } = useStorageContext();
  const pendingCopiedUrisRef = useRef<Set<string>>(new Set());
  const exportSavingRef = useRef(false);
  const [workspaces, setWorkspaces] = useState<readonly StoredWorkspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [formatChoice, setFormatChoice] = useState<FormatChoice>('auto');
  const [conflictPolicy, setConflictPolicy] = useState<'reject' | 'new-ids' | 'replace'>('reject');
  const [includeAttachments, setIncludeAttachments] = useState(false);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [exportPreview, setExportPreview] = useState<WorkspaceExportPreview | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const cleanupPendingCopiedUris = useCallback((): void => {
    for (const uri of [...pendingCopiedUrisRef.current]) {
      deleteCopiedCacheUri(uri);
      pendingCopiedUrisRef.current.delete(uri);
    }
  }, []);

  useEffect(
    () => () => {
      cleanupPendingCopiedUris();
    },
    [cleanupPendingCopiedUris],
  );

  const reload = useCallback(async (): Promise<void> => {
    if (storage === null) {
      return;
    }
    const loaded = await storage.store.list();
    setWorkspaces(loaded);
    setWorkspaceId((current) => {
      const valid = loaded.find((item) => item.document.workspace_id === current);
      if (valid !== undefined) {
        return current;
      }
      return loaded[0]?.document.workspace_id ?? '';
    });
  }, [storage]);

  useFocusEffect(
    useCallback(() => {
      if (storage !== null && vaultState === 'unlocked') {
        void reload().catch(() => {
          setImportError(t('transfer.failed'));
        });
      }
    }, [storage, vaultState, reload]),
  );

  useEffect(() => {
    setExportPreview(null);
    setExportError(null);
    setExportStatus(null);
  }, [workspaceId, includeAttachments]);

  if (vaultState !== 'unlocked') {
    return <Redirect href="/" />;
  }

  const selectedWorkspace = workspaces.find(
    (workspace) => workspace.document.workspace_id === workspaceId,
  );
  const projects = selectedWorkspace?.document.projects ?? [];
  const effectiveProjectId =
    projects.some((project) => project.id === projectId) && projectId !== ''
      ? projectId
      : (selectedWorkspace?.document.defaultProjectId ?? '');

  const detectedKind = picked === null ? null : detectKind(picked.name, picked.bytes);
  const effectiveKind = formatChoice === 'auto' ? detectedKind : formatChoice;

  function invalidateImport(): void {
    setImportPreview(null);
    setImportError(null);
    setImportStatus(null);
  }

  function buildRequest(): ImportRequest | null {
    if (picked === null || effectiveKind === null) {
      return null;
    }
    const common = {
      filename: basename(picked.name),
      bytes: picked.bytes,
      conflictPolicy,
      generateId: createId,
    };
    switch (effectiveKind) {
      case 'workspace-archive':
        return {
          kind: 'workspace-archive',
          archive: picked.bytes,
          includeAttachments,
          conflictPolicy,
          generateId: createId,
        };
      case 'pi-session':
        if (workspaceId === '' || effectiveProjectId === '') {
          return null;
        }
        return {
          ...common,
          kind: 'pi-session',
          targetWorkspaceId: workspaceId,
          targetProjectId: effectiveProjectId,
        };
      case 'pi-models':
        return { ...common, kind: 'pi-models' };
      case 'model-profile':
      case 'profile':
        return {
          ...common,
          kind: effectiveKind,
          ...(workspaceId === '' ? {} : { targetWorkspaceId: workspaceId }),
        };
      case 'prompt':
        if (workspaceId === '') {
          return null;
        }
        return { ...common, kind: 'prompt', targetWorkspaceId: workspaceId };
      default:
        return null;
    }
  }

  async function pickFile(): Promise<void> {
    invalidateImport();
    let copiedUris: string[] = [];
    try {
      const result = await getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) {
        return;
      }
      // With copyToCacheDirectory: true every asset.uri is an app-cache copy
      // created for this selection; the original user file is never touched.
      // Track every copied URI immediately so unmount cleanup can remove any
      // still-pending copy, then delete it in finally on success or failure.
      copiedUris = [...new Set(result.assets.map((asset) => asset.uri))];
      for (const uri of copiedUris) {
        pendingCopiedUrisRef.current.add(uri);
      }
      const asset = result.assets[0];
      if (asset === undefined) {
        return;
      }
      const bytes = new Uint8Array(await new ExpoFile(asset.uri).bytes());
      setPicked({ name: asset.name, bytes });
      setFormatChoice('auto');
    } catch {
      setImportError(t('transfer.nativeImportUnavailable'));
    } finally {
      for (const uri of copiedUris) {
        deleteCopiedCacheUri(uri);
        pendingCopiedUrisRef.current.delete(uri);
      }
    }
  }

  async function handleImportPreview(): Promise<void> {
    const request = buildRequest();
    if (storage === null || request === null) {
      setImportError(t('transfer.failed'));
      return;
    }
    setBusy(true);
    invalidateImport();
    try {
      const result = await previewImport(storage.store, request);
      if (result.ok) {
        setImportPreview(result.value);
      } else {
        setImportError(errorText(result.error));
      }
    } catch (error) {
      setImportError(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleImportConfirm(): Promise<void> {
    const request = buildRequest();
    if (
      storage === null ||
      request === null ||
      importPreview === null ||
      !importPreview.canCommit
    ) {
      return;
    }
    setBusy(true);
    setImportError(null);
    try {
      const result = await confirmImport(storage.store, { ...request, confirmed: true });
      if (!result.ok) {
        setImportError(errorText(result.error));
        return;
      }
      setImportStatus(t('transfer.imported'));
      setImportPreview(null);
      await reload();
    } catch (error) {
      setImportError(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleExportPreview(): Promise<void> {
    if (storage === null || workspaceId === '') {
      return;
    }
    setBusy(true);
    setExportError(null);
    setExportStatus(null);
    try {
      const result = await previewWorkspaceArchive(storage.store, {
        workspaceId,
        ...(includeAttachments ? { includeAttachments: true } : {}),
      });
      if (result.ok) {
        setExportPreview(result.value);
      } else {
        setExportPreview(null);
        setExportError(errorText(result.error));
      }
    } catch (error) {
      setExportError(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleExportSave(): Promise<void> {
    if (
      storage === null ||
      workspaceId === '' ||
      exportPreview === null ||
      exportSavingRef.current
    ) {
      return;
    }
    exportSavingRef.current = true;
    setBusy(true);
    setExportError(null);
    setExportStatus(null);
    try {
      const result = await saveWorkspaceArchiveToChosenDirectory(
        storage.store,
        createExpoNativeArchiveSavePort(),
        {
          workspaceId,
          includeAttachments,
          confirmed: true,
        },
      );
      switch (result.status) {
        case 'saved':
          setExportStatus(t('transfer.saved'));
          setExportPreview(null);
          break;
        case 'cancelled':
          setExportStatus(t('transfer.cancelled'));
          break;
        case 'conflict':
          setExportError(t('transfer.conflict'));
          break;
        case 'picker-unavailable':
        case 'folder-unavailable':
          setExportError(t('transfer.folderUnavailable'));
          break;
        case 'write-failed':
        case 'verification-failed':
          setExportError(t('transfer.writeFailed'));
          break;
        case 'export-failed':
        case 'invalid-request':
          setExportPreview(null);
          setExportError(t('transfer.failed'));
          break;
      }
    } catch {
      setExportError(t('transfer.failed'));
    } finally {
      exportSavingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Screen scroll>
      <View style={styles.header}>
        <Heading level={1}>{t('transfer.title')}</Heading>
        <SecondaryButton label={t('memory.back')} onPress={() => router.back()} />
      </View>
      <BodyText muted>{t('transfer.noWrites')}</BodyText>

      <Panel style={styles.stack}>
        <Heading level={2}>{t('transfer.importSection')}</Heading>
        <SecondaryButton
          label={t('transfer.selectFile')}
          disabled={busy}
          onPress={() => void pickFile()}
        />
        {picked !== null ? (
          <BodyText>
            {basename(picked.name)} · {String(picked.bytes.length)} bytes
          </BodyText>
        ) : null}
        {picked !== null ? (
          <View style={styles.row}>
            {(
              ['auto', 'workspace-archive', 'pi-session', 'pi-models', 'profile', 'prompt'] as const
            ).map((choice) => (
              <Pressable
                key={choice}
                accessibilityRole="button"
                accessibilityState={{ selected: formatChoice === choice }}
                onPress={() => {
                  setFormatChoice(choice);
                  invalidateImport();
                }}
                style={[styles.chip, formatChoice === choice ? styles.chipActive : null]}
              >
                <Text style={styles.chipText}>{choice}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <BodyText muted>{t('transfer.targetWorkspace')}</BodyText>
        <View style={styles.row}>
          {workspaces.map((workspace) => (
            <Pressable
              key={workspace.document.workspace_id}
              accessibilityRole="button"
              accessibilityState={{ selected: workspaceId === workspace.document.workspace_id }}
              onPress={() => {
                setWorkspaceId(workspace.document.workspace_id);
                setProjectId(workspace.document.defaultProjectId);
                invalidateImport();
              }}
              style={[
                styles.chip,
                workspaceId === workspace.document.workspace_id ? styles.chipActive : null,
              ]}
            >
              <Text style={styles.chipText}>{workspace.document.name}</Text>
            </Pressable>
          ))}
        </View>
        <BodyText muted>{t('transfer.targetProject')}</BodyText>
        <View style={styles.row}>
          {projects.map((project) => (
            <Pressable
              key={project.id}
              accessibilityRole="button"
              accessibilityState={{ selected: effectiveProjectId === project.id }}
              onPress={() => {
                setProjectId(project.id);
                invalidateImport();
              }}
              style={[styles.chip, effectiveProjectId === project.id ? styles.chipActive : null]}
            >
              <Text style={styles.chipText}>{project.name}</Text>
            </Pressable>
          ))}
        </View>
        <BodyText muted>{t('transfer.conflictPolicy')}</BodyText>
        <View style={styles.row}>
          {(['reject', 'new-ids', 'replace'] as const).map((policy) => (
            <Pressable
              key={policy}
              accessibilityRole="button"
              accessibilityState={{ selected: conflictPolicy === policy }}
              onPress={() => {
                setConflictPolicy(policy);
                invalidateImport();
              }}
              style={[styles.chip, conflictPolicy === policy ? styles.chipActive : null]}
            >
              <Text style={styles.chipText}>{policy}</Text>
            </Pressable>
          ))}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: includeAttachments }}
          onPress={() => {
            setIncludeAttachments((current) => !current);
            invalidateImport();
          }}
          style={[styles.chip, includeAttachments ? styles.chipActive : null]}
        >
          <Text style={styles.chipText}>{t('transfer.includeAttachments')}</Text>
        </Pressable>
        <BodyText muted>{t('transfer.includeAttachmentsHint')}</BodyText>
        <View style={styles.row}>
          <PrimaryButton
            label={t('transfer.importPreview')}
            disabled={busy || picked === null}
            onPress={() => void handleImportPreview()}
          />
          <SecondaryButton
            label={t('transfer.importConfirm')}
            disabled={busy || importPreview === null || !importPreview.canCommit}
            onPress={() => void handleImportConfirm()}
          />
        </View>
        {importError !== null ? <AlertText>{importError}</AlertText> : null}
        {importStatus !== null ? <StatusText>{importStatus}</StatusText> : null}
        {importPreview !== null ? (
          <View style={styles.stack}>
            <BodyText muted>{t('transfer.previewTitle')}</BodyText>
            <BodyText>
              {importPreview.kind} · {importPreview.sourceName} · conflicts{' '}
              {String(importPreview.conflicts.length)}
            </BodyText>
            {importPreview.summary.workspace !== undefined ? (
              <BodyText>
                {importPreview.summary.workspace.name}: projects{' '}
                {String(importPreview.summary.workspace.projectCount)} · sessions{' '}
                {String(importPreview.summary.workspace.sessionCount)} · memory{' '}
                {String(importPreview.summary.workspace.memoryCount)} · providers{' '}
                {String(importPreview.summary.workspace.providerCount)} · models{' '}
                {String(importPreview.summary.workspace.modelCount)}
              </BodyText>
            ) : null}
            {importPreview.summary.sessions?.map((session) => (
              <BodyText key={session.id}>
                session {session.title} · {session.id} · opaque {String(session.opaqueLineCount)}
              </BodyText>
            ))}
            {importPreview.summary.projects?.map((project) => (
              <BodyText key={project.id}>
                project {project.name} · {project.id} · {String(project.sessionCount)} chats
              </BodyText>
            ))}
            {importPreview.summary.memories?.map((memory) => (
              <BodyText key={memory.id}>
                memory {memory.title} · {memory.id}
              </BodyText>
            ))}
            {importPreview.conflicts.map((conflict) => (
              <AlertText key={`${conflict.kind}:${conflict.id}:${conflict.reason}`}>
                {conflict.kind} {conflict.id} ({conflict.reason})
              </AlertText>
            ))}
            {importPreview.warnings.map((warning) => (
              <BodyText key={warning} muted>
                {warning}
              </BodyText>
            ))}
            {importPreview.summary.attachments !== undefined ? (
              <BodyText muted>
                attachments {String(importPreview.summary.attachments.presentCount)} ·{' '}
                {importPreview.summary.attachments.included ? 'included' : 'excluded'} ·{' '}
                {String(importPreview.summary.attachments.totalBytes)} bytes
              </BodyText>
            ) : null}
          </View>
        ) : null}
      </Panel>

      <Panel style={styles.stack}>
        <Heading level={2}>{t('transfer.exportSection')}</Heading>
        <BodyText muted>{t('transfer.saveHint')}</BodyText>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: includeAttachments }}
          onPress={() => {
            setIncludeAttachments((current) => !current);
          }}
          style={[styles.chip, includeAttachments ? styles.chipActive : null]}
        >
          <Text style={styles.chipText}>{t('transfer.includeAttachments')}</Text>
        </Pressable>
        <View style={styles.row}>
          <SecondaryButton
            label={t('transfer.exportPreview')}
            disabled={busy || workspaceId === ''}
            onPress={() => void handleExportPreview()}
          />
          <SecondaryButton
            label={t('transfer.saveWorkspace')}
            disabled={busy || exportPreview === null}
            onPress={() => void handleExportSave()}
          />
        </View>
        {exportError !== null ? <AlertText>{exportError}</AlertText> : null}
        {exportStatus !== null ? <StatusText>{exportStatus}</StatusText> : null}
        {exportPreview !== null ? (
          <View style={styles.stack}>
            <BodyText muted>{t('transfer.previewTitle')}</BodyText>
            <BodyText>
              {exportPreview.workspaceName} · files {String(exportPreview.files.length)} ·{' '}
              {String(exportPreview.uncompressedBytes)} bytes
            </BodyText>
            <BodyText muted>{t('transfer.leavesEncryption')}</BodyText>
            <BodyText>
              {exportPreview.secrets.secretRefsIncluded
                ? t('transfer.secretsRefs')
                : t('transfer.secretsNone')}
            </BodyText>
            <BodyText muted>{t('transfer.scanClean')}</BodyText>
            {exportPreview.files.map((file) => (
              <BodyText key={file.path}>
                {file.path} · {String(file.bytes)} bytes
              </BodyText>
            ))}
            <BodyText muted>
              attachments {String(exportPreview.attachmentOption.includedCount)} included ·{' '}
              {String(exportPreview.attachmentOption.availableCount)} available ·{' '}
              {String(exportPreview.attachmentOption.totalBytes)} bytes
            </BodyText>
          </View>
        ) : null}
      </Panel>
    </Screen>
  );
}

const buildStyles = (color: Palette) =>
  StyleSheet.create({
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tokens.space.md,
    },
    stack: {
      gap: tokens.space.sm,
      marginBottom: tokens.space.md,
    },
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: tokens.space.sm,
    },
    chip: {
      paddingVertical: tokens.space.xs,
      paddingHorizontal: tokens.space.sm,
      borderRadius: tokens.radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.border,
      backgroundColor: color.surface,
    },
    chipActive: {
      borderColor: color.accent,
      backgroundColor: color.surfaceRaised,
    },
    chipText: {
      color: color.text,
      fontSize: tokens.font.sizeSm,
    },
  });
