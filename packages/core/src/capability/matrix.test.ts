import { describe, expect, it } from 'vitest';

import {
  CAPABILITY_MATRIX,
  CAPABILITY_MODALITIES,
  CAPABILITY_PROTOCOLS,
  MODEL_SUPPORT_LEVELS,
  PROTOCOL_AFFORDANCES,
  PROTOCOL_SOURCES,
  type CapabilityCell,
  type CapabilityProtocol,
  type DirectionCapability,
} from '@pi-mobile/core';

/**
 * Documented defaults. Changing these numbers is an application-limit change,
 * not a model capability claim, and must be reflected in the generated doc.
 */
const DOCUMENTED_BUDGETS = {
  'openai-completions': { contextTokens: 131_072, maxOutputTokens: 16_384 },
  'openai-responses': { contextTokens: 131_072, maxOutputTokens: 16_384 },
  'anthropic-messages': { contextTokens: 200_000, maxOutputTokens: 16_384 },
} as const satisfies Record<CapabilityProtocol, { contextTokens: number; maxOutputTokens: number }>;

const sourceById = new Map(PROTOCOL_SOURCES.map((source) => [source.id, source]));

function eachCell(visit: (protocol: CapabilityProtocol, cell: CapabilityCell) => void): void {
  for (const protocol of CAPABILITY_PROTOCOLS) {
    for (const modality of CAPABILITY_MODALITIES) {
      visit(protocol, CAPABILITY_MATRIX[protocol].modalities[modality]);
    }
  }
}

function directions(cell: CapabilityCell): readonly DirectionCapability[] {
  return [cell.input, cell.output];
}

describe('capability matrix', () => {
  it('declares exactly the three protocols and five modalities in stable order', () => {
    expect([...CAPABILITY_PROTOCOLS]).toEqual([
      'openai-completions',
      'openai-responses',
      'anthropic-messages',
    ]);
    expect([...CAPABILITY_MODALITIES]).toEqual(['text', 'image', 'audio', 'video', 'file']);
    expect([...Object.keys(CAPABILITY_MATRIX)]).toEqual([...CAPABILITY_PROTOCOLS]);
  });

  it('is exhaustive: every protocol x modality cell exists, with no extra cells', () => {
    for (const protocol of CAPABILITY_PROTOCOLS) {
      const row = CAPABILITY_MATRIX[protocol];
      expect(Object.keys(row.modalities).sort()).toEqual([...CAPABILITY_MODALITIES].sort());
      for (const modality of CAPABILITY_MODALITIES) {
        const cell = row.modalities[modality];
        // Own data is required: a cell reached through a default, a prototype
        // or an index signature would not satisfy these checks.
        expect(Object.keys(cell).sort()).toEqual(['input', 'note', 'output', 'sources']);
        expect(Object.keys(cell.input).sort()).toEqual(['affordance', 'model']);
        expect(Object.keys(cell.output).sort()).toEqual(['affordance', 'model']);
        expect(cell.note.length).toBeGreaterThan(0);
      }
    }
  });

  it('uses only declared affordance and model-support values, with no contradictions', () => {
    eachCell((_protocol, cell) => {
      for (const direction of directions(cell)) {
        expect(PROTOCOL_AFFORDANCES).toContain(direction.affordance);
        expect(MODEL_SUPPORT_LEVELS).toContain(direction.model);
        if (direction.affordance === 'unsupported') {
          expect(direction.model).toBe('not-applicable');
        } else if (direction.affordance === 'unknown') {
          // Unknown protocol affordance must never be upgraded to a model claim.
          expect(direction.model).toBe('unknown');
        } else {
          expect(direction.model).toBe('model-dependent');
        }
      }
    });
  });

  it('cites a versioned, protocol-scoped source for every cell', () => {
    eachCell((protocol, cell) => {
      expect(cell.sources.length).toBeGreaterThan(0);
      for (const id of cell.sources) {
        const source = sourceById.get(id);
        expect(source).toBeDefined();
        expect(source?.versioned).toBe(true);
        expect(source?.protocols).toContain(protocol);
        expect(source?.version.length).toBeGreaterThan(0);
        expect(source?.url.startsWith('https://')).toBe(true);
        expect(source?.retrieved).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
    });
  });

  it('keeps positive application-limit budgets with output <= context', () => {
    for (const protocol of CAPABILITY_PROTOCOLS) {
      const { budget } = CAPABILITY_MATRIX[protocol];
      expect(budget.basis).toBe('app-limit');
      expect(Number.isInteger(budget.contextTokens)).toBe(true);
      expect(Number.isInteger(budget.maxOutputTokens)).toBe(true);
      expect(budget.contextTokens).toBeGreaterThan(0);
      expect(budget.maxOutputTokens).toBeGreaterThan(0);
      expect(budget.maxOutputTokens).toBeLessThanOrEqual(budget.contextTokens);
      expect({
        contextTokens: budget.contextTokens,
        maxOutputTokens: budget.maxOutputTokens,
      }).toEqual(DOCUMENTED_BUDGETS[protocol]);
    }
  });

  it('pins the documented defaults and the one deliberately unknown cell', () => {
    for (const protocol of CAPABILITY_PROTOCOLS) {
      expect(CAPABILITY_MATRIX[protocol].modalities.text.input.affordance).toBe('supported');
      expect(CAPABILITY_MATRIX[protocol].modalities.text.output.affordance).toBe('supported');
      expect(CAPABILITY_MATRIX[protocol].modalities.video.input.affordance).toBe('unsupported');
      expect(CAPABILITY_MATRIX[protocol].modalities.video.output.affordance).toBe('unsupported');
    }

    // The pinned OpenAI spec defines OutputAudio but no response output union
    // references it, so this cell must stay unknown rather than be guessed.
    expect(CAPABILITY_MATRIX['openai-responses'].modalities.audio.output).toEqual({
      affordance: 'unknown',
      model: 'unknown',
    });
    expect(CAPABILITY_MATRIX['openai-responses'].modalities.audio.input.affordance).toBe(
      'unsupported',
    );
    expect(CAPABILITY_MATRIX['anthropic-messages'].modalities.audio.output.affordance).toBe(
      'unsupported',
    );
    expect(CAPABILITY_MATRIX['openai-completions'].modalities.audio.output.affordance).toBe(
      'conditional',
    );
  });

  it('publishes only pinned, fully described sources', () => {
    expect(PROTOCOL_SOURCES.length).toBeGreaterThan(0);
    for (const source of PROTOCOL_SOURCES) {
      expect(source.versioned).toBe(true);
      expect(source.title.length).toBeGreaterThan(0);
      expect(source.protocols.length).toBeGreaterThan(0);
      for (const protocol of source.protocols) {
        expect(CAPABILITY_PROTOCOLS).toContain(protocol);
      }
      expect(new Set(PROTOCOL_SOURCES.map((entry) => entry.id)).size).toBe(PROTOCOL_SOURCES.length);
    }
  });
});
