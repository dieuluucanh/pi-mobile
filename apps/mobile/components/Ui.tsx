/**
 * Shared mobile UI primitives.
 *
 * Every screen composes these small accessible building blocks instead of
 * repeating styles or hard-coding a role. Labels always come from the shared
 * message catalog at the call site; these components render the text they are
 * given and never invent product copy.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  findNodeHandle,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { tokens } from '../tokens';

export interface ScreenProps {
  readonly children: ReactNode;
  readonly scroll?: boolean;
  readonly style?: StyleProp<ViewStyle>;
}

/** A safe-area screen with the product background. */
export function Screen({ children, scroll = false, style }: ScreenProps) {
  const content = <View style={[styles.screenBody, style]}>{children}</View>;
  return (
    <SafeAreaView style={styles.screen}>
      {scroll ? (
        <ScrollView contentContainerStyle={styles.screenScroll} keyboardShouldPersistTaps="handled">
          {content}
        </ScrollView>
      ) : (
        content
      )}
    </SafeAreaView>
  );
}

/** A raised surface grouping related controls. */
export function Panel({
  children,
  style,
}: {
  readonly children: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
}) {
  return <View style={[styles.panel, style]}>{children}</View>;
}

/** A heading with the platform header role. */
export function Heading({
  children,
  level = 2,
}: {
  readonly children: ReactNode;
  readonly level?: 1 | 2 | 3;
}) {
  const style = level === 1 ? styles.title : level === 2 ? styles.heading : styles.subheading;
  return (
    <Text accessibilityRole="header" style={style}>
      {children}
    </Text>
  );
}

/** Body copy; `muted` is used for secondary and empty-state text. */
export function BodyText({
  children,
  muted = false,
}: {
  readonly children: ReactNode;
  readonly muted?: boolean;
}) {
  return <Text style={[styles.body, muted ? styles.muted : null]}>{children}</Text>;
}

/** A compact status chip. */
export function Chip({ children }: { readonly children: ReactNode }) {
  return (
    <View style={styles.chip}>
      <Text style={styles.chipText}>{children}</Text>
    </View>
  );
}

/** An error message announced by the screen reader. */
export function AlertText({ children }: { readonly children: ReactNode }) {
  return (
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.alert}>
      {children}
    </Text>
  );
}

/** A non-error status message. */
export function StatusText({ children }: { readonly children: ReactNode }) {
  return (
    <Text accessibilityLiveRegion="polite" style={styles.status}>
      {children}
    </Text>
  );
}

/** A busy indicator with an accessible label. */
export function Loading({ label }: { readonly label: string }) {
  return (
    <View style={styles.loading} accessibilityRole="progressbar" accessibilityLabel={label}>
      <ActivityIndicator color={tokens.color.accent} />
      <Text style={styles.muted}>{label}</Text>
    </View>
  );
}

interface ActionButtonProps {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly style?: StyleProp<ViewStyle>;
}

function ActionButton({
  label,
  onPress,
  disabled = false,
  busy = false,
  style,
}: ActionButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        style,
        pressed ? styles.buttonPressed : null,
        disabled || busy ? styles.buttonDisabled : null,
      ]}
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

/** The primary action on a screen. */
export function PrimaryButton(props: ActionButtonProps) {
  return <ActionButton {...props} style={[styles.buttonPrimary, props.style]} />;
}

/** A neutral secondary action. */
export function SecondaryButton(props: ActionButtonProps) {
  return <ActionButton {...props} />;
}

/** A destructive action; callers still confirm before invoking it. */
export function DangerButton(props: ActionButtonProps) {
  return <ActionButton {...props} style={[styles.buttonDanger, props.style]} />;
}

interface FieldProps {
  readonly label: string;
  readonly children: ReactNode;
  readonly error?: string | undefined;
}

/** A labelled form field; the label is passed to the input by the caller. */
export function Field({ label, children, error }: FieldProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {children}
      {error === undefined ? null : <AlertText>{error}</AlertText>}
    </View>
  );
}

