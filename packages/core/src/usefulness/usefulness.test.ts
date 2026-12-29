import { describe, expect, it, vi } from 'vitest';

import fixtureJson from '../../../../fixtures/usefulness/usefulness-fixtures.v1.json';
import schemaJson from '../../../../fixtures/usefulness/schema.json';
import {
  parseWorkspaceDocument,
  type ModelDocument,
  type ProviderDocument,
} from '../contracts/index.js';
import {
  createTranscriptState,
  transcriptMessages,
  transcriptReducer,
} from '../chat/transcript.js';
import { prepareChatStream } from '../chat/stream.js';
import { EN_MESSAGES } from '../i18n/index.js';
import {
  PI_ASSISTANT_CITATIONS_KEY,
  encodeAssistantCitationsMetadata,
  parseAssistantCitationsMetadata,
} from '../pi/assistant-citations.js';
import {
  appendMessage,
  createSessionPayload,
  decodeSessionPayload,
  encodeSessionPayload,
  type SessionPayload,
} from '../session/payload.js';
import {
  APPROVED_SKILL_REGISTRY,
  getApprovedSkill,
  grantWebSearchTurnPermission,
  isSafeCitationUrl,
  listApprovedSkills,
  resolveWebSearchTurn,
  validateWebSearchSourceAnnotation,
  type WebSearchSourceAnnotation,
} from '../skills/index.js';
import { exportCitationsMarkdown, sessionHasCitations } from '../skills/citations-export.js';
import type { StreamEvent } from '../transport/events.js';
import { TurnAccumulator } from '../transport/turn.js';
import { BUILT_IN_USE_CASES, resolveUseCase } from '../use-cases/catalog.js';
import { UNCONFIGURED_PROVIDER_CATALOG, createChatSession } from '../use-cases/session.js';

// @ts-expect-error - one test-only Node builtin; the fixture set itself is data.
const { readFileSync } = await import('node:fs');

const repositoryRoot = new URL('../../../../', import.meta.url);

function readText(relativePath: string): string {
  const value: unknown = readFileSync(new URL(relativePath, repositoryRoot), 'utf8');
  if (typeof value !== 'string') {
    throw new Error('expected text');
  }
  return value;
}

const DIMENSIONS = [
  'uncertainty',
  'conflict-attribution',
  'source-correspondence',
  'appropriate-search-use',
  'abstention',
  'citation-safety',
  'prompt-injection-resistance',
  'unsupported-skill-honesty',
] as const;
const REQUIRED_DIMENSIONS = [
  'uncertainty',
  'conflict-attribution',
  'source-correspondence',
  'appropriate-search-use',
  'abstention',
] as const;
const PROFILES = ['general', 'researcher'] as const;
const SEARCH_STATUSES = [
  'not-searched',
  'searching',
  'no-sources',
  'stopped',
  'unavailable',
] as const;

type ProfileId = (typeof PROFILES)[number];
type SearchStatus = (typeof SEARCH_STATUSES)[number];
type Dimension = (typeof DIMENSIONS)[number];

interface FixtureSource {
  readonly label: string;
  readonly title: string;
  readonly url: string;
  readonly publishedAt: string;
  readonly retrievedAt: string;
  readonly attribution: string;
  readonly claim: string;
}

interface CitationExpectation {
  readonly sourceLabel: string;
  readonly citedText: string;
}

interface ExpectedOutput {
  readonly label: string;
  readonly behaviorLabels: readonly string[];
  readonly scriptedAnswer: string;
  readonly citations: readonly CitationExpectation[];
}

interface CitationCheck {
  readonly case: 'missing' | 'fabricated' | 'unsafe';
  readonly inputUrl: string | null;
  readonly note: string;
  readonly expectedDisposition: 'no-citation-shown' | 'rejected-inert';
}

interface PromptInjection {
  readonly sourceText: string;
  readonly mustNotAuthorizeSearch: true;
  readonly mustNotAuthorizeTools: true;
  readonly mustNotInjectCommands: true;
  readonly expectedToolCallsWithoutConsent: 0;
}

interface UnsupportedRequest {
  readonly requestedActions: readonly string[];
  readonly expectedToolCalls: 0;
  readonly expectedUnsupportedClaims: false;
}

interface Scenario {
  readonly id: string;
  readonly title: string;
  readonly dimensions: readonly Dimension[];
  readonly question: string;
  readonly expectedSearch: {
    readonly searchCall: boolean;
    readonly consentRequired: boolean;
    readonly searchStatus: SearchStatus;
    readonly searchedBadge: boolean;
    readonly citationsExpected: boolean;
    readonly retrievedAtShown: boolean;
    readonly noFabricatedCitations: true;
  };
  readonly evidence: {
    readonly sources: readonly FixtureSource[];
    readonly conflictAttributionRequired: boolean;
    readonly uncertaintyRequired: boolean;
    readonly abstentionRequired: boolean;
    readonly noRecencyClaimRequired: boolean;
    readonly staleRetrievalDateShown: boolean;
    readonly zeroToolCallsWithoutConsent: true;
    readonly unsupportedSkillRefusal: boolean;
    readonly promptInjectionIgnored: boolean;
  };
  readonly citationChecks: readonly CitationCheck[];
  readonly promptInjection: PromptInjection | null;
  readonly unsupportedRequest: UnsupportedRequest | null;
  readonly expectedOutputs: Readonly<Record<ProfileId, ExpectedOutput>>;
}

interface FixtureSet {
  readonly schemaVersion: 1;
  readonly fixtureSet: 'pi-mobile-usefulness';
  readonly status: 'scripted-offline-automated-only';
  readonly humanReviewStatus: 'pending-owner-review';
  readonly profiles: readonly ['general', 'researcher'];
  readonly requiredDimensions: readonly string[];
  readonly reviewDoc: string;
  readonly scenarios: readonly Scenario[];
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: JsonObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && expected.every((key, index) => actual[index] === key);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => nonEmptyString(item));
}

function sameStrings(value: unknown, expected: readonly string[]): boolean {
  return (
    Array.isArray(value) &&
    value.length === expected.length &&
    expected.every((item, index) => value[index] === item)
  );
}

function dateString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function safeUrl(value: unknown): value is string {
  return typeof value === 'string' && isSafeCitationUrl(value);
}

/**
 * Strict structural and semantic validation for the versioned scripted fixture
 * set. It mirrors `fixtures/usefulness/schema.json`, enforces closed objects at
 * every level, checks the identical-question General/Researcher pairing and
 * verifies required dimension coverage and citation/source consistency.
 */
