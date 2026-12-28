/**
 * Safe Markdown subset tests (family-chat task 3.2).
 *
 * The negative controls matter most: a script, an image, an iframe, any raw
 * HTML, any dangerous href must never enter the AST in a renderable form —
 * and a person typing HTML must see its literal characters.
 */
import { describe, expect, it } from 'vitest';
import {
  isSafeMarkdownHref,
  MARKDOWN_SOURCE_LIMIT,
  parseMarkdown,
  type MarkdownBlock,
  type MarkdownInline,
} from './markdown.js';

/** Every text a tree contains, in order — the "what a reader sees" probe. */
function inlineText(nodes: readonly MarkdownInline[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case 'text':
          return node.text;
        case 'code':
          return node.text;
        case 'strong':
        case 'em':
        case 'link':
          return inlineText(node.children);
      }
    })
    .join('');
}

function blockText(block: MarkdownBlock): string {
  switch (block.kind) {
    case 'heading':
    case 'paragraph':
      return inlineText(block.children);
    case 'list':
      return block.items.map(inlineText).join('\n');
    case 'code':
      return block.text;
  }
}

/** Every node kind anywhere in the AST (the closed-kind probe). */
function allKinds(blocks: readonly MarkdownBlock[]): Set<string> {
  const kinds = new Set<string>();
  const walkInlines = (nodes: readonly MarkdownInline[]): void => {
    for (const node of nodes) {
      kinds.add(node.kind);
      if (node.kind === 'strong' || node.kind === 'em' || node.kind === 'link') {
        walkInlines(node.children);
      }
    }
  };
  for (const block of blocks) {
    kinds.add(block.kind);
    if (block.kind === 'heading' || block.kind === 'paragraph') {
      walkInlines(block.children);
    }
    if (block.kind === 'list') {
      for (const item of block.items) {
        walkInlines(item);
      }
    }
  }
  return kinds;
}

/** All links anywhere in the tree. */
function collectLinks(blocks: readonly MarkdownBlock[]): readonly string[] {
  const hrefs: string[] = [];
  const walkInlines = (nodes: readonly MarkdownInline[]): void => {
    for (const node of nodes) {
      if (node.kind === 'link') {
        hrefs.push(node.href);
        walkInlines(node.children);
      } else if (node.kind === 'strong' || node.kind === 'em') {
        walkInlines(node.children);
      }
    }
  };
  for (const block of blocks) {
    if (block.kind === 'heading' || block.kind === 'paragraph') {
      walkInlines(block.children);
    }
    if (block.kind === 'list') {
      for (const item of block.items) {
        walkInlines(item);
      }
    }
  }
  return hrefs;
}

describe('parseMarkdown — the closed subset', () => {
  it('parses headings by level with inline text', () => {
    const blocks = parseMarkdown('# One\n\n### Three with **bold**');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ kind: 'heading', level: 1 });
    expect(blockText(blocks[0]!)).toBe('One');
    expect(blocks[1]).toMatchObject({ kind: 'heading', level: 3 });
    expect(allKinds(blocks)).toContain('strong');
  });

  it('parses emphasis and inline code without HTML', () => {
    const blocks = parseMarkdown('a **b** c *d* e `f` g');
    expect(blocks).toHaveLength(1);
    const kinds = allKinds(blocks);
    expect(kinds.has('strong')).toBe(true);
    expect(kinds.has('em')).toBe(true);
    expect(kinds.has('code')).toBe(true);
    expect(blockText(blocks[0]!)).toBe('a b c d e f g');
  });

  it('parses flat unordered and ordered lists', () => {
    const blocks = parseMarkdown('- one\n- two\n\n1. first\n2. second');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      kind: 'list',
      ordered: false,
      items: [expect.anything(), expect.anything()],
    });
    expect(blocks[1]).toMatchObject({ kind: 'list', ordered: true });
    expect(blockText(blocks[0]!)).toBe('one\ntwo');
  });

  it('parses a closed fence with its language and literal body', () => {
    const blocks = parseMarkdown('```ts\nconst x = 1;\n<b>not html</b>\n```');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ kind: 'code', lang: 'ts' });
    expect(blockText(blocks[0]!)).toBe('const x = 1;\n<b>not html</b>');
  });

  it('parses safe links only', () => {
    const blocks = parseMarkdown(
      '[a](https://example.test/p?q=1) [b](http://plain.test) [c](mailto:home@house.test)',
    );
    expect(collectLinks(blocks)).toEqual([
      'https://example.test/p?q=1',
      'http://plain.test',
      'mailto:home@house.test',
    ]);
  });
});

