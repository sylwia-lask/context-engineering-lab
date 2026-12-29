import { SCENARIOS } from '../scenarios';
import { Agent } from './agent';
import { FlightTools, TOOL_DECLARATIONS } from './flights/flight-tools';
import { createStrategy } from './strategies';
import { EXTRACTION_INSTRUCTION, TRAVEL_STATE_SCHEMA } from './strategies/structured-state';
import { SUMMARY_INSTRUCTION } from './strategies/summarization';
import { buildSystemPrompt } from './system-prompt';
import { fakeClient, textResponse, callResponse } from './testing/llm-helpers';
import type { LlmRequest } from './types';

/** Any flight ID of the dataset: a template ID followed by a date. */
const FLIGHT_ID = /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{4}-\d{2}-\d{2}\b/;
const TEMPLATE_ID = /\bF\d{2}\b|\bGDN-[A-Z]{3}-(?:S|X|M-|L-)?\d+\b|\b[A-Z]{3}-GDN-\d+\b/;
const BENCHMARK_WORDS =
  /expected (answer|flight|constraint)|the answer is|ground truth|benchmark|scoring|\bscored\b|evaluat|verdict|optimal answer|memory-dependent|retention scenario/i;
/** Entities of the scenarios. They may appear in a user message, never in a strategy's own instructions. */
const SCENARIO_ENTITIES =
  /\bParis\b|\bVienna\b|\bAustria\b|Charleroi|Amsterdam|Copenhagen|Stockholm|Oslo|Zurich|\bRome\b|\bCDG\b|\bVIE\b|\bAMS\b|\bCRL\b|\bCPH\b|\bARN\b|\bOSL\b|Baltic Wing|Danube|SkyNorth|EuroHop|\bAT\b/;

const allExpectedIds = SCENARIOS.flatMap((s) =>
  s.build('long').turns.flatMap((t) => t.expectedFlightIds ?? []),
);

describe('ground truth isolation: model-facing instructions', () => {
  const systemPrompts = [buildSystemPrompt('default'), buildSystemPrompt('requirement-list')];
  const toolText = JSON.stringify(TOOL_DECLARATIONS);
  const strategyText = [
    SUMMARY_INSTRUCTION,
    EXTRACTION_INSTRUCTION,
    JSON.stringify(TRAVEL_STATE_SCHEMA),
  ];

  it('has at least one expected flight to look for', () => {
    expect(allExpectedIds.length).toBeGreaterThan(40);
  });

  it('system prompts contain no flight ID, no expected answer and no benchmark vocabulary', () => {
    for (const text of systemPrompts) {
      expect(text).not.toMatch(FLIGHT_ID);
      expect(text).not.toMatch(TEMPLATE_ID);
      expect(text).not.toMatch(BENCHMARK_WORDS);
      for (const id of new Set(allExpectedIds)) {
        expect(text).not.toContain(id);
        expect(text).not.toContain(id.replace('-2027-06-12', ''));
      }
    }
  });

  it('tool declarations, descriptions and parameter schemas contain no flight ID or answer', () => {
    expect(toolText).not.toMatch(FLIGHT_ID);
    expect(toolText).not.toMatch(TEMPLATE_ID);
    expect(toolText).not.toMatch(BENCHMARK_WORDS);
    expect(toolText).not.toContain('F03');
    for (const tool of TOOL_DECLARATIONS) {
      expect(JSON.stringify(tool)).not.toMatch(/e\.g\.\s*"[A-Z0-9]+-\d{4}/);
    }
    // The example airports are generic, they are not benchmark answers.
    expect(toolText).toContain('GDN');
  });

  it('the summarization and extraction instructions and the state schema carry no scenario entity', () => {
    for (const text of strategyText) {
      expect(text).not.toMatch(FLIGHT_ID);
      expect(text).not.toMatch(TEMPLATE_ID);
      expect(text).not.toMatch(BENCHMARK_WORDS);
      expect(text).not.toMatch(SCENARIO_ENTITIES);
      // No example time or date that could be mistaken for an answer.
      expect(text.replace(/HH:mm|YYYY-MM-DD/g, '')).not.toMatch(
        /\b\d{1,2}:\d{2}\b|\b\d{4}-\d{2}-\d{2}\b/,
      );
    }
  });

  it('the structured state schema lists general travel concepts and no expected value', () => {
    const properties = Object.keys((TRAVEL_STATE_SCHEMA as { properties: object }).properties);
    expect(properties).toEqual(
      expect.arrayContaining(['excludedCountries', 'earliestDeparture', 'checkedBaggageRequired']),
    );
    const enums = JSON.stringify(TRAVEL_STATE_SCHEMA).match(/"enum":\[[^\]]*\]/g) ?? [];
    expect(enums.join()).toContain('economy'); // allowed values of a field, not an answer
    expect(JSON.stringify(TRAVEL_STATE_SCHEMA)).not.toMatch(/"default"|"const"|"examples"/);
  });
});