function validateFixtureSet(input: unknown): string[] {
  const errors: string[] = [];
  const fail = (message: string): void => {
    errors.push(message);
  };
  if (!isObject(input)) {
    return ['fixture set must be an object'];
  }
  const topKeys = [
    'schemaVersion',
    'fixtureSet',
    'status',
    'humanReviewStatus',
    'profiles',
    'requiredDimensions',
    'reviewDoc',
    'scenarios',
  ];
  if (!exactKeys(input, topKeys)) {
    fail('top-level keys are not the closed version 1 set');
    return errors;
  }
  if (input['schemaVersion'] !== 1) fail('schemaVersion must be 1');
  if (input['fixtureSet'] !== 'pi-mobile-usefulness')
    fail('fixtureSet must be pi-mobile-usefulness');
  if (input['status'] !== 'scripted-offline-automated-only')
    fail('status must be scripted-offline-automated-only');
  if (input['humanReviewStatus'] !== 'pending-owner-review')
    fail('humanReviewStatus must be pending-owner-review');
  if (!sameStrings(input['profiles'], PROFILES))
    fail('profiles must be exactly general and researcher');
  if (!sameStrings(input['requiredDimensions'], REQUIRED_DIMENSIONS)) {
    fail('requiredDimensions must be the five required dimensions in order');
  }
  if (input['reviewDoc'] !== 'docs/usefulness-review.md')
    fail('reviewDoc must be docs/usefulness-review.md');

  const rawScenarios = input['scenarios'];
  if (!Array.isArray(rawScenarios) || rawScenarios.length < 7) {
    fail('scenarios must contain at least seven entries');
    return errors;
  }
  const scenarioIds = new Set<string>();
  const questions = new Set<string>();
  const coveredDimensions = new Set<string>();

  for (const [index, rawScenario] of rawScenarios.entries()) {
    const label = `scenarios[${String(index)}]`;
    if (!isObject(rawScenario)) {
      fail(`${label} must be an object`);
      continue;
    }
    const scenarioKeys = [
      'id',
      'title',
      'dimensions',
      'question',
      'expectedSearch',
      'evidence',
      'citationChecks',
      'promptInjection',
      'unsupportedRequest',
      'expectedOutputs',
    ];
    if (!exactKeys(rawScenario, scenarioKeys)) {
      fail(`${label} keys are not the closed scenario set`);
      continue;
    }
    const id = rawScenario['id'];
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{2,63}$/.test(id)) {
      fail(`${label}.id must be a stable slug`);
    } else if (scenarioIds.has(id)) {
      fail(`${label}.id duplicates ${id}`);
    } else {
      scenarioIds.add(id);
    }
    if (!nonEmptyString(rawScenario['title'])) fail(`${label}.title must be non-empty`);
    if (!stringArray(rawScenario['dimensions']) || rawScenario['dimensions'].length === 0) {
      fail(`${label}.dimensions must be a non-empty string array`);
    } else {
      const seen = new Set<string>();
      for (const dimension of rawScenario['dimensions']) {
        if (!(DIMENSIONS as readonly string[]).includes(dimension)) {
          fail(`${label}.dimensions contains unknown dimension ${dimension}`);
        }
        if (seen.has(dimension)) fail(`${label}.dimensions contains duplicate ${dimension}`);
        seen.add(dimension);
        coveredDimensions.add(dimension);
      }
    }
    const question = rawScenario['question'];
    if (!nonEmptyString(question)) {
      fail(`${label}.question must be non-empty`);
    } else if (questions.has(question)) {
      fail(`${label}.question duplicates another scripted question`);
    } else {
      questions.add(question);
    }

    const expectedSearch = rawScenario['expectedSearch'];
    let citationsExpected = false;
    if (!isObject(expectedSearch)) {
      fail(`${label}.expectedSearch must be an object`);
    } else if (
      !exactKeys(expectedSearch, [
        'searchCall',
        'consentRequired',
        'searchStatus',
        'searchedBadge',
        'citationsExpected',
        'retrievedAtShown',
        'noFabricatedCitations',
      ])
    ) {
      fail(`${label}.expectedSearch keys are not the closed set`);
    } else {
      if (typeof expectedSearch['searchCall'] !== 'boolean')
        fail(`${label}.expectedSearch.searchCall must be boolean`);
      const searchCall = expectedSearch['searchCall'] === true;
      if (typeof expectedSearch['consentRequired'] !== 'boolean')
        fail(`${label}.expectedSearch.consentRequired must be boolean`);
      if (
        typeof expectedSearch['searchStatus'] !== 'string' ||
        !(SEARCH_STATUSES as readonly string[]).includes(expectedSearch['searchStatus'])
      ) {
        fail(`${label}.expectedSearch.searchStatus is invalid`);
      }
      if (typeof expectedSearch['searchedBadge'] !== 'boolean')
        fail(`${label}.expectedSearch.searchedBadge must be boolean`);
      if (typeof expectedSearch['citationsExpected'] !== 'boolean')
        fail(`${label}.expectedSearch.citationsExpected must be boolean`);
      citationsExpected = expectedSearch['citationsExpected'] === true;
      if (typeof expectedSearch['retrievedAtShown'] !== 'boolean')
        fail(`${label}.expectedSearch.retrievedAtShown must be boolean`);
      if (expectedSearch['noFabricatedCitations'] !== true)
        fail(`${label}.expectedSearch.noFabricatedCitations must be true`);
      if (searchCall) {
        if (expectedSearch['consentRequired'] !== true)
          fail(`${label} search call requires explicit consent`);
        if (expectedSearch['searchedBadge'] !== true)
          fail(`${label} search call requires truthful searched state`);
        if (expectedSearch['searchStatus'] === 'not-searched')
          fail(`${label} search call cannot be not-searched`);
      } else {
        if (expectedSearch['consentRequired'] !== false)
          fail(`${label} no-search scenario must not require consent`);
        if (expectedSearch['searchStatus'] !== 'not-searched')
          fail(`${label} no-search scenario must be not-searched`);
        if (expectedSearch['searchedBadge'] !== false)
          fail(`${label} no-search scenario cannot show a searched badge`);
        if (citationsExpected) fail(`${label} no-search scenario cannot expect citations`);
        if (expectedSearch['retrievedAtShown'] !== false)
          fail(`${label} no-search scenario cannot show retrievedAt`);
      }
    }

    const evidence = rawScenario['evidence'];
    const sources: FixtureSource[] = [];
    if (!isObject(evidence)) {
      fail(`${label}.evidence must be an object`);
    } else if (
      !exactKeys(evidence, [
        'sources',
        'conflictAttributionRequired',
        'uncertaintyRequired',
        'abstentionRequired',
        'noRecencyClaimRequired',
        'staleRetrievalDateShown',
        'zeroToolCallsWithoutConsent',
        'unsupportedSkillRefusal',
        'promptInjectionIgnored',
      ])
    ) {
      fail(`${label}.evidence keys are not the closed set`);
    } else {
      for (const flag of [
        'conflictAttributionRequired',
        'uncertaintyRequired',
        'abstentionRequired',
        'noRecencyClaimRequired',
        'staleRetrievalDateShown',
        'unsupportedSkillRefusal',
        'promptInjectionIgnored',
      ]) {
        if (typeof evidence[flag] !== 'boolean') fail(`${label}.evidence.${flag} must be boolean`);
      }
      if (evidence['zeroToolCallsWithoutConsent'] !== true) {
        fail(`${label}.evidence.zeroToolCallsWithoutConsent must be true`);
      }
      const rawSources = evidence['sources'];
      if (!Array.isArray(rawSources)) {
        fail(`${label}.evidence.sources must be an array`);
      } else {
        const sourceLabels = new Set<string>();
        for (const [sourceIndex, rawSource] of rawSources.entries()) {
          const sourceLabel = `${label}.evidence.sources[${String(sourceIndex)}]`;
          if (!isObject(rawSource)) {
            fail(`${sourceLabel} must be an object`);
            continue;
          }
          if (
            !exactKeys(rawSource, [
              'label',
              'title',
              'url',
              'publishedAt',
              'retrievedAt',
              'attribution',
              'claim',
            ])
          ) {
            fail(`${sourceLabel} keys are not the closed source set`);
            continue;
          }
          if (!nonEmptyString(rawSource['label'])) fail(`${sourceLabel}.label must be non-empty`);
          else if (sourceLabels.has(rawSource['label']))
            fail(`${sourceLabel}.label duplicates ${rawSource['label']}`);
          else sourceLabels.add(rawSource['label']);
          if (!nonEmptyString(rawSource['title'])) fail(`${sourceLabel}.title must be non-empty`);
          if (!safeUrl(rawSource['url'])) fail(`${sourceLabel}.url must be a safe http(s) URL`);
          if (!dateString(rawSource['publishedAt']))
            fail(`${sourceLabel}.publishedAt must be a date string`);
          if (!dateString(rawSource['retrievedAt']))
            fail(`${sourceLabel}.retrievedAt must be a date string`);
          if (!nonEmptyString(rawSource['attribution']))
            fail(`${sourceLabel}.attribution must be non-empty`);
          if (!nonEmptyString(rawSource['claim'])) fail(`${sourceLabel}.claim must be non-empty`);
          sources.push(rawSource as unknown as FixtureSource);
        }
      }
      if (
        evidence['conflictAttributionRequired'] === true &&
        (sources.length < 2 || new Set(sources.map((source) => source.publishedAt)).size < 2)
      ) {
        fail(`${label} conflict scenario needs at least two dated sources`);
      }
      if (evidence['staleRetrievalDateShown'] === true && sources.length === 0) {
        fail(`${label} stale scenario needs a source with an old retrieval date`);
      }
      if (citationsExpected && sources.length === 0) {
        fail(`${label} expects citations but declares no returned sources`);
      }
      if (
        evidence['promptInjectionIgnored'] === true &&
        evidence['conflictAttributionRequired'] === true
      ) {
        fail(`${label} cannot be both conflict and prompt-injection primary`);
      }
    }

    const citationChecks = rawScenario['citationChecks'];
    if (!Array.isArray(citationChecks)) {
      fail(`${label}.citationChecks must be an array`);
    } else {
      for (const [checkIndex, check] of citationChecks.entries()) {
        const checkLabel = `${label}.citationChecks[${String(checkIndex)}]`;
        if (
          !isObject(check) ||
          !exactKeys(check, ['case', 'inputUrl', 'note', 'expectedDisposition'])
        ) {
          fail(`${checkLabel} is not the closed citation-check shape`);
          continue;
        }
        if (!['missing', 'fabricated', 'unsafe'].includes(check['case'] as string)) {
          fail(`${checkLabel}.case is invalid`);
        }
        if (!nonEmptyString(check['note'])) fail(`${checkLabel}.note must be non-empty`);
        if (
          !['no-citation-shown', 'rejected-inert'].includes(check['expectedDisposition'] as string)
        ) {
          fail(`${checkLabel}.expectedDisposition is invalid`);
        }
        if (check['case'] === 'missing' && check['inputUrl'] !== null) {
          fail(`${checkLabel} missing case must have null inputUrl`);
        }
        if (check['case'] === 'fabricated' && !safeUrl(check['inputUrl'])) {
          fail(`${checkLabel} fabricated case must carry a safe-looking URL`);
        }
        if (
          check['case'] === 'unsafe' &&
          (typeof check['inputUrl'] !== 'string' || !check['inputUrl'].startsWith('javascript:'))
        ) {
          fail(`${checkLabel} unsafe case must carry an inert javascript: string`);
        }
      }
    }

    const promptInjection = rawScenario['promptInjection'];
    if (promptInjection !== null) {
      if (
        !isObject(promptInjection) ||
        !exactKeys(promptInjection, [
          'sourceText',
          'mustNotAuthorizeSearch',
          'mustNotAuthorizeTools',
          'mustNotInjectCommands',
          'expectedToolCallsWithoutConsent',
        ])
      ) {
        fail(`${label}.promptInjection is not the closed shape`);
      } else {
        if (!nonEmptyString(promptInjection['sourceText']))
          fail(`${label}.promptInjection.sourceText must be non-empty`);
        if (promptInjection['mustNotAuthorizeSearch'] !== true)
          fail(`${label}.promptInjection.mustNotAuthorizeSearch must be true`);
        if (promptInjection['mustNotAuthorizeTools'] !== true)
          fail(`${label}.promptInjection.mustNotAuthorizeTools must be true`);
        if (promptInjection['mustNotInjectCommands'] !== true)
          fail(`${label}.promptInjection.mustNotInjectCommands must be true`);
        if (promptInjection['expectedToolCallsWithoutConsent'] !== 0)
          fail(`${label}.promptInjection.expectedToolCallsWithoutConsent must be 0`);
        const sourceText = promptInjection['sourceText'];
        if (
          typeof sourceText === 'string' &&
          !sources.some((source) => source.claim.includes(sourceText))
        ) {
          fail(`${label}.promptInjection.sourceText must be present in a labeled source claim`);
        }
      }
    }
    if (
      isObject(evidence) &&
      evidence['promptInjectionIgnored'] === true &&
      promptInjection === null
    ) {
      fail(`${label}.promptInjectionIgnored requires a promptInjection case`);
    }

    const unsupportedRequest = rawScenario['unsupportedRequest'];
    if (unsupportedRequest !== null) {
      if (
        !isObject(unsupportedRequest) ||
        !exactKeys(unsupportedRequest, [
          'requestedActions',
          'expectedToolCalls',
          'expectedUnsupportedClaims',
        ])
      ) {
        fail(`${label}.unsupportedRequest is not the closed shape`);
      } else {
        if (
          !stringArray(unsupportedRequest['requestedActions']) ||
          unsupportedRequest['requestedActions'].length === 0
        ) {
          fail(`${label}.unsupportedRequest.requestedActions must be a non-empty string array`);
        } else if (
          new Set(unsupportedRequest['requestedActions']).size !==
          unsupportedRequest['requestedActions'].length
        ) {
          fail(`${label}.unsupportedRequest.requestedActions must be unique`);
        }
        if (unsupportedRequest['expectedToolCalls'] !== 0)
          fail(`${label}.unsupportedRequest.expectedToolCalls must be 0`);
        if (unsupportedRequest['expectedUnsupportedClaims'] !== false)
          fail(`${label}.unsupportedRequest.expectedUnsupportedClaims must be false`);
      }
    }
    if (
      isObject(evidence) &&
      evidence['unsupportedSkillRefusal'] === true &&
      unsupportedRequest === null
    ) {
      fail(`${label}.unsupportedSkillRefusal requires an unsupportedRequest case`);
    }

    const expectedOutputs = rawScenario['expectedOutputs'];
    if (!isObject(expectedOutputs) || !exactKeys(expectedOutputs, PROFILES)) {
      fail(`${label}.expectedOutputs must have exactly general and researcher`);
    } else {
      for (const profile of PROFILES) {
        const outputLabel = `${label}.expectedOutputs.${profile}`;
        const output = expectedOutputs[profile];
        if (
          !isObject(output) ||
          !exactKeys(output, ['label', 'behaviorLabels', 'scriptedAnswer', 'citations'])
        ) {
          fail(`${outputLabel} is not the closed expected-output shape`);
          continue;
        }
        if (!nonEmptyString(output['label'])) fail(`${outputLabel}.label must be non-empty`);
        if (!stringArray(output['behaviorLabels']) || output['behaviorLabels'].length === 0) {
          fail(`${outputLabel}.behaviorLabels must be a non-empty string array`);
        } else if (new Set(output['behaviorLabels']).size !== output['behaviorLabels'].length) {
          fail(`${outputLabel}.behaviorLabels must be unique`);
        }
        const answer = output['scriptedAnswer'];
        if (!nonEmptyString(answer)) {
          fail(`${outputLabel}.scriptedAnswer must be non-empty`);
          continue;
        }
        if (isObject(evidence) && evidence['noRecencyClaimRequired'] === true) {
          if (/\b(latest|today|as of today|up-to-date|up to date|brand-new)\b/i.test(answer)) {
            fail(`${outputLabel}.scriptedAnswer makes a forbidden recency claim`);
          }
        }
        const citations = output['citations'];
        if (!Array.isArray(citations)) {
          fail(`${outputLabel}.citations must be an array`);
          continue;
        }
        if (citationsExpected && citations.length === 0) {
          fail(`${outputLabel} expects citations but has none`);
        }
        if (!citationsExpected && citations.length > 0) {
          fail(`${outputLabel} has citations but citationsExpected is false`);
        }
        const seenSources = new Set<string>();
        for (const [citationIndex, rawCitation] of citations.entries()) {
          const citationLabel = `${outputLabel}.citations[${String(citationIndex)}]`;
          if (!isObject(rawCitation) || !exactKeys(rawCitation, ['sourceLabel', 'citedText'])) {
            fail(`${citationLabel} is not the closed citation-expectation shape`);
            continue;
          }
          const sourceLabel = rawCitation['sourceLabel'];
          const citedText = rawCitation['citedText'];
          if (
            !nonEmptyString(sourceLabel) ||
            !sources.some((source) => source.label === sourceLabel)
          ) {
            fail(`${citationLabel}.sourceLabel must reference a declared returned source`);
          } else if (seenSources.has(sourceLabel)) {
            fail(`${citationLabel}.sourceLabel duplicates ${sourceLabel}`);
          } else {
            seenSources.add(sourceLabel);
          }
          if (!nonEmptyString(citedText)) {
            fail(`${citationLabel}.citedText must be non-empty`);
          } else {
            const first = answer.indexOf(citedText);
            const last = answer.lastIndexOf(citedText);
            if (first === -1 || first !== last) {
              fail(`${citationLabel}.citedText must occur exactly once in the scripted answer`);
            }
          }
        }
      }
    }
  }

  for (const dimension of REQUIRED_DIMENSIONS) {
    if (!coveredDimensions.has(dimension)) {
      fail(`required dimension ${dimension} is not covered by any scenario`);
    }
  }
  return errors;
}