describe('parseMarkdown — refusals (negative controls)', () => {
  const hostileSources: readonly (readonly [string, string])[] = [
    ['script tag', '<script>alert(1)</script>'],
    ['img onerror', '<img src=x onerror=alert(1)>'],
    ['iframe', '<iframe src="https://evil.test"></iframe>'],
    ['svg onload', '<svg onload=alert(1)>'],
    ['anchor with js', '<a href="javascript:alert(1)">x</a>'],
    ['comment', '<!-- hidden -->'],
  ];

  for (const [name, source] of hostileSources) {
    it(`renders raw ${name} as literal text, never markup`, () => {
      const blocks = parseMarkdown(source);
      // Only text-bearing paragraph nodes exist: no html/image/embed kind.
      const kinds = allKinds(blocks);
      for (const kind of kinds) {
        expect(['text', 'strong', 'em', 'code', 'link', 'paragraph']).toContain(kind);
      }
      // The reader sees the exact characters they typed.
      expect(blockText(blocks[0]!)).toBe(source);
    });
  }

  it('drops dangerous hrefs; the original markup text stays visible', () => {
    const blocks = parseMarkdown(
      [
        '[x](javascript:alert(1))',
        '[y](JaVaScRiPt:alert(1))',
        '[z](data:text/html;base64,PHNjcmlwdD4=)',
        '[w](//evil.test/p)',
        '[v](/relative)',
        '[u](java\tscript:alert(1))',
      ].join(' '),
    );
    expect(collectLinks(blocks)).toEqual([]);
    const text = blockText(blocks[0]!);
    expect(text).toContain('[x](javascript:alert(1))');
    expect(text).toContain('[z](data:text/html;base64,PHNjcmlwdD4=)');
    expect(text).toContain('[v](/relative)');
  });

  it('degrades an unclosed fence to text (fence characters included)', () => {
    const blocks = parseMarkdown('```js\nnever closed\nstill here');
    expect(allKinds(blocks).has('code')).toBe(false);
    expect(blockText(blocks[0]!)).toBe('```js\nnever closed\nstill here');
  });

  it('degrades tables and block quotes to text', () => {
    const blocks = parseMarkdown('| a | b |\n|---|---|\n| 1 | 2 |\n\n> quoted');
    expect(allKinds(blocks)).toEqual(new Set(['paragraph', 'text']));
    expect(blockText(blocks[0]!)).toContain('| a | b |');
    expect(blockText(blocks[1]!)).toBe('> quoted');
  });

  it('treats an image as an exclamation mark plus the link rules', () => {
    const remote = parseMarkdown('![alt](https://cdn.test/pic.png)');
    // No image node kind exists; at most it is a safe external LINK whose
    // reader-visible text is the alt — nothing can load an image.
    expect(allKinds(remote).has('paragraph')).toBe(true);
    expect(blockText(remote[0]!)).toBe('!alt');
    const data = parseMarkdown('![alt](data:image/png;base64,AAAA)');
    expect(collectLinks(data)).toEqual([]);
    expect(blockText(data[0]!)).toBe('![alt](data:image/png;base64,AAAA)');
  });

  it('refuses an over-long source with RangeError instead of guessing', () => {
    expect(() => parseMarkdown('x'.repeat(MARKDOWN_SOURCE_LIMIT + 1))).toThrow(RangeError);
  });

  it('freezes the tree so a shell cannot mutate the parse result', () => {
    const blocks = parseMarkdown('hello **world**');
    expect(Object.isFrozen(blocks)).toBe(true);
    const paragraph = blocks[0]!;
    expect(paragraph.kind).toBe('paragraph');
    if (paragraph.kind === 'paragraph') {
      expect(Object.isFrozen(paragraph.children)).toBe(true);
    }
  });
});

describe('isSafeMarkdownHref', () => {
  it.each(['https://a.test', 'http://a.test', 'mailto:a@b.test', 'HTTPS://A.TEST'])(
    'allows %s',
    (href) => {
      expect(isSafeMarkdownHref(href)).toBe(true);
    },
  );

  it.each([
    '',
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,x',
    'file:///etc/passwd',
    'ftp://a.test',
    '//a.test',
    '/relative',
    'https://a.test/has space',
    'https://a.test/\u0001',
    'java\u0009script:alert(1)',
  ])('refuses %s', (href) => {
    expect(isSafeMarkdownHref(href)).toBe(false);
  });
});
