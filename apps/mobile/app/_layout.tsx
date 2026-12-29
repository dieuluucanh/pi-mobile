import { Stack } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { StorageProvider, useStorageContext } from '../components/StorageProvider';
import { VaultGate } from '../components/VaultGate';

/**
 * Root layout: one storage composition for every route.
 *
 * Navigation semantics match the web shell (task 3.2): the workspace and
 * session routes form the card stack, while Memory and Providers are MODAL
 * sheets — opening one keeps the screen underneath (chat history, draft and
 * any in-flight turn) mounted, exactly like the web dialog sheets. Back
 * unwinds the top sheet first, then the stack.
 */
function NativeStack() {
  const { storage, vaultState } = useStorageContext();
  // A manual lock invalidates every decrypted route, not just the index. The
  // route stack unmounts so pending turns and recovered replies cannot remain
  // visible behind the vault gate.
  if (storage !== null && vaultState !== 'unlocked') {
    return <VaultGate />;
  }
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="memory" options={{ presentation: 'modal' }} />
      <Stack.Screen name="providers" options={{ presentation: 'modal' }} />
      <Stack.Screen name="privacy" options={{ presentation: 'modal' }} />
      <Stack.Screen name="transfer" options={{ presentation: 'modal' }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <StorageProvider>
        <NativeStack />
      </StorageProvider>
    </SafeAreaProvider>
  );
}