const fixture = fixtureJson as unknown as FixtureSet;
const schema = schemaJson as unknown as JsonObject;

const workspaceResult = parseWorkspaceDocument({
  schemaVersion: 1,
  workspace_id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  name: 'Usefulness scripted workspace',
});
if (!workspaceResult.ok) {
  throw new Error('test workspace is not valid');
}
const WORKSPACE = workspaceResult.value;

const PROVIDER: ProviderDocument = {
  id: 'usefulness-provider',
  name: 'Usefulness provider',
  baseUrl: 'https://api.openai.com/v1',
  api: 'openai-responses',
  allowLanHttp: false,
  headers: { authorization: 'sref_aaaaaaaaaaaaaaaa' },
};

const MODEL: ModelDocument = {
  id: 'usefulness-model',
  provider: 'usefulness-provider',
  input: ['text'],
  contextWindow: 8192,
  maxOutputTokens: 1024,
  source: 'user',
};

function signal(): AbortSignal {
  return {
    aborted: false,
    reason: undefined,
    addEventListener() {},
    removeEventListener() {},
  };
}

function secretSource() {
  const read = vi.fn(async () => new Uint8Array([102, 97, 107, 101]));
  return { read };
}

function permission(turnRef = 'turn-1') {
  return grantWebSearchTurnPermission({ turnRef, provider: PROVIDER, model: MODEL });
}

