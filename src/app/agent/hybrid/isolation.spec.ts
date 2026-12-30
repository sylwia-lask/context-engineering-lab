import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { EXTRACTION_INSTRUCTION, TRAVEL_STATE_SCHEMA } from '../strategies/structured-state';
import { TASK_DEFAULTS, buildSystemPrompt } from '../system-prompt';
import {
  HYBRID_COMMON_RULES,
  HYBRID_FULL_HISTORY_INSTRUCTION,
  HYBRID_INCREMENTAL_INSTRUCTION,
  HYBRID_REQUIREMENTS_SCHEMA,
} from './requirements';

/**
 * The production side of a hybrid architecture must know nothing that the evaluation layer or a
 * scenario knows. These tests read the source files themselves, so a forbidden import fails the build
 * of the tests instead of being discovered in a result.
 */
const DIRECTORY = join(process.cwd(), 'src', 'app', 'agent', 'hybrid');
const SOURCES = readdirSync(DIRECTORY)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
  .map((f) => ({ file: f, text: readFileSync(join(DIRECTORY, f), 'utf8') }));

/** Only the code: comments may explain the boundary in words. */
const codeOf = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');

describe('dependency boundary of the hybrid architectures', () => {
  it('finds the production sources', () => {
    expect(SOURCES.map((s) => s.file)).toEqual(
      expect.arrayContaining([
        'solver.ts',
        'decision.ts',
        'hybrid-agent.ts',
        'requirements.ts',
        'response.ts',
      ]),
    );
  });

  it('imports nothing from the evaluation layer, the scenarios or the benchmark', () => {
    for (const { file, text } of SOURCES) {
      const imports = [...text.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
      for (const path of imports) {
        expect(path, `${file} imports ${path}`).not.toMatch(
          /evaluation|scenarios|benchmark|testing/,
        );
      }
    }
  });

  it('mentions no scenario, expected answer, counterfactual class or scoring concept in its code', () => {
    const forbidden =
      /expectedFlight|expectedConstraints|expectsNoFlight|counterfactual|requiresSelection|\bscored\b|\.scored|memoryAnalysis|verdict|groundTruth|scenarioId|turn\.label|evaluateTurn|optimalFlights|eligibleFlights|violatedConstraints/;
    for (const { file, text } of SOURCES) {
      expect(codeOf(text), file).not.toMatch(forbidden);
    }
  });

  it('is not the evaluator: the solver does not reuse evaluation code, and the evaluator does not use the solver', () => {
    const evaluationDirectory = join(process.cwd(), 'src', 'app', 'evaluation');
    for (const file of readdirSync(evaluationDirectory).filter((f) => f.endsWith('.ts'))) {
      const text = readFileSync(join(evaluationDirectory, file), 'utf8');
      expect(text, file).not.toMatch(/agent\/hybrid/);
    }
    const solver = SOURCES.find((s) => s.file === 'solver.ts')!.text;
    expect([...solver.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]).sort()).toEqual([
      '../flights/airports',
      '../flights/flights',
      '../flights/template',
      '../strategies/structured-state',
    ]);
  });

  it('only the agent shell knows how the model is called, and the solver and decision never call a model', () => {
    for (const file of ['solver.ts', 'decision.ts', 'response.ts']) {
      const text = SOURCES.find((s) => s.file === file)!.text;
      expect(codeOf(text), file).not.toMatch(/generate\(|sendOverhead|LlmClient|callModel/);
    }
  });
});

describe('what the extraction instructions say', () => {
  const texts = [
    HYBRID_FULL_HISTORY_INSTRUCTION,
    HYBRID_INCREMENTAL_INSTRUCTION,
    HYBRID_COMMON_RULES,
    JSON.stringify(HYBRID_REQUIREMENTS_SCHEMA),
  ];
  const FLIGHT_ID = /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{4}-\d{2}-\d{2}\b/;
  const TEMPLATE_ID = /\bF\d{2}\b|\bGDN-[A-Z]{3}-(?:S|X|M-|L-)?\d+\b|\b[A-Z]{3}-GDN-\d+\b/;
  const BENCHMARK_WORDS =
    /expected (answer|flight|constraint)|the answer is|ground truth|benchmark|scoring|\bscored\b|evaluat|verdict|optimal answer|memory-dependent|retention scenario/i;
  const SCENARIO_ENTITIES =
    /\bParis\b|\bVienna\b|\bAustria\b|Charleroi|Amsterdam|Copenhagen|Stockholm|Oslo|Zurich|\bRome\b|\bCDG\b|\bVIE\b|\bAMS\b|\bCRL\b|\bCPH\b|\bARN\b|\bOSL\b|Baltic Wing|Danube|SkyNorth|EuroHop|\bAT\b/;

  it('carry no flight ID, scenario entity, expected answer or benchmark vocabulary', () => {
    for (const text of texts) {
      expect(text).not.toMatch(FLIGHT_ID);
      expect(text).not.toMatch(TEMPLATE_ID);
      expect(text).not.toMatch(BENCHMARK_WORDS);
      expect(text).not.toMatch(SCENARIO_ENTITIES);
    }
  });

  it('state the shared task defaults and nothing else about the task, matching the base system prompt', () => {
    const prompt = buildSystemPrompt('default');
    expect(prompt).toContain(`(${TASK_DEFAULTS.origin})`);
    expect(prompt).toContain(`(${TASK_DEFAULTS.destination})`);
    expect(prompt).toContain(TASK_DEFAULTS.date);
    // The only date in the instructions is the shared default.
    for (const text of [HYBRID_FULL_HISTORY_INSTRUCTION, HYBRID_INCREMENTAL_INSTRUCTION]) {
      const dates = (text.replace(/YYYY-MM-DD/g, '').match(/\b\d{4}-\d{2}-\d{2}\b/g) ??
        []) as string[];
      expect(new Set(dates)).toEqual(new Set([TASK_DEFAULTS.date]));
      expect(text.replace(/HH:mm/g, '')).not.toMatch(/\b\d{1,2}:\d{2}\b/);
    }
  });

  it('extend Strategy E without editing it: its instruction and schema are embedded as they are', () => {
    expect(HYBRID_INCREMENTAL_INSTRUCTION.startsWith(EXTRACTION_INSTRUCTION)).toBe(true);
    const base = TRAVEL_STATE_SCHEMA as { properties: object; required: string[] };
    const hybrid = HYBRID_REQUIREMENTS_SCHEMA as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(Object.keys(hybrid.properties)).toEqual([
      ...Object.keys(base.properties),
      'selectionRequested',
      'currentSearchOnly',
    ]);
    expect(hybrid.required).toEqual([...base.required, 'selectionRequested', 'currentSearchOnly']);
    // Strategy E's own schema did not gain the new field.
    expect(Object.keys(base.properties)).not.toContain('selectionRequested');
    expect(EXTRACTION_INSTRUCTION).not.toContain('selectionRequested');
  });
});
