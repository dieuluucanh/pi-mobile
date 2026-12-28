/**
 * Safe Markdown subset (family-chat task 3.2): the pure AST parser only.
 * The shells render this AST with framework elements — never raw HTML.
 */
export {
  isSafeMarkdownHref,
  MARKDOWN_SOURCE_LIMIT,
  parseMarkdown,
  type MarkdownBlock,
  type MarkdownInline,
} from './markdown.js';
