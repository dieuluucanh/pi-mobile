import { Stack } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { StorageProvider } from '../components/StorageProvider';

/** Root layout: one storage composition for every route. */
export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <StorageProvider>
        <Stack screenOptions={{ headerShown: false }} />
      </StorageProvider>
    </SafeAreaProvider>
  );
}