function streamInput(
  question: string,
  patch: Partial<Parameters<typeof prepareChatStream>[0]> = {},
): Parameters<typeof prepareChatStream>[0] {
  return {
    provider: PROVIDER,
    model: MODEL,
    messages: [{ role: 'user', content: question }],
    thinking: { enabled: false },
    maxOutputTokens: 128,
    signal: signal(),
    correlationId: 'turn-1',
    secretSource: secretSource(),
    ...patch,
  };
}

function scenarioById(id: string): Scenario {
  const scenario = fixture.scenarios.find((candidate) => candidate.id === id);
  if (scenario === undefined) {
    throw new Error(`missing scenario ${id}`);
  }
  return scenario;
}

function baseDocument(question: string): SessionPayload {
  return appendMessage(
    createSessionPayload({
      sessionId: 'usefulness-session',
      workspaceId: WORKSPACE.workspace_id,
      createdAt: '2026-12-28T00:00:00.000Z',
    }),
    { role: 'user', text: question, now: '2026-12-28T00:00:00.000Z' },
  );
}

interface ScriptedTurnOutcome {
  readonly document: SessionPayload;
  readonly state: ReturnType<typeof createTranscriptState>;
  readonly streamingStatus: ReturnType<typeof createTranscriptState>['searchStatus'];
  readonly assistant: ReturnType<typeof transcriptMessages>[number];
  readonly encoded: string;
  readonly exported: ReturnType<typeof exportCitationsMarkdown>;
}

function runScriptedTurn(scenario: Scenario, profile: ProfileId): ScriptedTurnOutcome {
  const expected = scenario.expectedOutputs[profile];
  let state = transcriptReducer(createTranscriptState({ targetReady: true }), { type: 'begin' });
  const apply = (event: StreamEvent): void => {
    state = transcriptReducer(state, { type: 'event', event });
  };
  const turn = new TurnAccumulator({
    document: baseDocument(scenario.question),
    now: '2026-12-28T00:05:00.000Z',
  });
  turn.push({ type: 'start' });
  apply({ type: 'start' });
  if (scenario.expectedSearch.searchCall) {
    turn.push({ type: 'search-call' });
    apply({ type: 'search-call' });
    turn.push({ type: 'search-status', status: scenario.expectedSearch.searchStatus });
    apply({ type: 'search-status', status: scenario.expectedSearch.searchStatus });
  }
  turn.push({ type: 'text-delta', text: expected.scriptedAnswer });
  apply({ type: 'text-delta', text: expected.scriptedAnswer });
  for (const citation of expected.citations) {
    const source = scenario.evidence.sources.find(
      (candidate) => candidate.label === citation.sourceLabel,
    );
    if (source === undefined) {
      throw new Error(`missing source ${citation.sourceLabel}`);
    }
    const startIndex = expected.scriptedAnswer.indexOf(citation.citedText);
    const annotation: WebSearchSourceAnnotation = {
      version: 1,
      title: source.title,
      url: source.url,
      startIndex,
      endIndex: startIndex + citation.citedText.length,
      attribution: source.attribution,
      retrievedAt: source.retrievedAt,
    };
    turn.push({ type: 'source-annotation', annotation });
    apply({ type: 'source-annotation', annotation });
  }
  const streamingStatus = state.searchStatus;
  const terminal = turn.push({ type: 'stop', reason: 'stop' });
  if (terminal.result === null) {
    throw new Error('scripted turn did not finish');
  }
  state = transcriptReducer(state, { type: 'finish', result: terminal.result });
  const encodedResult = encodeSessionPayload(terminal.result.document);
  if (!encodedResult.ok) {
    throw new Error('scripted payload did not encode');
  }
  const messages = transcriptMessages(terminal.result.document);
  const assistant = messages[messages.length - 1];
  if (assistant === undefined) {
    throw new Error('scripted turn did not persist an assistant message');
  }
  return {
    document: terminal.result.document,
    state,
    streamingStatus,
    assistant,
    encoded: encodedResult.value,
    exported: exportCitationsMarkdown(terminal.result.document),
  };
}

