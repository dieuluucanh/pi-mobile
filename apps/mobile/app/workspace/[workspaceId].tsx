/**
 * Workspace detail: the virtual session list plus session creation.
 *
 * Creating a session snapshots the use-case prompt through
 * `createChatSession`, encodes the Pi payload with the F0 codec and writes it
 * through the repository. No shell code writes a session file.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, Switch, View } from 'react-native';
import {
  buildMemoryContext,
  createChatSession,
  encodeSessionPayload,
  memoryDocumentSource,
  resolveMemoryAccess,
  scanMemoryRecords,
  t,
  type MemoryContext,
  type MessageKey,
  type UseCaseId,
} from '@pi-mobile/core';
import type { StoredWorkspace } from '@pi-mobile/storage';

import { SessionList } from '../../components/SessionList';
import { mobileErrorMessageKey } from '../../components/Errors';
import { useStorageContext } from '../../components/StorageProvider';
import { UseCaseSelector } from '../../components/UseCaseChip';
import {
  AlertText,
  BodyText,
  Heading,
  Loading,
  Panel,
  PrimaryButton,
  Screen,
  SecondaryButton,
  useAccessibilityFocus,
} from '../../components/Ui';
import { createIncognitoSession } from '../../lib/incognito-store';
import { createId, currentTimestamp } from '../../lib/storage';
import { tokens } from '../../tokens';

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function WorkspaceDetailScreen() {
  const params = useLocalSearchParams<{ workspaceId?: string | string[] }>();
  const workspaceId = firstParam(params.workspaceId);
  const { storage, vaultState } = useStorageContext();
  const router = useRouter();
  const [workspace, setWorkspace] = useState<StoredWorkspace | null>(null);
  const [useCaseId, setUseCaseId] = useState<UseCaseId>('general');
  const [includeGlobal, setIncludeGlobal] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const headingRef = useAccessibilityFocus<View>(
    `workspace:${workspaceId ?? 'none'}:${errorKey ?? 'ok'}`,
  );

  const memoryCeiling = workspace?.document.memoryScope ?? 'off';
  const memoryRequest = workspace?.document.memory ?? 'off';
  const memoryAccess = useMemo(
    () =>
      workspace === null
        ? null
        : resolveMemoryAccess({
            config: { memoryScopeCeiling: memoryCeiling },
            workspace: workspace.document,
            requestedScope: memoryRequest,
            includeGlobal,
          }),
    [workspace, memoryCeiling, memoryRequest, includeGlobal],
  );
  // "Policy allows" means the request would reach global if explicitly
  // included; the toggle itself still defaults off.
  const globalAllowed = useMemo(
    () =>
      workspace !== null &&
      resolveMemoryAccess({
        config: { memoryScopeCeiling: memoryCeiling },
        workspace: workspace.document,
        requestedScope: memoryRequest,
        includeGlobal: true,
      }).canReadGlobal,
    [workspace, memoryCeiling, memoryRequest],
  );

  const loadWorkspace = useCallback(async (): Promise<void> => {
    if (storage === null || workspaceId === undefined) {
      return;
    }
    setWorkspace(await storage.store.get(workspaceId));
  }, [storage, workspaceId]);

  useEffect(() => {
    if (storage !== null && vaultState === 'unlocked' && workspaceId !== undefined) {
      void loadWorkspace().catch((error: unknown) => {
        setErrorKey(mobileErrorMessageKey(error));
      });
    }
  }, [storage, vaultState, workspaceId, loadWorkspace]);

  /**
   * One bounded memory read for the next chat. With global inclusion the refs
   * span every workspace but only global summaries and this workspace's own
   * records are kept; other workspaces' records are decrypted transiently and
   * discarded.
   */
  async function collectMemoryContext(workspaceId: string): Promise<MemoryContext | null> {
    if (storage === null || memoryAccess === null || memoryAccess.scope === 'off') {
      return null;
    }
    const refs = memoryAccess.canReadGlobal
      ? await storage.store.listMemoryRefs()
      : await storage.store.listMemoryRefs(workspaceId);
    const scanned = await scanMemoryRecords(memoryDocumentSource(storage.store, refs));
    const result = memoryAccess.canReadGlobal
      ? {
          ...scanned,
          summaries: scanned.summaries.filter(
            (summary) => summary.scope.kind === 'global' || summary.ref.workspaceId === workspaceId,
          ),
          unreadable: scanned.unreadable.filter((entry) => entry.ref.workspaceId === workspaceId),
        }
      : scanned;
    return buildMemoryContext(result);
  }

  function handleCreateSession(): void {
    if (storage === null || workspace === null || workspaceId === undefined) {
      return;
    }
    setBusy(true);
    setErrorKey(null);
    void (async () => {
      try {
        const sessionId = createId();
        const now = currentTimestamp();
        const memory = await collectMemoryContext(workspaceId);
        const chat = createChatSession({
          workspace: workspace.document,
          useCaseId,
          sessionId,
          createdAt: now,
          memory,
        });
        const encoded = encodeSessionPayload(chat.payload);
        if (!encoded.ok) {
          throw new Error('new chat payload could not be encoded');
        }
        await storage.store.createSession({
          workspaceId,
          sessionId,
          payload: encoded.value,
          now,
        });
        setRefreshToken((value) => value + 1);
        router.push(
          `/session/${workspaceId}/${sessionId}${memory?.truncated === true ? '?memoryTruncated=1' : ''}`,
        );
      } catch (error) {
        setErrorKey(mobileErrorMessageKey(error));
      } finally {
        setBusy(false);
      }
    })();
  }

  /**
   * Start an ephemeral chat: the payload lives in the module-level incognito
   * store, no session row is created and no memory is read.
   */
  function handleIncognitoSession(): void {
    if (workspace === null || workspaceId === undefined) {
      return;
    }
    setErrorKey(null);
    try {
      const sessionId = createId();
      const chat = createChatSession({
        workspace: workspace.document,
        useCaseId,
        sessionId,
        createdAt: currentTimestamp(),
        incognito: true,
      });
      createIncognitoSession(workspaceId, chat.payload);
      router.push(`/session/${workspaceId}/${sessionId}?incognito=1`);
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    }
  }

  if (vaultState !== 'unlocked') {
    return <Redirect href="/" />;
  }
  if (workspaceId === undefined) {
    return <Redirect href="/workspace" />;
  }

  return (
    <Screen scroll>
      <View style={styles.header}>
        <View ref={headingRef} accessible accessibilityRole="header">
          <Heading level={1}>{workspace?.document.name ?? t('workspace.select')}</Heading>
        </View>
        <View style={styles.headerActions}>
          <SecondaryButton
            label={t('memory.title')}
            onPress={() => {
              router.push(`/memory?workspaceId=${workspaceId}`);
            }}
          />
          <SecondaryButton label={t('common.cancel')} onPress={() => router.back()} />
        </View>
      </View>

      {errorKey === null ? null : <AlertText>{t(errorKey)}</AlertText>}

      {workspace === null ? (
        <Loading label={t('session.listLabel')} />
      ) : (
        <>
          <Panel>
            <SessionList
              workspaceId={workspaceId}
              repository={storage!.store}
              activeSessionId={null}
              refreshToken={refreshToken}
              onSelect={(sessionId) => {
                router.push(`/session/${workspaceId}/${sessionId}`);
              }}
            />
          </Panel>

          <Panel>
            <Heading level={2}>{t('session.create')}</Heading>
            <BodyText muted>{t('chat.empty')}</BodyText>
            <UseCaseSelector
              value={useCaseId}
              disabled={busy}
              onChange={(id) => {
                setUseCaseId(id);
              }}
            />
            {globalAllowed ? (
              <View style={styles.inline}>
                <BodyText>{t('memory.includeGlobal')}</BodyText>
                <Switch
                  accessibilityLabel={t('memory.includeGlobal')}
                  value={includeGlobal}
                  disabled={busy}
                  onValueChange={setIncludeGlobal}
                />
              </View>
            ) : null}
            <View style={styles.headerActions}>
              <PrimaryButton
                label={t('session.create')}
                busy={busy}
                onPress={handleCreateSession}
              />
              <SecondaryButton label={t('chat.incognitoNew')} onPress={handleIncognitoSession} />
            </View>
            <BodyText muted>{t('chat.incognitoHint')}</BodyText>
          </Panel>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.space.md,
  },
  headerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.space.sm,
  },
  inline: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.space.md,
  },
});
