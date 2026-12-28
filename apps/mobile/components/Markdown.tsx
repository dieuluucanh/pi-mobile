/**
 * Safe Markdown renderer (native shell).
 *
 * Renders the pure AST from `parseMarkdown` (@pi-mobile/core) with React
 * Native elements only. There is no HTML surface on this platform and the
 * AST has no markup node kind, so typed HTML shows as literal text. Links
 * are the parser's closed safe set (`http`, `https`, `mailto`); this
 * component re-validates every href and opens ONLY on an explicit press —
 * nothing here fetches anything on its own. There are no images or embeds to
 * load. Long code scrolls inside its own block.
 *
 * Copy controls: no clipboard dependency is installed (adding one needs the
 * dependency review), so code bodies are `selectable` — the platform's own
 * long-press copy gesture — and the web shell carries the button copy
 * control. This is recorded honestly in the acceptance entry.
 */
import { type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Linking from 'expo-linking';
import { isSafeMarkdownHref, parseMarkdown, type MarkdownInline } from '@pi-mobile/core';

import { tokens, type Palette } from '../tokens';
import { usePaletteStyles } from './Ui';

function renderInlines(
  nodes: readonly MarkdownInline[],
  styles: ReturnType<typeof buildStyles>,
  keyBase: string,
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyBase}-${String(index)}`;
    switch (node.kind) {
      case 'text':
        return node.text;
      case 'code':
        return (
          <Text key={key} style={styles.inlineCode}>
            {node.text}
          </Text>
        );
      case 'strong':
        return (
          <Text key={key} style={styles.strong}>
            {renderInlines(node.children, styles, key)}
          </Text>
        );
      case 'em':
        return (
          <Text key={key} style={styles.em}>
            {renderInlines(node.children, styles, key)}
          </Text>
        );
      case 'link':
        if (!isSafeMarkdownHref(node.href)) {
          return renderInlines(node.children, styles, key);
        }
        return (
          <Text
            key={key}
            style={styles.link}
            suppressHighlighting
            onPress={() => {
              // Explicit press only; the href passed the closed scheme check.
              void Linking.openURL(node.href).catch(() => undefined);
            }}
          >
            {renderInlines(node.children, styles, key)}
          </Text>
        );
    }
  });
}

export interface MarkdownProps {
  readonly text: string;
}

/** Render one message body through the same safe closed subset as the web. */
export function Markdown({ text }: MarkdownProps) {
  const styles = usePaletteStyles(buildStyles);
  const blocks = parseMarkdown(text);
  return (
    <View style={styles.stack}>
      {blocks.map((block, index) => {
        const key = `md-${String(index)}`;
        switch (block.kind) {
          case 'heading':
            return (
              <Text
                key={key}
                style={[styles.blockText, block.level <= 2 ? styles.headingTop : styles.heading]}
                accessibilityRole="header"
              >
                {renderInlines(block.children, styles, key)}
              </Text>
            );
          case 'paragraph':
            return (
              <Text key={key} style={styles.blockText}>
                {renderInlines(block.children, styles, key)}
              </Text>
            );
          case 'list':
            return (
              <View key={key} accessibilityRole="list" style={styles.list}>
                {block.items.map((item, itemIndex) => (
                  <Text key={`${key}-${String(itemIndex)}`} style={styles.blockText}>
                    {block.ordered ? `${String(itemIndex + 1)}. ` : '\u2022 '}
                    {renderInlines(item, styles, `${key}-${String(itemIndex)}`)}
                  </Text>
                ))}
              </View>
            );
          case 'code':
            return (
              <ScrollView
                key={key}
                horizontal
                style={styles.codeBlock}
                accessibilityLabel={block.lang ?? undefined}
              >
                <Text style={styles.codeText} selectable>
                  {block.text}
                </Text>
              </ScrollView>
            );
        }
      })}
    </View>
  );
}

const buildStyles = (color: Palette) =>
  StyleSheet.create({
    stack: {
      gap: tokens.space.xs,
    },
    blockText: {
      color: color.text,
      fontSize: tokens.font.sizeMd,
      lineHeight: Math.round(tokens.font.sizeMd * 1.4),
    },
    heading: {
      fontWeight: '700',
      fontSize: tokens.font.sizeLg,
    },
    headingTop: {
      fontWeight: '700',
      fontSize: tokens.font.sizeXl,
    },
    strong: {
      fontWeight: '700',
    },
    em: {
      fontStyle: 'italic',
    },
    inlineCode: {
      fontFamily: 'monospace',
      fontSize: tokens.font.sizeSm,
      backgroundColor: color.surfaceSunken,
    },
    link: {
      color: color.accent,
      textDecorationLine: 'underline',
    },
    list: {
      gap: tokens.space.xs,
      paddingLeft: tokens.space.md,
    },
    codeBlock: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.border,
      borderRadius: tokens.radius.sm,
      backgroundColor: color.surfaceSunken,
      maxHeight: 240,
    },
    codeText: {
      fontFamily: 'monospace',
      fontSize: tokens.font.sizeSm,
      color: color.text,
      padding: tokens.space.sm,
    },
  });