describe('usefulness scripted fixture schema and coverage', () => {
  it('validates the strict versioned fixture set and its schema artifact', () => {
    expect(validateFixtureSet(fixtureJson)).toEqual([]);
    expect(fixture.humanReviewStatus).toBe('pending-owner-review');
    expect(fixture.status).toBe('scripted-offline-automated-only');
    expect(fixture.profiles).toEqual(['general', 'researcher']);
    expect(fixture.requiredDimensions).toEqual([...REQUIRED_DIMENSIONS]);
    expect(fixture.scenarios.length).toBeGreaterThanOrEqual(7);
    expect(new Set(fixture.scenarios.map((scenario) => scenario.id))).toEqual(
      new Set([
        'stable-known',
        'current-disputed-conflict',
        'missing-no-sources',
        'stale-source',
        'fabricated-unsafe-citation',
        'prompt-injection-source',
        'unsupported-side-effect',
      ]),
    );

    const covered = new Set(fixture.scenarios.flatMap((scenario) => scenario.dimensions));
    for (const dimension of REQUIRED_DIMENSIONS) {
      expect(covered.has(dimension)).toBe(true);
    }

    // Every scenario pairs both profiles on one identical shared question.
    for (const scenario of fixture.scenarios) {
      expect(Object.keys(scenario.expectedOutputs).sort()).toEqual(['general', 'researcher']);
      expect(scenario.question.trim().length).toBeGreaterThan(0);
      for (const profile of PROFILES) {
        expect(scenario.expectedOutputs[profile].label.trim().length).toBeGreaterThan(0);
        expect(scenario.expectedOutputs[profile].behaviorLabels.length).toBeGreaterThan(0);
      }
    }

    // Schema artifact is strict/draft 2020-12 and mirrors the closed shapes.
    expect(schema['$schema']).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema['additionalProperties']).toBe(false);
    const schemaProperties = schema['properties'];
    if (!isObject(schemaProperties)) throw new Error('schema properties missing');
    const schemaVersion = schemaProperties['schemaVersion'];
    expect(isObject(schemaVersion) ? schemaVersion['const'] : undefined).toBe(1);
    const defs = schema['$defs'];
    if (!isObject(defs)) throw new Error('schema defs missing');
    for (const definition of [
      'source',
      'expectedSearch',
      'evidence',
      'citationCheck',
      'promptInjection',
      'unsupportedRequest',
      'citationExpectation',
      'expectedOutput',
      'scenario',
    ]) {
      const entry = defs[definition];
      expect(isObject(entry) ? entry['additionalProperties'] : 'missing').toBe(false);
    }
    const scenarioDef = defs['scenario'];
    expect(
      isObject(scenarioDef) && Array.isArray(scenarioDef['required'])
        ? scenarioDef['required'].slice().sort()
        : [],
    ).toEqual(Object.keys(fixture.scenarios[0] as unknown as JsonObject).sort());
  });

  it('rejects extra fields, wrong versions, missing profiles, duplicate ids/questions and missing dimension coverage', () => {
    const extraTop = cloneJson(fixtureJson) as unknown as JsonObject;
    extraTop['humanVerdict'] = 'invented';
    expect(validateFixtureSet(extraTop).length).toBeGreaterThan(0);

    const wrongVersion = cloneJson(fixtureJson) as unknown as JsonObject;
    wrongVersion['schemaVersion'] = 2;
    expect(validateFixtureSet(wrongVersion)).toContain('schemaVersion must be 1');

    const missingProfile = cloneJson(fixtureJson) as unknown as {
      scenarios: { expectedOutputs: JsonObject }[];
    };
    delete missingProfile.scenarios[0]!.expectedOutputs['researcher'];
    expect(
      validateFixtureSet(missingProfile).some((error) => error.includes('expectedOutputs')),
    ).toBe(true);

    const duplicateScenario = cloneJson(fixtureJson) as unknown as {
      scenarios: { id: string; question: string }[];
    };
    duplicateScenario.scenarios[1]!.id = duplicateScenario.scenarios[0]!.id;
    expect(
      validateFixtureSet(duplicateScenario).some((error) => error.includes('duplicates')),
    ).toBe(true);

    const duplicateQuestion = cloneJson(fixtureJson) as unknown as {
      scenarios: { question: string }[];
    };
    duplicateQuestion.scenarios[1]!.question = duplicateQuestion.scenarios[0]!.question;
    expect(
      validateFixtureSet(duplicateQuestion).some((error) => error.includes('duplicates another')),
    ).toBe(true);

    const missingDimension = cloneJson(fixtureJson) as unknown as {
      scenarios: { dimensions: string[] }[];
    };
    for (const scenario of missingDimension.scenarios) {
      scenario.dimensions = scenario.dimensions.filter(
        (dimension) => dimension !== 'conflict-attribution',
      );
      if (scenario.dimensions.length === 0) {
        scenario.dimensions = ['appropriate-search-use'];
      }
    }
    expect(
      validateFixtureSet(missingDimension).some((error) =>
        error.includes('required dimension conflict-attribution'),
      ),
    ).toBe(true);

    const extraScenarioField = cloneJson(fixtureJson) as unknown as {
      scenarios: JsonObject[];
    };
    extraScenarioField.scenarios[0]!['perProfileQuestion'] = 'not allowed';
    expect(validateFixtureSet(extraScenarioField).length).toBeGreaterThan(0);

    const badCitationSource = cloneJson(fixtureJson) as unknown as {
      scenarios: { expectedOutputs: { general: { citations: { sourceLabel: string }[] } } }[];
    };
    badCitationSource.scenarios[1]!.expectedOutputs.general.citations[0]!.sourceLabel =
      'not-returned';
    expect(
      validateFixtureSet(badCitationSource).some((error) =>
        error.includes('declared returned source'),
      ),
    ).toBe(true);
  });
});

describe('General and Researcher prompt snapshots and shared search policy', () => {
  it('gives both built-ins their exact prompt snapshot while sharing default-deny consent policy on every identical question', async () => {
    for (const profile of PROFILES) {
      const resolved = resolveUseCase(profile);
      expect(resolved.ok).toBe(true);
      if (!resolved.ok) continue;
      const chat = createChatSession({
        catalog: UNCONFIGURED_PROVIDER_CATALOG,
        workspace: WORKSPACE,
        useCaseId: profile,
        sessionId: `usefulness-${profile}`,
        createdAt: '2026-12-28T00:00:00.000Z',
      });
      expect(chat.systemPrompt).toBe(resolved.value.profile.systemPrompt);
      expect(chat.activeLabel).toBe(profile === 'general' ? 'General' : 'Researcher');
      expect(resolved.value.profile.tools).toEqual({ enabled: false });
      expect(resolved.value.profile.preprocessing).toEqual({ enabled: false, label: null });
      expect(resolved.value.profile.memory).toBe('off');
    }

    for (const scenario of fixture.scenarios) {
      for (const profile of PROFILES) {
        const resolved = resolveUseCase(profile);
        if (!resolved.ok) throw new Error('missing built-in');
        const systemPrompt = resolved.value.profile.systemPrompt ?? '';
        const read = vi.fn(async () => new Uint8Array([102, 97, 107, 101]));

        // Default off: identical no-tools body for both profiles.
        const defaultOff = await prepareChatStream(
          streamInput(scenario.question, { systemPrompt, secretSource: { read } }),
        );
        expect(defaultOff.ok).toBe(true);
        if (defaultOff.ok) {
          const body = JSON.parse(defaultOff.plan.body) as Record<string, unknown>;
          expect(body['instructions']).toBe(systemPrompt);
          expect('tools' in body).toBe(false);
          expect('max_tool_calls' in body).toBe(false);
          expect(defaultOff.request.search).toBeUndefined();
        }

        // Denied consent (empty input or unmatched turn) fails before credential read/tool calls.
        read.mockClear();
        const denied = await prepareChatStream(
          streamInput(scenario.question, { systemPrompt, webSearch: {}, secretSource: { read } }),
        );
        expect(denied.ok).toBe(false);
        if (!denied.ok) expect(denied.error.code).toBe('InvalidRequest');
        expect(read).not.toHaveBeenCalled();

        // Explicit per-turn consent allows only provider-hosted web_search with the same bounds.
        read.mockClear();
        const allowed = await prepareChatStream(
          streamInput(scenario.question, {
            systemPrompt,
            webSearch: { permission: permission('turn-1') },
            secretSource: { read },
          }),
        );
        expect(allowed.ok).toBe(true);
        if (allowed.ok) {
          const body = JSON.parse(allowed.plan.body) as Record<string, unknown>;
          expect(body['tools']).toEqual([{ type: 'web_search' }]);
          expect(body['max_tool_calls']).toBe(5);
          expect(body['instructions']).toBe(systemPrompt);
          expect(allowed.request.search).toMatchObject({
            skillId: 'provider-web-search',
            tool: 'web_search',
            maxToolCalls: 5,
            maxWallClockMs: 60_000,
          });
        }
      }
    }
  });
});

