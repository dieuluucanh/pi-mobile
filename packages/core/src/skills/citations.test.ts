import { describe, expect, it } from 'vitest';

import { numberedCitationViews } from '../pi/assistant-citations.js';
import {
  PI_ASSISTANT_CITATIONS_KEY,
  encodeAssistantCitationsMetadata,
  parseAssistantCitationsMetadata,
} from '../pi/assistant-citations.js';
import {
  appendAssistantMessage,
  appendMessage,
  createSessionPayload,
  decodeSessionPayload,
  encodeSessionPayload,
  type SessionPayload,
} from '../session/payload.js';
import { transcriptMessages } from '../chat/transcript.js';
import { TurnAccumulator } from '../transport/turn.js';
import { createTransportError } from '../transport/errors.js';
import type { WebSearchSourceAnnotation } from './types.js';
import { exportCitationsMarkdown, sessionHasCitations } from './citations-export.js';

const T1 = '2026-12-28T00:00:00.000Z';
const T2 = '2026-12-28T00:05:00.000Z';
const TEXT = 'Fake cited answer.';

function baseDocument(): SessionPayload {
  return appendMessage(
    createSessionPayload({ sessionId: 's-1', workspaceId: 'w-1', createdAt: T1 }),
    { role: 'user', text: 'current question unique query marker', now: T1 },
  );
}

function citation(patch: Partial<WebSearchSourceAnnotation> = {}): WebSearchSourceAnnotation {
  return {
    version: 1,
    title: 'Fake source A',
    url: 'https://sources.example/a',
    startIndex: 0,
    endIndex: 4,
    ...patch,
  };
}

function withCitations(citations: readonly WebSearchSourceAnnotation[]): SessionPayload {
  return appendAssistantMessage(baseDocument(), {
    text: TEXT,
    citations,
    now: T2,
  });
}

