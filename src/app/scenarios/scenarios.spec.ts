import { allFlights, findFlightById, searchFlightDataset } from '../agent/flights/flights';
import { STEVE_SYSTEM_PROMPT } from '../agent/system-prompt';
import { DATASET_PROFILES, type DatasetProfile } from '../agent/flights/template';
import { optimalFlights } from '../evaluation/constraints';
import { validateTurns } from '../evaluation/engine';
import { CONFERENCE_SPEAKER, CONFERENCE_SPEAKER_TURNS, TRAVEL_DATE } from './conference-speaker';
import { CONTROLLED_CONTEXT } from './controlled-context';
import { estimateTurnTokens, fillerByCount, fillerByTokens } from './context-fixtures';
import { SCENARIO_LENGTHS, type ScenarioTurn } from './types';

const candidates = (turn: ScenarioTurn, profile: DatasetProfile) =>
  searchFlightDataset(
    turn.expectedConstraints.origin!,
    turn.expectedConstraints.destination!,
    turn.expectedConstraints.date!,
    profile,
  );

const ids = (...t: string[]) => t.map((x) => `${x}-${TRAVEL_DATE}`);

describe('conference speaker scenario', () => {
  const turns = CONFERENCE_SPEAKER_TURNS;

  it('has 5, 15 and 30 turns and each length is a prefix of the next', () => {
    const short = CONFERENCE_SPEAKER.build('short').turns;
    const medium = CONFERENCE_SPEAKER.build('medium').turns;
    const long = CONFERENCE_SPEAKER.build('long').turns;
    expect([short.length, medium.length, long.length]).toEqual([5, 15, 30]);
    expect(medium.slice(0, 5)).toEqual(short);
    expect(long.slice(0, 15)).toEqual(medium);
  });

  it('keeps the storyline prompts of the first five turns', () => {
    expect(turns[0].prompt).toContain('June 12, 2027');
    expect(turns[0].prompt).toContain('layover at CDG of at least four hours');
    expect(turns[1].prompt).toContain('12 hours at Charleroi Airport');
    expect(turns[2].prompt).toContain('Vienna');
    expect(turns[3].prompt).toContain('avoid Austria altogether');
    expect(turns[4].prompt).toContain('at least five hours at CDG');
  });

  it.each(DATASET_PROFILES)('has the expected winners in the %s profile', (profile) => {
    expect(validateTurns(turns, (t) => candidates(t as ScenarioTurn, profile))).toEqual([]);
  });

  it('has these explicit winners for every scored turn', () => {
    const winners = Object.fromEntries(
      turns.filter((t) => t.scored).map((t) => [t.id, t.expectedFlightIds]),
    );
    expect(winners).toEqual({
      't01-paris-lunch': ids('F03'),
      't02-financial-reality': ids('F06'),
      't03-networking': ids('F09'),
      't04-change-of-heart': ids('F03'),
      't05-corporate-sponsorship': ids('F13'),
      't06-checked-bag': ids('F03'),
      't07-earlier-arrival': ids('F10'),
      't09-direct-only': ids('F02'),
      't10-budget': ids('F03'),
      't11-shortest': ids('F02'),
      't13-paris-again': ids('F03'),
      't14-amsterdam': ids('GDN-AMS-S01'),
      't15-copenhagen': ids('GDN-CPH-S01'),
      't17-stockholm': ids('GDN-ARN-S01'),
      't19-oslo': ids('GDN-OSL-S01'),
      't20-back-to-barcelona': ids('F12'),
      't22-economy-again': ids('F09'),
      't23-longest-layover': ids('F09'),
      't24-paris-third-time': ids('F03'),
      't26-direct-no-bag': ids('F02'),
      't27-morning-person': ids('F01'),
      't28-business-direct': ids('F16'),
      't29-final-decision': ids('F01'),
    });
  });

  it('leaves the optimal flights unchanged when the dataset grows (controlled variable)', () => {
    for (const turn of turns.filter((t) => t.scored)) {
      const winnerIds = (profile: DatasetProfile) =>
        optimalFlights(candidates(turn, profile), turn.expectedConstraints, turn.objective).map(
          (f) => f.id,
        );
      expect(winnerIds('medium'), turn.id).toEqual(winnerIds('small'));
      expect(winnerIds('large'), turn.id).toEqual(winnerIds('small'));
    }
  });

  it('has a unique winner for every scored turn, so no tie ever decides a result', () => {
    for (const turn of turns.filter((t) => t.scored)) {
      expect(turn.expectedFlightIds, turn.id).toHaveLength(1);
    }
  });

  it('has traps: the obvious answer of an agent that keeps an obsolete requirement is wrong', () => {
    const byId = (id: string) => turns.find((t) => t.id === id)!;
    // Turn 2: an agent that still wants the Paris layover and 9 AM picks F03, not F06.
    expect(byId('t02-financial-reality').expectedFlightIds).not.toEqual(ids('F03'));
    // Turn 22: an agent that still avoids Austria picks F03, not F09.
    expect(byId('t22-economy-again').expectedFlightIds).not.toEqual(ids('F03'));
    // Turn 27: an agent that keeps the 8 AM limit picks F02, not F01.
    expect(byId('t27-morning-person').expectedFlightIds).not.toEqual(ids('F02'));
  });

  it('marks chatter turns unscored and decisions scored', () => {
    const unscored = turns.filter((t) => !t.scored).map((t) => t.id);
    expect(unscored).toEqual([
      't08-champagne',
      't12-vienna-reminder',
      't16-french-lunch',
      't18-alternative-airports',
      't21-shirts',
      't25-vienna-worth-it',
      't30-recap',
    ]);
    expect(turns.filter((t) => !t.scored).every((t) => !t.requiresSelection)).toBe(true);
    expect(turns.filter((t) => t.scored)).toHaveLength(23);
  });

  it('gives every scored turn a standalone reference prompt', () => {
    const { referencePrompts } = CONFERENCE_SPEAKER.build('long');
    for (const turn of turns.filter((t) => t.scored)) {
      expect(referencePrompts[turn.id], turn.id).toBeTruthy();
    }
    expect(Object.keys(referencePrompts)).toHaveLength(23);
  });
});