export interface AppTextInputProps extends TextInputProps {
  readonly label: string;
  readonly inputRef?: React.RefObject<TextInput | null>;
}

/** A themed text input that always carries an accessibility label. */
export function AppTextInput({ label, inputRef, style, ...props }: AppTextInputProps) {
  return (
    <TextInput
      ref={inputRef}
      accessibilityLabel={label}
      placeholderTextColor={tokens.color.textMuted}
      style={[styles.input, style]}
      {...props}
    />
  );
}

/**
 * Move accessibility focus to an element.
 *
 * The returned ref is attached to the target; focus moves whenever `focusKey`
 * changes, so a screen can re-announce a heading after an error or a route
 * change.
 */
export function useAccessibilityFocus<T extends View>(focusKey: string) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const node = findNodeHandle(ref.current);
    if (node !== null) {
      AccessibilityInfo.setAccessibilityFocus(node);
    }
  }, [focusKey]);
  return ref;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: tokens.color.background,
  },
  screenScroll: {
    flexGrow: 1,
  },
  screenBody: {
    flex: 1,
    gap: tokens.space.lg,
    padding: tokens.space.lg,
  },
  panel: {
    gap: tokens.space.md,
    padding: tokens.space.lg,
    borderRadius: tokens.radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: tokens.color.border,
    backgroundColor: tokens.color.surface,
  },
  title: {
    color: tokens.color.text,
    fontSize: tokens.font.sizeXl,
    fontWeight: '700',
  },
  heading: {
    color: tokens.color.text,
    fontSize: tokens.font.sizeLg,
    fontWeight: '600',
  },
  subheading: {
    color: tokens.color.text,
    fontSize: tokens.font.sizeMd,
    fontWeight: '600',
  },
  body: {
    color: tokens.color.text,
    fontSize: tokens.font.sizeMd,
  },
  muted: {
    color: tokens.color.textMuted,
    fontSize: tokens.font.sizeMd,
  },
  chip: {
    alignSelf: 'flex-start',
    paddingHorizontal: tokens.space.sm,
    paddingVertical: tokens.space.xs,
    borderRadius: tokens.radius.pill,
    backgroundColor: tokens.color.surfaceRaised,
  },
  chipText: {
    color: tokens.color.accent,
    fontSize: tokens.font.sizeSm,
    fontWeight: '600',
  },
  alert: {
    color: tokens.color.danger,
    fontSize: tokens.font.sizeMd,
  },
  status: {
    color: tokens.color.success,
    fontSize: tokens.font.sizeMd,
  },
  loading: {
    alignItems: 'center',
    gap: tokens.space.sm,
    padding: tokens.space.xl,
  },
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
    paddingHorizontal: tokens.space.lg,
    paddingVertical: tokens.space.sm,
    borderRadius: tokens.radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: tokens.color.border,
    backgroundColor: tokens.color.surfaceRaised,
  },
  buttonPrimary: {
    backgroundColor: tokens.color.accent,
    borderColor: tokens.color.accent,
  },
  buttonDanger: {
    backgroundColor: tokens.color.dangerSurface,
    borderColor: tokens.color.danger,
  },
  buttonPressed: {
    opacity: 0.75,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  buttonText: {
    color: tokens.color.text,
    fontSize: tokens.font.sizeMd,
    fontWeight: '600',
  },
  field: {
    gap: tokens.space.xs,
  },
  fieldLabel: {
    color: tokens.color.textMuted,
    fontSize: tokens.font.sizeSm,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  input: {
    minHeight: 44,
    paddingHorizontal: tokens.space.md,
    paddingVertical: tokens.space.sm,
    borderRadius: tokens.radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: tokens.color.border,
    backgroundColor: tokens.color.background,
    color: tokens.color.text,
    fontSize: tokens.font.sizeMd,
  },
});

export const textStyles = {
  heading: styles.heading,
  body: styles.body,
  muted: styles.muted,
} satisfies Record<string, TextStyle>;