describe('persisted assistant citations', () => {
  it('round-trips validated citations through Pi JSONL and keeps uncited messages byte-identical', () => {
    const citations = [
      citation({ attribution: 'Fake OpenAI', retrievedAt: T2 }),
      citation({
        title: 'Fake source B',
        url: 'https://sources.example/b',
        startIndex: 5,
        endIndex: 10,
        attribution: 'Fake OpenAI',
        retrievedAt: T2,
      }),
    ];
    const document = withCitations(citations);
    const encoded = encodeSessionPayload(document);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    expect(encoded.value).toContain('piMobileCitations');
    const assistantLine = encoded.value.trimEnd().split('\n').at(-1) ?? '';
    expect(assistantLine).not.toContain('provider-a');
    expect(assistantLine).not.toContain('unique query marker');
    expect(assistantLine).not.toContain('responseId');
    expect(assistantLine).not.toContain('continuation');
    expect(encoded.value).not.toContain('responseId');
    expect(encoded.value).not.toContain('continuation');

    const decoded = decodeSessionPayload(encoded.value);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    const assistant = transcriptMessages(decoded.value).at(-1);
    expect(assistant?.text).toBe(TEXT);
    expect(assistant?.citations).toEqual(citations);

    const plain = appendAssistantMessage(baseDocument(), { text: TEXT, now: T2 });
    const empty = appendAssistantMessage(baseDocument(), {
      text: TEXT,
      citations: [],
      now: T2,
    });
    const plainEncoded = encodeSessionPayload(plain);
    const emptyEncoded = encodeSessionPayload(empty);
    expect(plainEncoded.ok && emptyEncoded.ok).toBe(true);
    if (!plainEncoded.ok || !emptyEncoded.ok) return;
    expect(plainEncoded.value).not.toContain(PI_ASSISTANT_CITATIONS_KEY);
    expect(emptyEncoded.value).toBe(plainEncoded.value);
  });

  it('validates strictly at write and read and omits invalid or duplicate citations', () => {
    const valid = citation({ attribution: 'Fake OpenAI', retrievedAt: T2 });
    const encoded = encodeAssistantCitationsMetadata(
      [
        valid,
        { ...valid },
        citation({ url: 'javascript:alert(1)' }),
        citation({ startIndex: 0, endIndex: 99 }),
        { ...citation(), extra: 'field' } as unknown as WebSearchSourceAnnotation,
        citation({ title: 'Line\nBreak' }),
      ],
      TEXT.length,
    );
    expect(encoded).not.toBeNull();
    expect(encoded?.citations).toEqual([valid]);

    expect(
      parseAssistantCitationsMetadata({ schemaVersion: 2, citations: [valid] }, TEXT.length),
    ).toEqual([]);
    expect(
      parseAssistantCitationsMetadata(
        { schemaVersion: 1, citations: [valid], extra: true },
        TEXT.length,
      ),
    ).toEqual([]);
    expect(
      parseAssistantCitationsMetadata({ schemaVersion: 1, citations: 'no' }, TEXT.length),
    ).toEqual([]);
    expect(
      parseAssistantCitationsMetadata(
        {
          schemaVersion: 1,
          citations: [
            valid,
            { ...valid },
            { ...valid, url: 'https://user:pass@sources.example/a' },
            { ...valid, startIndex: 3, endIndex: 3 },
            { ...valid, unexpected: true },
          ],
        },
        TEXT.length,
      ),
    ).toEqual([valid]);
  });

  it('refuses tampered persisted metadata inert without crashing or altering the answer text', () => {
    const document = withCitations([citation({ attribution: 'Fake OpenAI', retrievedAt: T2 })]);
    const encoded = encodeSessionPayload(document);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    const lines = encoded.value.trimEnd().split('\n');
    const tampered = lines.map((line, index) => {
      if (index !== lines.length - 1) return line;
      const record = JSON.parse(line) as {
        message: Record<string, unknown>;
      };
      record.message[PI_ASSISTANT_CITATIONS_KEY] = {
        schemaVersion: 1,
        citations: [
          {
            version: 1,
            title: '<script>alert(1)</script>',
            url: 'javascript:alert(1)',
            startIndex: 0,
            endIndex: 99,
            attribution: 'x',
            retrievedAt: T2,
          },
        ],
      };
      return JSON.stringify(record);
    });
    const decoded = decodeSessionPayload(`${tampered.join('\n')}\n`);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    const assistant = transcriptMessages(decoded.value).at(-1);
    expect(assistant?.text).toBe(TEXT);
    expect(assistant?.citations).toEqual([]);
  });

  it('persists only validated citations from an actual search, never fabricated or failed turns', () => {
    const turn = new TurnAccumulator({
      document: baseDocument(),
      now: T2,
      citationMetadata: { attribution: 'Fake OpenAI', retrievedAt: T2 },
    });
    turn.push({ type: 'start' });
    turn.push({ type: 'search-call' });
    turn.push({ type: 'search-status', status: 'searching' });
    turn.push({ type: 'text-delta', text: TEXT });
    const valid = citation();
    const second = citation({
      title: 'Fake source B',
      url: 'https://sources.example/b',
      startIndex: 5,
      endIndex: 10,
    });
    turn.push({ type: 'source-annotation', annotation: valid });
    turn.push({ type: 'source-annotation', annotation: { ...valid } });
    turn.push({ type: 'source-annotation', annotation: second });
    turn.push({
      type: 'source-annotation',
      annotation: citation({ url: 'javascript:alert(1)' }),
    });
    turn.push({
      type: 'source-annotation',
      annotation: citation({ startIndex: 0, endIndex: 999 }),
    });
    const finished = turn.push({ type: 'stop', reason: 'stop' }).result;
    expect(finished?.persistence).toBe('completed');
    if (finished === null) return;
    const assistant = transcriptMessages(finished.document).at(-1);
    expect(assistant?.citations).toEqual([
      { ...valid, attribution: 'Fake OpenAI', retrievedAt: T2 },
      { ...second, attribution: 'Fake OpenAI', retrievedAt: T2 },
    ]);

    // A citation without any provider search call is fabricated and dropped.
    const fabricated = new TurnAccumulator({ document: baseDocument(), now: T2 });
    fabricated.push({ type: 'start' });
    fabricated.push({ type: 'text-delta', text: TEXT });
    fabricated.push({ type: 'source-annotation', annotation: valid });
    const fabricatedResult = fabricated.push({ type: 'stop', reason: 'stop' }).result;
    if (fabricatedResult === null) throw new Error('expected result');
    const fabricatedEncoded = encodeSessionPayload(fabricatedResult.document);
    expect(fabricatedEncoded.ok).toBe(true);
    if (fabricatedEncoded.ok) {
      expect(fabricatedEncoded.value).not.toContain(PI_ASSISTANT_CITATIONS_KEY);
    }
    expect(transcriptMessages(fabricatedResult.document).at(-1)?.citations).toEqual([]);

    // Budget/rate errors and budget exhaustion persist no citations.
    const failed = new TurnAccumulator({
      document: baseDocument(),
      now: T2,
      citationMetadata: { attribution: 'Fake OpenAI', retrievedAt: T2 },
    });
    failed.push({ type: 'start' });
    failed.push({ type: 'search-call' });
    failed.push({ type: 'text-delta', text: TEXT });
    failed.push({ type: 'source-annotation', annotation: valid });
    const errorResult = failed.push({
      type: 'error',
      error: createTransportError('HttpStatus', 429),
    }).result;
    expect(errorResult?.persistence).toBe('partial');
    if (errorResult !== null) {
      expect(transcriptMessages(errorResult.document).at(-1)?.citations).toEqual([]);
    }

    // User cancellation before any returned citation persists no cites.
    const stopped = new TurnAccumulator({ document: baseDocument(), now: T2 });
    stopped.push({ type: 'start' });
    stopped.push({ type: 'search-call' });
    stopped.push({ type: 'text-delta', text: 'Partial answer.' });
    const stoppedResult = stopped.abort();
    expect(stoppedResult.persistence).toBe('partial');
    expect(transcriptMessages(stoppedResult.document).at(-1)?.citations).toEqual([]);
  });

  it('does not persist citations for a stable unsearched answer', () => {
    const document = appendAssistantMessage(baseDocument(), { text: 'Stable answer.', now: T2 });
    const encoded = encodeSessionPayload(document);
    expect(encoded.ok).toBe(true);
    if (encoded.ok) expect(encoded.value).not.toContain(PI_ASSISTANT_CITATIONS_KEY);
    expect(transcriptMessages(document).at(-1)?.citations).toEqual([]);
  });
});