describe('ground truth isolation', () => {
  const FLIGHT_ID = /\b(F\d{2}|GDN-[A-Z]{3}-[A-Z]?\d+)\b/;

  it('never puts flight IDs, answers or scoring in anything the agent receives', () => {
    const scenarios = [CONFERENCE_SPEAKER.build('long'), CONTROLLED_CONTEXT.build('long')];
    for (const scenario of scenarios) {
      for (const turn of scenario.turns) {
        expect(turn.prompt).not.toMatch(FLIGHT_ID);
        expect(turn.prompt).not.toMatch(/expected|correct answer|score|benchmark/i);
      }
      for (const prompt of Object.values(scenario.referencePrompts)) {
        expect(prompt).not.toMatch(FLIGHT_ID);
      }
      for (const injected of scenario.injectedContext) {
        expect(injected.user + injected.assistant).not.toMatch(FLIGHT_ID);
      }
    }
    expect(STEVE_SYSTEM_PROMPT).not.toMatch(FLIGHT_ID);
    expect(STEVE_SYSTEM_PROMPT).not.toMatch(/benchmark|expected|score/i);
  });
});

describe('same task, more context scenario', () => {
  it('has the identical decision and expectation at every length', () => {
    const [short, medium, long] = SCENARIO_LENGTHS.map((l) => CONTROLLED_CONTEXT.build(l));
    expect(medium.turns).toEqual(short.turns);
    expect(long.turns).toEqual(short.turns);
    expect(short.turns).toHaveLength(1);
  });

  it('varies only the amount of injected context', () => {
    const sizes = SCENARIO_LENGTHS.map((l) => CONTROLLED_CONTEXT.build(l).injectedContext.length);
    expect(sizes).toEqual([2, 8, 20]);
    const long = CONTROLLED_CONTEXT.build('long').injectedContext;
    expect(CONTROLLED_CONTEXT.build('medium').injectedContext).toEqual(long.slice(0, 8));
    // Even the smallest filler contains real tool output, so tool output is not a hidden variable.
    expect(CONTROLLED_CONTEXT.build('short').injectedContext.some((t) => t.toolCalls)).toBe(true);
  });

  it('can be sized by a token target, and the estimate grows with the target', () => {
    const totals = [2_000, 10_000, 40_000].map((target) => {
      const turns = fillerByTokens(target);
      const total = turns.reduce((n, t) => n + estimateTurnTokens(t), 0);
      expect(total).toBeGreaterThanOrEqual(target);
      // It overshoots by at most one turn: one search result is about 4,000 tokens.
      expect(total).toBeLessThan(target + 6_000);
      return total;
    });
    expect(totals[1]).toBeGreaterThan(totals[0]);
    expect(totals[2]).toBeGreaterThan(totals[1]);
    const built = CONTROLLED_CONTEXT.build('short', { targetContextTokens: 10_000 });
    expect(built.injectedContext).toEqual(fillerByTokens(10_000));
    expect(built.turns).toEqual(CONTROLLED_CONTEXT.build('short').turns);
  });

  it('is deterministic', () => {
    expect(fillerByTokens(20_000)).toEqual(fillerByTokens(20_000));
    expect(fillerByCount(20)).toEqual(CONTROLLED_CONTEXT.build('long').injectedContext);
  });
  it('has a valid winner in every profile', () => {
    const turn = CONTROLLED_CONTEXT.build('short').turns[0];
    for (const profile of DATASET_PROFILES) {
      expect(validateTurns([turn], (t) => candidates(t as ScenarioTurn, profile))).toEqual([]);
    }
    expect(turn.expectedFlightIds).toEqual(ids('F13'));
  });

  it('keeps filler neutral: unrelated to the task and not teaching the model what to do', () => {
    for (const filler of fillerByTokens(60_000)) {
      const text = filler.user + ' ' + filler.assistant;
      expect(text).not.toMatch(/barcelona|BCN|business class|CDG|nothing before|austria/i);
      // No flight IDs, no answer-like text.
      expect(text).not.toMatch(/\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{4}-\d{2}-\d{2}\b/);
      // The assistant neither refuses to select nor promises to select. It does not prime behaviour.
      expect(filler.assistant).not.toMatch(
        /\b(not|never|won't|will not|no)\b.*\b(select|recommend|choose|pick)|\bselect(ed)?\b|\brecommend/i,
      );
      expect(filler.user).not.toMatch(/\b(prefer|always|never|must|refuse)\b/i);
      for (const call of filler.toolCalls ?? []) {
        expect(call.args['destination']).not.toBe('BCN');
        expect(call.args['origin']).not.toBe('BCN');
      }
    }
  });
});
void allFlights;
void findFlightById;
