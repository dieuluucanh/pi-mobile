/**
 * Safe Markdown renderer (web shell).
 *
 * Renders the pure AST from `parseMarkdown` (@pi-mobile/core) to React
 * elements ONLY: there is no `dangerouslySetInnerHTML` and no raw-HTML path
 * anywhere in this file, and the AST itself has no markup node kind, so a
 * person typing HTML sees its literal characters.
 *
 * Links are the parser's closed safe set (`http`, `https`, `mailto`); this
 * component re-validates every href defensively and renders the text as
 * plain text if a href ever fails the check. Anchors carry
 * `rel="noopener noreferrer"` and never a preload/prefetch. There is no
 * image, embed, iframe or preview element to fetch anything: nothing outside
 * the user's own click performs a URL request. Long code scrolls inside its
 * own block (`.code-block`), never sideways into the page, and offers a copy
 * control that reads only the block's own text.
 */
import { useState, type ReactNode } from 'react';
import {
  isSafeMarkdownHref,
  parseMarkdown,
  t,
  type MarkdownBlock,
  type MarkdownInline,
} from '@pi-mobile/core';

function renderInlines(nodes: readonly MarkdownInline[], keyBase: string): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyBase}-${String(index)}`;
    switch (node.kind) {
      case 'text':
        return node.text;
      case 'code':
        return (
          <code key={key} className="md-code">
            {node.text}
          </code>
        );
      case 'strong':
        return <strong key={key}>{renderInlines(node.children, key)}</strong>;
      case 'em':
        return <em key={key}>{renderInlines(node.children, key)}</em>;
      case 'link':
        if (!isSafeMarkdownHref(node.href)) {
          // Defensive: the parser already refused unsafe hrefs. Render text.
          return renderInlines(node.children, key);
        }
        return (
          <a
            key={key}
            href={node.href}
            rel="noopener noreferrer"
            target="_blank"
            className="md-link"
          >
            {renderInlines(node.children, key)}
          </a>
        );
    }
  });
}

/** One fenced block: scrolling is confined to this element, plus copy. */
function CodeBlock({ lang, text }: { readonly lang: string | null; readonly text: string }) {
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('copied');
    } catch {
      setCopied('failed');
    }
  }
  return (
    <div className="code-block" data-lang={lang ?? undefined}>
      <button
        className="button button-small code-copy"
        type="button"
        onClick={() => void copy()}
        aria-label={t('chat.copyCode')}
      >
        {copied === 'copied'
          ? t('chat.codeCopied')
          : copied === 'failed'
            ? t('chat.copyFailed')
            : t('chat.copyCode')}
      </button>
      <pre className="code-scroll">
        <code>{text}</code>
      </pre>
    </div>
  );
}

function renderBlock(block: MarkdownBlock, key: string): ReactNode {
  switch (block.kind) {
    case 'heading': {
      // Transcript headings never outrank the screen's own headings: levels
      // 1/2 render as h3, and every deeper level stays at or below h6.
      const level = Math.min(block.level + 2, 6) as 3 | 4 | 5 | 6;
      const className = `md-heading md-h${String(block.level)}`;
      const children = renderInlines(block.children, key);
      if (level === 3) {
        return (
          <h3 key={key} className={className}>
            {children}
          </h3>
        );
      }
      if (level === 4) {
        return (
          <h4 key={key} className={className}>
            {children}
          </h4>
        );
      }
      if (level === 5) {
        return (
          <h5 key={key} className={className}>
            {children}
          </h5>
        );
      }
      return (
        <h6 key={key} className={className}>
          {children}
        </h6>
      );
    }
    case 'paragraph':
      return (
        <p key={key} className="md-paragraph">
          {renderInlines(block.children, key)}
        </p>
      );
    case 'list': {
      const items = block.items.map((item, index) => (
        <li key={`${key}-${String(index)}`}>{renderInlines(item, `${key}-${String(index)}`)}</li>
      ));
      return block.ordered ? (
        <ol key={key} className="md-list">
          {items}
        </ol>
      ) : (
        <ul key={key} className="md-list">
          {items}
        </ul>
      );
    }
    case 'code':
      return <CodeBlock key={key} lang={block.lang} text={block.text} />;
  }
}

export interface MarkdownProps {
  readonly text: string;
}

/** Render one message body through the safe closed subset. */
export function Markdown({ text }: MarkdownProps) {
  const blocks = parseMarkdown(text);
  return (
    <span className="markdown">
      {blocks.map((block, index) => renderBlock(block, `md-${String(index)}`))}
    </span>
  );
}