describe('ground truth isolation: text that strategies add to a conversation', () => {
  /** Runs every strategy for six neutral turns and returns everything the model was sent, minus the neutral text. */
  async function strategyAddedText(): Promise<string[]> {
    const added: string[] = [];
    for (const id of ['summarization', 'structured-state', 'sliding-window', 'tool-pruning']) {
      const client = fakeClient((request: LlmRequest, n: number) => {
        if (request.responseJsonSchema) {
          return textResponse(JSON.stringify({}));
        }
        if (request.tools.length === 0) {
          return textResponse('NEUTRALSUMMARY');
        }
        const last = request.contents.at(-1);
        return last?.parts?.some((p) => p.functionResponse)
          ? textResponse('NEUTRALANSWER')
          : callResponse([
              {
                name: 'searchFlights',
                args: { origin: 'GDN', destination: 'BCN', date: '2027-06-12' },
              },
            ]);
      });
      const agent = new Agent({
        client,
        systemInstruction: buildSystemPrompt('default'),
        getModel: () => 'm',
        strategy: createStrategy(
          id,
          id === 'summarization' ? { triggerEveryTurns: 1, keepRecentTurns: 1 } : undefined,
        ),
      });
      for (let i = 1; i <= 6; i++) {
        await agent.send(`NEUTRALUSER${i}`);
      }
      for (const request of client.seen) {
        added.push(request.systemInstruction);
        for (const content of request.contents) {
          for (const part of content.parts ?? []) {
            if (part.text) {
              added.push(part.text);
            }
          }
        }
      }
    }
    return added
      .map((text) => text.replace(/NEUTRALUSER\d|NEUTRALANSWER|NEUTRALSUMMARY/g, '').trim())
      .filter((text) => text.length > 0);
  }

  it('contain no flight ID, answer, scenario entity or benchmark word', async () => {
    const texts = [...new Set(await strategyAddedText())];
    expect(texts.length).toBeGreaterThan(3);
    const strategyOnly = texts.filter(
      (text) =>
        text !== buildSystemPrompt('default') &&
        !text.startsWith('{') &&
        !text.startsWith('Previous requirements'),
    );
    expect(strategyOnly.some((t) => t.startsWith('Summary of the earlier conversation'))).toBe(
      true,
    );
    expect(strategyOnly.some((t) => t.startsWith('Current travel requirements'))).toBe(true);
    for (const text of strategyOnly) {
      expect(text).not.toMatch(FLIGHT_ID);
      expect(text).not.toMatch(BENCHMARK_WORDS);
      expect(text).not.toMatch(SCENARIO_ENTITIES);
    }
  });
});

describe('ground truth isolation: scenario fixtures', () => {
  it('no prompt, reference prompt or filler contains a flight ID or a benchmark word', () => {
    for (const scenario of SCENARIOS) {
      const instance = scenario.build('long');
      const texts = [
        ...instance.turns.map((t) => t.prompt),
        ...Object.values(instance.referencePrompts),
        ...instance.injectedContext.flatMap((t) => [t.user, t.assistant]),
      ];
      for (const text of texts) {
        expect(text, scenario.id).not.toMatch(FLIGHT_ID);
        expect(text, scenario.id).not.toMatch(TEMPLATE_ID);
        expect(text, scenario.id).not.toMatch(BENCHMARK_WORDS);
      }
    }
  });

  it('actual search results still contain real flight IDs. Nothing legitimate is removed.', () => {
    const result = new FlightTools('small').execute('searchFlights', {
      origin: 'GDN',
      destination: 'BCN',
      date: '2027-06-12',
    }) as { flights: { id: string }[] };
    expect(result.flights[0].id).toMatch(FLIGHT_ID);
    const details = new FlightTools('small').execute('getFlightDetails', {
      flightId: 'F03-2027-06-12',
    });
    expect((details as { id: string }).id).toBe('F03-2027-06-12');
  });
});
