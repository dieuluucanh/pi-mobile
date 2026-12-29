/**
 * Storage context.
 *
 * One composition per app process: the provider opens the mobile storage (or
 * reports a boot failure), exposes the current vault state and lets a screen
 * re-read it after a create/unlock/reset. Screens never import a platform
 * module; they take the ports from here.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import type { VaultState } from '@pi-mobile/storage';

import { getMobileStorage, type MobileBoot, type MobileStorage } from '../lib/storage';

interface StorageContextValue {
  readonly storage: MobileStorage | null;
  readonly vaultState: VaultState;
  readonly boot: MobileBoot | null;
  readonly bootFailed: boolean;
  /** Re-read the vault state and boot decision after an operation changed it. */
  refreshVaultState(): void;
}

const StorageContext = createContext<StorageContextValue | null>(null);

export function StorageProvider({ children }: { readonly children: ReactNode }) {
  const [storage, setStorage] = useState<MobileStorage | null>(null);
  const [vaultState, setVaultState] = useState<VaultState>('new');
  const [boot, setBoot] = useState<MobileBoot | null>(null);
  const [bootFailed, setBootFailed] = useState(false);

  useEffect(() => {
    let active = true;
    getMobileStorage()
      .then((value) => {
        if (!active) {
          return;
        }
        setStorage(value);
        setVaultState(value.vault.state);
        setBoot(value.boot);
      })
      .catch(() => {
        if (active) {
          setBootFailed(true);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const refreshVaultState = useCallback(() => {
    if (storage !== null) {
      setVaultState(storage.vault.state);
      setBoot(storage.boot);
    }
  }, [storage]);

  const value = useMemo(
    () => ({ storage, vaultState, boot, bootFailed, refreshVaultState }),
    [storage, vaultState, boot, bootFailed, refreshVaultState],
  );

  return <StorageContext.Provider value={value}>{children}</StorageContext.Provider>;
}

/** The storage context; every product screen runs below the provider. */
export function useStorageContext(): StorageContextValue {
  const value = useContext(StorageContext);
  if (value === null) {
    throw new Error('useStorageContext must be used inside StorageProvider');
  }
  return value;
}
