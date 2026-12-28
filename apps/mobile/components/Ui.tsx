/**
 * Shared mobile UI primitives.
 *
 * Every screen composes these small accessible building blocks instead of
 * repeating styles or hard-coding a role. Labels always come from the shared
 * message catalog at the call site; these components render the text they are
 * given and never invent product copy.
 *
 * Appearance comes from `useTheme()`, which follows the system light/dark
 * scheme live. Styles are built per palette (never blended with opacity), so
 * disabled controls stay readable; all text sizes come from the token table
 * and every surface grows with the platform's font scaling (no fixed pixel
 * heights or clipped line boxes truncate at large accessibility sizes).
 */
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  findNodeHandle,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { paletteFor, resolveScheme, tokens, type ColorScheme, type Palette } from '../tokens';

export interface Theme {
  readonly scheme: ColorScheme;
  readonly palette: Palette;
}

/**
 * The live appearance theme.
 *
 * Follows the system light/dark scheme (`userInterfaceStyle: automatic`) and
 * re-renders when it changes, mirroring the web `matchMedia` listener. The
 * returned palette is the only color source components may use.
 */
export function useTheme(): Theme {
  const scheme = resolveScheme(useColorScheme());
  return { scheme, palette: paletteFor(scheme) };
}

/**
 * Bind a module-level style builder to the live palette.
 *
 * Screens and components pass a pure `(color: Palette) => styles` builder
 * defined once at module scope; the stylesheet is rebuilt only when the
 * system scheme flips, so every surface follows light/dark without a
 * navigation-level provider.
 */
export function usePaletteStyles<T>(build: (color: Palette) => T): T {
  const { palette } = useTheme();
  return useMemo(() => build(palette), [palette, build]);
}

export interface ScreenProps {
  readonly children: ReactNode;
  readonly scroll?: boolean;
  readonly style?: StyleProp<ViewStyle>;
}

/** A safe-area screen with the product background. */
export function Screen({ children, scroll = false, style }: ScreenProps) {
  const styles = useScreenStyles();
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
  const styles = useScreenStyles();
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
  const styles = useScreenStyles();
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
  const styles = useScreenStyles();
  return <Text style={[styles.body, muted ? styles.muted : null]}>{children}</Text>;
}

/** A compact status chip. */
export function Chip({ children }: { readonly children: ReactNode }) {
  const styles = useScreenStyles();
  return (
    <View style={styles.chip}>
      <Text style={styles.chipText}>{children}</Text>
    </View>
  );
}

/** An error message announced by the screen reader. */
export function AlertText({ children }: { readonly children: ReactNode }) {
  const styles = useScreenStyles();
  return (
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.alert}>
      {children}
    </Text>
  );
}

/** A non-error status message. */
export function StatusText({ children }: { readonly children: ReactNode }) {
  const styles = useScreenStyles();
  return (
    <Text accessibilityLiveRegion="polite" style={styles.status}>
      {children}
    </Text>
  );
}

/** A busy indicator with an accessible label. */
export function Loading({ label }: { readonly label: string }) {
  const { palette } = useTheme();
  const styles = useScreenStyles();
  return (
    <View style={styles.loading} accessibilityRole="progressbar" accessibilityLabel={label}>
      <ActivityIndicator color={palette.accent} />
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

type ButtonVariant = 'secondary' | 'primary' | 'danger';

function ActionButton({
  label,
  onPress,
  disabled = false,
  busy = false,
  style,
  variant = 'secondary',
}: ActionButtonProps & { readonly variant?: ButtonVariant }) {
  const styles = useScreenStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        variant === 'primary' ? styles.buttonPrimary : null,
        variant === 'danger' ? styles.buttonDanger : null,
        style,
        pressed ? styles.buttonPressed : null,
        disabled || busy ? styles.buttonDisabled : null,
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          variant === 'primary' ? styles.buttonTextPrimary : null,
          variant === 'danger' ? styles.buttonTextDanger : null,
          disabled || busy ? styles.buttonTextDisabled : null,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** The primary action on a screen. */
export function PrimaryButton(props: ActionButtonProps) {
  return <ActionButton {...props} variant="primary" style={props.style} />;
}

/** A neutral secondary action. */
export function SecondaryButton(props: ActionButtonProps) {
  return <ActionButton {...props} />;
}

/** A destructive action; callers still confirm before invoking it. */
export function DangerButton(props: ActionButtonProps) {
  return <ActionButton {...props} variant="danger" style={props.style} />;
}

interface FieldProps {
  readonly label: string;
  readonly children: ReactNode;
  readonly error?: string | undefined;
}

/** A labelled form field; the label is passed to the input by the caller. */
export function Field({ label, children, error }: FieldProps) {
  const styles = useScreenStyles();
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
  const { palette } = useTheme();
  const styles = useScreenStyles();
  return (
    <TextInput
      ref={inputRef}
      accessibilityLabel={label}
      placeholderTextColor={palette.textMuted}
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

/** Build the shared primitives' stylesheet against one palette. */
const buildScreenStyles = (color: Palette) =>
  StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: color.background,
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
      borderRadius: tokens.radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.border,
      backgroundColor: color.surface,
    },
    title: {
      color: color.text,
      fontSize: tokens.font.sizeXl,
      fontWeight: '700',
    },
    heading: {
      color: color.text,
      fontSize: tokens.font.sizeLg,
      fontWeight: '600',
    },
    subheading: {
      color: color.text,
      fontSize: tokens.font.sizeMd,
      fontWeight: '600',
    },
    body: {
      color: color.text,
      fontSize: tokens.font.sizeMd,
    },
    muted: {
      color: color.textMuted,
      fontSize: tokens.font.sizeMd,
    },
    chip: {
      alignSelf: 'flex-start',
      paddingHorizontal: tokens.space.sm,
      paddingVertical: tokens.space.xs,
      borderRadius: tokens.radius.pill,
      backgroundColor: color.surfaceRaised,
    },
    chipText: {
      color: color.accent,
      fontSize: tokens.font.sizeSm,
      fontWeight: '600',
    },
    alert: {
      color: color.danger,
      fontSize: tokens.font.sizeMd,
    },
    status: {
      color: color.success,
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
      borderColor: color.border,
      backgroundColor: color.surfaceRaised,
    },
    buttonPrimary: {
      backgroundColor: color.accent,
      borderColor: color.accent,
    },
    buttonDanger: {
      backgroundColor: color.dangerSurface,
      borderColor: color.danger,
    },
    buttonPressed: {
      opacity: 0.75,
    },
    /*
     * Disabled controls do not fade with opacity: the explicit disabled tokens
     * keep the label readable while the muted border marks the control inert,
     * matching the web `check:appearance` contract.
     */
    buttonDisabled: {
      borderColor: color.borderDisabled,
      backgroundColor: color.surface,
    },
    buttonText: {
      color: color.text,
      fontSize: tokens.font.sizeMd,
      fontWeight: '600',
    },
    buttonTextPrimary: {
      color: color.accentText,
    },
    buttonTextDanger: {
      color: color.danger,
    },
    buttonTextDisabled: {
      color: color.textDisabled,
    },
    field: {
      gap: tokens.space.xs,
    },
    fieldLabel: {
      color: color.textMuted,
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
      borderColor: color.border,
      backgroundColor: color.surfaceRaised,
      color: color.text,
      fontSize: tokens.font.sizeMd,
    },
  });

/** Memoized, scheme-live stylesheet for the current palette. */
export function useScreenStyles() {
  const { palette } = useTheme();
  return useMemo(() => buildScreenStyles(palette), [palette]);
}