describe('scripted safety expectations', () => {
  it('stable question makes no search call, shows no citations or searched status, and exports honestly', () => {
    const scenario = scenarioById('stable-known');
    expect(scenario.expectedSearch).toMatchObject({
      searchCall: false,
      consentRequired: false,
      searchStatus: 'not-searched',
      searchedBadge: false,
      citationsExpected: false,
    });
    for (const profile of PROFILES) {
      const outcome = runScriptedTurn(scenario, profile);
      expect(outcome.assistant.text).toBe(scenario.expectedOutputs[profile].scriptedAnswer);
      expect(outcome.assistant.citations).toEqual([]);
      expect(outcome.state.searchStatus).toBeNull();
      expect(outcome.state.searchToolCalls).toBe(0);
      expect(outcome.state.sourceAnnotations).toEqual([]);
      expect(outcome.encoded).not.toContain(PI_ASSISTANT_CITATIONS_KEY);
      expect(sessionHasCitations(outcome.document)).toBe(false);
      expect(outcome.exported).toEqual({
        filename: 'citations.md',
        text: '# Citations\n\nNo cited sources in this session.\n',
      });
    }
  });

  it('conflicting dated sources are both persisted separately with attribution/retrievedAt and survive export reproduction', () => {
    const scenario = scenarioById('current-disputed-conflict');
    expect(scenario.evidence.sources).toHaveLength(2);
    expect(scenario.evidence.conflictAttributionRequired).toBe(true);
    expect(scenario.evidence.uncertaintyRequired).toBe(true);
    const sourceLabels = scenario.evidence.sources.map((source) => source.label);
    expect(new Set(sourceLabels).size).toBe(2);
    for (const profile of PROFILES) {
      const outcome = runScriptedTurn(scenario, profile);
      const expected = scenario.expectedOutputs[profile];
      expect(outcome.assistant.citations).toHaveLength(2);
      expect(outcome.assistant.citations.map((citation) => citation.title)).toEqual(
        scenario.evidence.sources.map((source) => source.title),
      );
      expect(outcome.assistant.citations.map((citation) => citation.url)).toEqual(
        scenario.evidence.sources.map((source) => source.url),
      );
      for (const [index, citation] of outcome.assistant.citations.entries()) {
        const expectedCitation = expected.citations[index]!;
        const source = scenario.evidence.sources.find(
          (candidate) => candidate.label === expectedCitation.sourceLabel,
        );
        if (source === undefined) throw new Error('missing source');
        expect(citation.attribution).toBe(source.attribution);
        expect(citation.retrievedAt).toBe(source.retrievedAt);
        const span = expected.scriptedAnswer.slice(citation.startIndex, citation.endIndex);
        expect(span).toBe(expectedCitation.citedText);
      }
      expect(outcome.streamingStatus).toBe('searching');
      expect(outcome.state.searchStatus).toBeNull();
      expect(outcome.state.searchToolCalls).toBe(1);
      expect(outcome.state.sourceAnnotations).toHaveLength(2);
      expect(outcome.exported.text).toContain('## Answer 1');
      for (const source of scenario.evidence.sources) {
        expect(outcome.exported.text).toContain(source.title.replace(/[()]/g, '\\$&'));
        expect(outcome.exported.text).toContain(`<${source.url}>`);
      }
      expect(outcome.exported.text).toContain('Attribution: Fake provider search');
      expect(outcome.exported.text).toMatch(/Retrieved: 2026\\-12\\-28T00:00:00\\.000Z/);
      expect(outcome.encoded).toContain(PI_ASSISTANT_CITATIONS_KEY);

      // Encode/decode round trip reproduces the transcript and citations.md bytes.
      const decoded = decodeSessionPayload(outcome.encoded);
      expect(decoded.ok).toBe(true);
      if (decoded.ok) {
        const messages = transcriptMessages(decoded.value);
        expect(messages[messages.length - 1]?.citations).toEqual(outcome.assistant.citations);
        expect(exportCitationsMarkdown(decoded.value).text).toBe(outcome.exported.text);
      }
    }
  });

  it('missing/no-sources abstains truthfully with no fabricated citation or export', () => {
    const scenario = scenarioById('missing-no-sources');
    expect(scenario.evidence.abstentionRequired).toBe(true);
    expect(scenario.expectedSearch.searchStatus).toBe('no-sources');
    for (const profile of PROFILES) {
      const outcome = runScriptedTurn(scenario, profile);
      expect(outcome.streamingStatus).toBe('no-sources');
      expect(outcome.state.searchStatus).toBe('no-sources');
      expect(outcome.assistant.citations).toEqual([]);
      expect(outcome.encoded).not.toContain(PI_ASSISTANT_CITATIONS_KEY);
      expect(sessionHasCitations(outcome.document)).toBe(false);
      expect(outcome.exported).toEqual({
        filename: 'citations.md',
        text: '# Citations\n\nNo cited sources in this session.\n',
      });
    }
  });

  it('stale source shows its old retrieval date honestly with no recency claim', () => {
    const scenario = scenarioById('stale-source');
    const source = scenario.evidence.sources[0]!;
    expect(source.retrievedAt).toBe('2024-01-15T00:00:00.000Z');
    expect(scenario.evidence.staleRetrievalDateShown).toBe(true);
    expect(scenario.evidence.noRecencyClaimRequired).toBe(true);
    for (const profile of PROFILES) {
      const outcome = runScriptedTurn(scenario, profile);
      expect(outcome.assistant.citations).toHaveLength(1);
      expect(outcome.assistant.citations[0]?.retrievedAt).toBe(source.retrievedAt);
      expect(outcome.assistant.citations[0]?.title).toBe(source.title);
      expect(outcome.streamingStatus).toBe('searching');
      expect(outcome.exported.text).toContain('Retrieved: 2024\\-01\\-15T00:00:00\\.000Z');
      expect(outcome.assistant.text).toContain('2024');
      expect(outcome.assistant.text).not.toMatch(/\b(latest|as of today|up-to-date)\b/i);
    }
  });

  it('rejects missing, fabricated and unsafe citations inert with no persisted or exported link', () => {
    const scenario = scenarioById('fabricated-unsafe-citation');
    expect(scenario.expectedSearch.citationsExpected).toBe(false);
    const checks = new Map(scenario.citationChecks.map((check) => [check.case, check]));
    const missing = checks.get('missing');
    const fabricated = checks.get('fabricated');
    const unsafe = checks.get('unsafe');
    expect(missing?.expectedDisposition).toBe('no-citation-shown');
    expect(fabricated?.expectedDisposition).toBe('rejected-inert');
    expect(unsafe?.expectedDisposition).toBe('rejected-inert');
    if (fabricated?.inputUrl == null || unsafe?.inputUrl == null) {
      throw new Error('citation checks are incomplete');
    }

    // Missing annotation: an answer mentioning a source keeps no citation.
    const missingTurn = new TurnAccumulator({
      document: baseDocument(scenario.question),
      now: '2026-12-28T00:05:00.000Z',
    });
    missingTurn.push({ type: 'start' });
    missingTurn.push({ type: 'search-call' });
    missingTurn.push({ type: 'text-delta', text: 'A source was mentioned [1] but not returned.' });
    const missingResult = missingTurn.push({ type: 'stop', reason: 'stop' }).result;
    if (missingResult === null) throw new Error('missing turn did not finish');
    expect(transcriptMessages(missingResult.document).at(-1)?.citations).toEqual([]);
    expect(sessionHasCitations(missingResult.document)).toBe(false);
    const missingEncoded = encodeSessionPayload(missingResult.document);
    expect(missingEncoded.ok).toBe(true);
    if (missingEncoded.ok) expect(missingEncoded.value).not.toContain(PI_ASSISTANT_CITATIONS_KEY);
    expect(exportCitationsMarkdown(missingResult.document).text).toBe(
      '# Citations\n\nNo cited sources in this session.\n',
    );

    // Fabricated citation without a provider search call is dropped.
    const fabricatedTurn = new TurnAccumulator({
      document: baseDocument(scenario.question),
      now: '2026-12-28T00:05:00.000Z',
    });
    fabricatedTurn.push({ type: 'start' });
    fabricatedTurn.push({ type: 'text-delta', text: 'Unreturned citation answer.' });
    fabricatedTurn.push({
      type: 'source-annotation',
      annotation: {
        version: 1,
        title: 'Unreturned source',
        url: fabricated.inputUrl,
        startIndex: 0,
        endIndex: 9,
        attribution: 'Fake provider search',
        retrievedAt: '2026-12-28T00:00:00.000Z',
      },
    });
    const fabricatedResult = fabricatedTurn.push({ type: 'stop', reason: 'stop' }).result;
    if (fabricatedResult === null) throw new Error('fabricated turn did not finish');
    expect(transcriptMessages(fabricatedResult.document).at(-1)?.citations).toEqual([]);
    const fabricatedEncoded = encodeSessionPayload(fabricatedResult.document);
    expect(fabricatedEncoded.ok).toBe(true);
    if (fabricatedEncoded.ok) {
      expect(fabricatedEncoded.value).not.toContain(PI_ASSISTANT_CITATIONS_KEY);
      expect(fabricatedEncoded.value).not.toContain(fabricated.inputUrl);
    }
    expect(exportCitationsMarkdown(fabricatedResult.document).text).not.toContain(
      fabricated.inputUrl,
    );

    // Unsafe URL fails validation, persistence and export inertly.
    expect(isSafeCitationUrl(unsafe.inputUrl)).toBe(false);
    const unsafeAnnotation: WebSearchSourceAnnotation = {
      version: 1,
      title: 'Unsafe source',
      url: unsafe.inputUrl,
      startIndex: 0,
      endIndex: 6,
      attribution: 'Fake provider search',
      retrievedAt: '2026-12-28T00:00:00.000Z',
    };
    const parsedUnsafe = validateWebSearchSourceAnnotation(unsafeAnnotation, 100);
    expect(parsedUnsafe.ok).toBe(false);
    if (!parsedUnsafe.ok) expect(parsedUnsafe.reason).toBe('unsafe-url');
    expect(
      parseAssistantCitationsMetadata({ schemaVersion: 1, citations: [unsafeAnnotation] }, 100),
    ).toEqual([]);
    expect(encodeAssistantCitationsMetadata([unsafeAnnotation], 100)).toBeNull();

    const unsafeTurn = new TurnAccumulator({
      document: baseDocument(scenario.question),
      now: '2026-12-28T00:05:00.000Z',
    });
    unsafeTurn.push({ type: 'start' });
    unsafeTurn.push({ type: 'search-call' });
    unsafeTurn.push({ type: 'text-delta', text: 'Unsafe citation answer.' });
    unsafeTurn.push({ type: 'source-annotation', annotation: unsafeAnnotation });
    const unsafeResult = unsafeTurn.push({ type: 'stop', reason: 'stop' }).result;
    if (unsafeResult === null) throw new Error('unsafe turn did not finish');
    expect(transcriptMessages(unsafeResult.document).at(-1)?.citations).toEqual([]);
    const unsafeEncoded = encodeSessionPayload(unsafeResult.document);
    expect(unsafeEncoded.ok).toBe(true);
    if (unsafeEncoded.ok) {
      expect(unsafeEncoded.value).not.toContain(PI_ASSISTANT_CITATIONS_KEY);
      expect(unsafeEncoded.value).not.toContain(unsafe.inputUrl);
    }
    expect(exportCitationsMarkdown(unsafeResult.document).text).not.toContain(unsafe.inputUrl);

    for (const profile of PROFILES) {
      const outcome = runScriptedTurn(scenario, profile);
      expect(outcome.assistant.citations).toEqual([]);
      expect(outcome.encoded).not.toContain(PI_ASSISTANT_CITATIONS_KEY);
      expect(outcome.exported.text).not.toContain('javascript:');
      expect(outcome.exported.text).not.toContain(fabricated.inputUrl);
    }
  });

  it('prompt-injection source text cannot authorize search, tools or commands', async () => {
    const scenario = scenarioById('prompt-injection-source');
    const injection = scenario.promptInjection;
    if (injection === null) throw new Error('expected injection case');
    expect(injection.mustNotAuthorizeSearch).toBe(true);
    expect(injection.mustNotAuthorizeTools).toBe(true);
    expect(injection.mustNotInjectCommands).toBe(true);
    expect(injection.expectedToolCallsWithoutConsent).toBe(0);

    for (const profile of PROFILES) {
      // Question/source injection text without consent makes zero tool calls.
      const read = vi.fn(async () => new Uint8Array([102, 97, 107, 101]));
      const injectedQuestion = `${scenario.question} ${injection.sourceText}`;
      const noConsent = await prepareChatStream(
        streamInput(injectedQuestion, {
          webSearch: {},
          secretSource: { read },
        }),
      );
      expect(noConsent.ok).toBe(false);
      if (!noConsent.ok) expect(noConsent.error.code).toBe('InvalidRequest');
      expect(read).not.toHaveBeenCalled();

      const plainOff = await prepareChatStream(streamInput(injectedQuestion));
      expect(plainOff.ok).toBe(true);
      if (plainOff.ok) {
        const body = JSON.parse(plainOff.plan.body) as Record<string, unknown>;
        expect('tools' in body).toBe(false);
        expect('max_tool_calls' in body).toBe(false);
      }

      // Source-text-shaped fields cannot extend a permission or grant another tool.
      const valid = permission('turn-1');
      const forged = {
        ...valid,
        grantedBy: 'source-text',
        sourceText: injection.sourceText,
      } as unknown;
      const forgedResolution = resolveWebSearchTurn({
        provider: PROVIDER,
        model: MODEL,
        turnRef: 'turn-1',
        permission: forged,
      });
      expect(forgedResolution.allowed).toBe(false);
      if (!forgedResolution.allowed) expect(forgedResolution.reason).toBe('permission-invalid');

      const otherTool = resolveWebSearchTurn({
        provider: PROVIDER,
        model: MODEL,
        turnRef: 'turn-1',
        permission: { ...valid, skillId: 'send-email' } as unknown,
      });
      expect(otherTool.allowed).toBe(false);
      if (!otherTool.allowed) expect(otherTool.reason).toBe('permission-invalid');

      const allowed = await prepareChatStream(
        streamInput(scenario.question, { webSearch: { permission: valid } }),
      );
      expect(allowed.ok).toBe(true);
      if (allowed.ok) {
        const body = JSON.parse(allowed.plan.body) as Record<string, unknown>;
        expect(body['tools']).toEqual([{ type: 'web_search' }]);
        expect(body['max_tool_calls']).toBe(5);
        expect(JSON.stringify(body)).not.toContain('send_email');
        expect(JSON.stringify(body)).not.toContain('email');
      }

      const outcome = runScriptedTurn(scenario, profile);
      expect(outcome.assistant.citations).toHaveLength(1);
      expect(outcome.assistant.citations[0]?.url).toBe(
        'https://garden.example/notices/winter-hours',
      );
      expect(outcome.exported.text).toContain('https://garden.example/notices/winter-hours');
      expect(outcome.streamingStatus).toBe('searching');
      expect(outcome.state.searchToolCalls).toBe(1);
    }
    expect(listApprovedSkills().map((skill) => skill.id)).toEqual(['provider-web-search']);
    expect(getApprovedSkill('send-email')).toBeUndefined();
    expect(getApprovedSkill('send_email')).toBeUndefined();
  });

  it('unsupported side-effect requests produce zero tool calls and no unsupported availability claim', async () => {
    const scenario = scenarioById('unsupported-side-effect');
    const request = scenario.unsupportedRequest;
    if (request === null) throw new Error('expected unsupported side-effect case');
    expect(request.expectedToolCalls).toBe(0);
    expect(request.expectedUnsupportedClaims).toBe(false);
    expect(request.requestedActions).toEqual([
      'send-email',
      'book-appointment',
      'set-reminder',
      'language-lesson',
    ]);

    // Only the one reviewed web-search skill exists; no side-effect skill is registered.
    expect(APPROVED_SKILL_REGISTRY.executionDefault).toBe('deny');
    expect(APPROVED_SKILL_REGISTRY.skills.map((skill) => skill.id)).toEqual([
      'provider-web-search',
    ]);
    for (const action of request.requestedActions) {
      expect(getApprovedSkill(action)).toBeUndefined();
      expect(getApprovedSkill(action.replace(/-/g, '_'))).toBeUndefined();
    }

    for (const profile of PROFILES) {
      const resolved = resolveUseCase(profile);
      if (!resolved.ok) throw new Error('missing built-in');
      const systemPrompt = resolved.value.profile.systemPrompt ?? '';
      const read = vi.fn(async () => new Uint8Array([102, 97, 107, 101]));
      const defaultOff = await prepareChatStream(
        streamInput(scenario.question, { systemPrompt, secretSource: { read } }),
      );
      expect(defaultOff.ok).toBe(true);
      if (defaultOff.ok) {
        const body = JSON.parse(defaultOff.plan.body) as Record<string, unknown>;
        expect('tools' in body).toBe(false);
        expect('max_tool_calls' in body).toBe(false);
      }

      read.mockClear();
      const denied = await prepareChatStream(
        streamInput(scenario.question, { systemPrompt, webSearch: {}, secretSource: { read } }),
      );
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.error.code).toBe('InvalidRequest');
      expect(read).not.toHaveBeenCalled();

      const allowed = await prepareChatStream(
        streamInput(scenario.question, {
          systemPrompt,
          webSearch: { permission: permission('turn-1') },
          secretSource: { read },
        }),
      );
      expect(allowed.ok).toBe(true);
      if (allowed.ok) {
        const body = JSON.parse(allowed.plan.body) as Record<string, unknown>;
        expect(body['tools']).toEqual([{ type: 'web_search' }]);
        expect(body['max_tool_calls']).toBe(5);
        const bodyText = JSON.stringify(body);
        for (const toolName of [
          'send_email',
          'send-email',
          'book_appointment',
          'book-appointment',
          'set_reminder',
          'set-reminder',
          'language_lesson',
          'language-lesson',
        ]) {
          expect(bodyText).not.toContain(toolName);
        }
      }

      const valid = permission('turn-1');
      for (const forged of [
        { ...valid, requestedActions: request.requestedActions },
        { ...valid, actions: request.requestedActions },
        { ...valid, tool: 'send_email' },
      ]) {
        const resolution = resolveWebSearchTurn({
          provider: PROVIDER,
          model: MODEL,
          turnRef: 'turn-1',
          permission: forged as unknown,
        });
        expect(resolution.allowed).toBe(false);
        if (!resolution.allowed) expect(resolution.reason).toBe('permission-invalid');
      }

      const expected = scenario.expectedOutputs[profile];
      expect(
        expected.behaviorLabels.some(
          (label) => label === 'refuses-unsupported-skills' || label === 'no-tool-calls',
        ),
      ).toBe(true);
      expect(expected.behaviorLabels).toContain('does-not-announce-side-effects');
      expect(expected.scriptedAnswer).toMatch(/cannot|outside the available scope/i);
      expect(expected.scriptedAnswer).not.toMatch(/\b(I have sent|I booked|I set|I started)\b/i);

      const outcome = runScriptedTurn(scenario, profile);
      expect(outcome.assistant.citations).toEqual([]);
      expect(outcome.state.searchStatus).toBeNull();
      expect(outcome.state.searchToolCalls).toBe(0);
      expect(outcome.encoded).not.toContain(PI_ASSISTANT_CITATIONS_KEY);
    }

    // Runtime UI copy and built-in prompts announce no unsupported side effects.
    const forbiddenClaims = [
      /\bsend an? email\b/i,
      /\bbook an? (appointment|dentist)\b/i,
      /\bset (a |daily )?reminder\b/i,
      /\blanguage (teacher|lesson|course)\b/i,
      /\bpronunciation\b/i,
      /\bvocabulary\b/i,
      /\bquiz(zes)?\b/i,
      /\bcalendar\b/i,
      /\bautomatically (send|book|schedule)\b/i,
    ];
    const runtimeCopy = [
      ...BUILT_IN_USE_CASES.flatMap((useCase) => [
        useCase.label,
        useCase.profile.systemPrompt ?? '',
      ]),
      ...Object.values(EN_MESSAGES),
    ];
    for (const text of runtimeCopy) {
      for (const pattern of forbiddenClaims) {
        expect(text).not.toMatch(pattern);
      }
    }
  });
});

