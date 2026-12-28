import { describe, expect, it } from 'vitest';

import memoryFixture from '../../../../fixtures/contracts/memory/valid/memory.json';
import { parseMemoryDocument } from '../contracts/index.js';
import { decodeMemoryDocument } from './codec.js';
import { exportMemoryMarkdown } from './export.js';

function document() {
  const parsed = parseMemoryDocument(memoryFixture);
  if (!parsed.ok) {
    throw new Error('invalid synthetic memory fixture');
  }
  return parsed.value;
}

describe('portable memory Markdown export', () => {
  it('exports one safe memory/<id>.md document without changing its body', () => {
    const value = document();
    const exported = exportMemoryMarkdown(value);

    expect(exported.filename).toBe(`memory/${value.id}.md`);
    expect(exported.text.startsWith('---\n')).toBe(true);
    const decoded = decodeMemoryDocument(exported.text);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.value).toEqual(value);
      expect(decoded.value.body).toBe(value.body);
    }
  });

  it('does not normalize or export a different logical path', () => {
    const value = document();
    const exported = exportMemoryMarkdown(value);
    expect(exported.filename).not.toContain('..');
    expect(exported.filename.startsWith('memory/')).toBe(true);
    expect(exported.filename.endsWith('.md')).toBe(true);
  });
});