describe('citations.md export', () => {
  it('matches transcript order, numbering and source metadata while escaping unsafe content', () => {
    const first = withCitations([
      citation({
        title: 'Fake <script>*_A',
        url: 'https://sources.example/a?x=1',
        attribution: 'Fake OpenAI',
        retrievedAt: '2020-01-01T00:00:00.000Z',
      }),
      citation({
        title: 'Contradicting source B',
        url: 'https://sources.example/b',
        startIndex: 5,
        endIndex: 10,
        attribution: 'Fake OpenAI',
        retrievedAt: T2,
      }),
    ]);
    const second = appendAssistantMessage(first, {
      text: 'Second cited reply.',
      citations: [
        citation({
          title: 'Second answer source',
          url: 'https://sources.example/c',
          startIndex: 7,
          endIndex: 12,
          attribution: 'Fake OpenAI',
          retrievedAt: T2,
        }),
      ],
      now: T2,
    });
    const messages = transcriptMessages(second);
    const numbered = numberedCitationViews(messages).filter((views) => views.length > 0);
    expect(numbered.map((views) => views.map((view) => view.number))).toEqual([[1, 2], [3]]);
    const exported = exportCitationsMarkdown(second);
    expect(exported.filename).toBe('citations.md');
    expect(sessionHasCitations(second)).toBe(true);
    expect(exported.text).toBe(
      [
        '# Citations',
        '',
        '## Answer 1',
        '',
        'Fake cited answer\\.',
        '',
        '### Sources',
        '',
        '1. **Fake &lt;script&gt;\\*\\_A** — <https://sources.example/a?x=1>',
        '   - Cited text: "Fake"',
        '   - Retrieved: 2020\\-01\\-01T00:00:00\\.000Z',
        '   - Attribution: Fake OpenAI',
        '',
        '2. **Contradicting source B** — <https://sources.example/b>',
        '   - Cited text: "cited"',
        '   - Retrieved: 2026\\-12\\-28T00:05:00\\.000Z',
        '   - Attribution: Fake OpenAI',
        '',
        '## Answer 2',
        '',
        'Second cited reply\\.',
        '',
        '### Sources',
        '',
        '3. **Second answer source** — <https://sources.example/c>',
        '   - Cited text: "cited"',
        '   - Retrieved: 2026\\-12\\-28T00:05:00\\.000Z',
        '   - Attribution: Fake OpenAI',
        '',
      ].join('\n'),
    );
    expect(exported.text).not.toContain('script>alert');
    expect(exported.text).not.toContain('fake-openai');
    expect(exported.text).not.toContain('unique query marker');
    expect(exported.text).not.toContain('responseId');
  });

  it('is deterministic and honest for a session with no citations', () => {
    const plain = appendAssistantMessage(baseDocument(), { text: 'Stable answer.', now: T1 });
    expect(sessionHasCitations(plain)).toBe(false);
    expect(exportCitationsMarkdown(plain)).toEqual({
      filename: 'citations.md',
      text: '# Citations\n\nNo cited sources in this session.\n',
    });
  });

  it('shows stale retrieval timestamps honestly and missing metadata as not provided', () => {
    const doc = appendAssistantMessage(baseDocument(), {
      text: TEXT,
      citations: [citation()],
      now: T2,
    });
    const exported = exportCitationsMarkdown(doc);
    expect(exported.text).toContain('Retrieved: Not provided');
    expect(exported.text).toContain('Attribution: Not provided');

    const stale = withCitations([
      citation({ attribution: 'Fake OpenAI', retrievedAt: '2019-05-05T00:00:00.000Z' }),
    ]);
    expect(exportCitationsMarkdown(stale).text).toContain('Retrieved: 2019\\-05\\-05');
  });
});