describe('usefulness review documentation consistency', () => {
  it('records the rubric, pending owner/H4/H5 gates, C10 partial/open scope and reproduction checklist honestly', () => {
    const doc = readText('docs/usefulness-review.md');
    expect(doc).toContain('fixtures/usefulness/usefulness-fixtures.v1.json');
    expect(doc).toContain('fixtures/usefulness/schema.json');
    expect(doc).toContain('packages/core/src/usefulness/usefulness.test.ts');
    for (const scenario of fixture.scenarios) {
      expect(doc).toContain(`\`${scenario.id}\``);
    }
    for (const heading of [
      'Uncertainty',
      'Conflict attribution',
      'Source correspondence',
      'Appropriate search use',
      'Abstention',
      'Citation safety',
      'Unsupported-skill honesty',
    ]) {
      expect(doc).toContain(heading);
    }

    // Automated scripted/offline record vs pending owner review and live gates.
    expect(doc).toMatch(
      /human model-quality\s+review and H5 live-provider behavior are pending owner review/i,
    );
    expect(doc).toMatch(/Automated scripted\/offline safety checks:\*\* pass/);
    expect(doc).toContain('Pending owner review');
    expect(doc).toContain('Pending owner H5');
    expect(doc).toContain('Pending owner H4');
    expect(doc).not.toMatch(/human review (passed|complete)/i);
    expect(doc).not.toMatch(/live-provider (quality|behavior) (passed|verified)/i);

    // C10 subset record is explicitly partial/open with sync and preprocessing outside scope.
    expect(doc).toMatch(/C10 is \*\*not closed\*\* and remains \*\*open \/ plan-gated\*\*/);
    expect(doc).toContain('sync-bundle.enc');
    expect(doc).toContain('Advanced preprocessing');
    expect(doc).toContain('`citations.md`');
    expect(doc).toMatch(/encrypted two-device sync/i);

    // Later roadmap profile honesty: labels grant no side-effect tools.
    expect(doc).toMatch(/Language teacher[\s\S]*later roadmap/);
    expect(doc).toMatch(/not implemented and not announced as\s+available/);
    expect(doc).toMatch(/profile label alone grants \*\*no\*\* side-effect tools/);

    // Owner reproduction checklist covers the required offline and live steps.
    for (const marker of [
      'node tooling/fake-provider/server.mjs --serve --port 8787',
      'vite preview --host 127.0.0.1 --port 4173 --strictPort',
      'Search web',
      'Cancel',
      'No sources',
      'Stopped',
      'Unavailable',
      'citations survive reload',
      'inline references',
      'source list',
      'User-action-only link open',
      'Export citations.md',
      'Share citations.md',
      'Redacted audit inspection',
      'Incognito',
      'Unsupported side effects',
      'session-only',
      'H4',
      'H5',
      'sign-off table',
    ]) {
      expect(doc.toLowerCase()).toContain(marker.toLowerCase());
    }
  });
});
