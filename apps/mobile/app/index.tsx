import { FOUNDATION_PACKAGE } from '@pi-mobile/core';
import { StyleSheet, Text, View } from 'react-native';

/** A real runtime import from the built foundation package, not a copied string. */
export const FOUNDATION_LABEL = `${FOUNDATION_PACKAGE}::mobile-shell`;

export default function IndexScreen() {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Pi-Mobile</Text>
      <Text>Foundation: {FOUNDATION_LABEL}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  title: {
    fontSize: 24,
    fontWeight: '600',
  },
});
