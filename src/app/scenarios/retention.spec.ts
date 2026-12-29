import { searchFlightDataset } from '../agent/flights/flights';
import { allTemplates } from '../agent/flights/dataset';
import { AIRPORTS } from '../agent/flights/airports';
import { DATASET_PROFILES, type DatasetProfile } from '../agent/flights/template';
import { optimalFlights } from '../evaluation/constraints';
import { validateTurns } from '../evaluation/engine';
import type { ConstraintKey, FlightConstraints, OptimizationObjective } from '../evaluation/types';
import { RETENTION, RETENTION_TURNS } from './retention';
import {
  RETENTION_PAIR_A,
  RETENTION_PAIR_B,
  RETENTION_PAIR_FINAL_PROMPT,
} from './retention-paired';
import type { ScenarioTurn } from './types';

const DEFAULTS: FlightConstraints = { origin: 'GDN', destination: 'BCN', date: '2027-06-12' };
const scored = RETENTION_TURNS.filter((t) => t.scored);
const numberOf = (id: string) => RETENTION_TURNS.findIndex((t) => t.id === id);

/** The constraints of a turn as an agent sees them that has forgotten one requirement. A forgotten destination falls back to the default route of the system prompt. */
function forgetting(turn: ScenarioTurn, key: ConstraintKey): FlightConstraints {
  // The Paris lunch is one wish: a layover at CDG with a minimum length. Forgetting it drops both.
  const group: readonly ConstraintKey[] =
    key === 'requiredLayoverAirport' || key === 'minimumLayoverMinutes'
      ? ['requiredLayoverAirport', 'minimumLayoverMinutes']
      : [key];
  const rest = { ...turn.expectedConstraints } as Record<string, unknown>;
  group.forEach((k) => delete rest[k]);
  return key === 'destination'
    ? { ...(rest as FlightConstraints), destination: DEFAULTS.destination }
    : (rest as FlightConstraints);
}

const winners = (
  profile: DatasetProfile,
  c: FlightConstraints,
  objective: OptimizationObjective,
): string[] =>
  optimalFlights(searchFlightDataset(c.origin!, c.destination!, c.date!, profile), c, objective)
    .map((f) => f.id)
    .sort();

// ---------------------------------------------------------------------------------------------
// An independent solver. It reads the raw flight templates and re-implements every rule from the
// definition of the requirement, so a mistake in evaluation/constraints.ts cannot hide here.
// ---------------------------------------------------------------------------------------------
const TIERS: Record<DatasetProfile, string[]> = {
  small: ['base'],
  medium: ['base', 'medium'],
  large: ['base', 'medium', 'large'],
};
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const countryOf = (code: string) => AIRPORTS.find((a) => a.code === code)!.countryCode;

function independentWinners(
  profile: DatasetProfile,
  c: FlightConstraints,
  objective: OptimizationObjective,
): string[] {
  const scoredFlights: { id: string; key: number }[] = [];
  for (const t of allTemplates()) {
    if (!TIERS[profile].includes(t.tier ?? 'base')) continue;
    const s = t.segments;
    if (s[0].from !== c.origin || s.at(-1)!.to !== c.destination) continue;
    const dep = minutes(s[0].departs);
    const arr = minutes(s.at(-1)!.arrives);
    const stops = s.slice(1).map((leg, i) => ({
      airport: leg.from,
      wait: minutes(leg.departs) - minutes(s[i].arrives),
    }));
    if (c.cabinClass && t.cabin !== c.cabinClass) continue;
    if (c.earliestDeparture && dep < minutes(c.earliestDeparture)) continue;
    if (c.latestDeparture && dep > minutes(c.latestDeparture)) continue;
    if (c.latestArrival && arr > minutes(c.latestArrival)) continue;
    if (c.maximumPrice !== undefined && t.price > c.maximumPrice) continue;
    if (c.directOnly && s.length !== 1) continue;
    if (c.maximumStops !== undefined && s.length - 1 > c.maximumStops) continue;
    if (c.checkedBaggageRequired && !/^[1-9]/.test(t.baggage.checked)) continue;
    if (c.excludedAirlines?.some((a) => s.some((leg) => leg.airline === a))) continue;
    if (c.excludedAirports?.some((a) => stops.some((x) => x.airport === a))) continue;
    if (c.excludedCountries?.some((k) => stops.some((x) => countryOf(x.airport) === k))) continue;
    const relevant = c.requiredLayoverAirport
      ? stops.filter((x) => x.airport === c.requiredLayoverAirport)
      : stops;
    if (c.requiredLayoverAirport && relevant.length === 0) continue;
    if (c.minimumLayoverMinutes !== undefined) {
      if (relevant.length === 0 || relevant.some((x) => x.wait < c.minimumLayoverMinutes!))
        continue;
    }
    if (
      c.maximumLayoverMinutes !== undefined &&
      relevant.some((x) => x.wait > c.maximumLayoverMinutes!)
    ) {
      continue;
    }
    const key =
      objective === 'cheapest'
        ? t.price
        : objective === 'shortest'
          ? arr - dep
          : objective === 'latest-departure'
            ? -dep
            : -(relevant.length ? Math.max(...relevant.map((x) => x.wait)) : 0);
    scoredFlights.push({ id: `${t.id}-${c.date}`, key });
  }
  const best = Math.min(...scoredFlights.map((f) => f.key));
  return scoredFlights
    .filter((f) => f.key === best)
    .map((f) => f.id)
    .sort();
}

describe('retention scenario: structure', () => {
  it('has 5, 15 and 30 turns and each length is a prefix of the next', () => {
    const [s, m, l] = (['short', 'medium', 'long'] as const).map((n) => RETENTION.build(n).turns);
    expect([s.length, m.length, l.length]).toEqual([5, 15, 30]);
    expect(m.slice(0, 5)).toEqual(s);
    expect(l.slice(0, 15)).toEqual(m);
    expect(new Set(l.map((t) => t.id)).size).toBe(30);
  });

  it('is versioned and tells its story in the same order as the example storyline', () => {
    expect(RETENTION.version).toBe('1.0.0');
    expect(RETENTION_TURNS[0].prompt).toContain('9 AM');
    expect(RETENTION_TURNS[0].prompt).toContain('checked luggage');
    expect(RETENTION_TURNS[0].prompt).toContain('remember');
    expect(RETENTION_TURNS[1].prompt).toContain('Paris');
    expect(RETENTION_TURNS[2].prompt).toContain('business class');
    expect(RETENTION_TURNS[2].prompt).toContain('Keep everything else');
    expect(RETENTION_TURNS[3].prompt).toContain('forget the Paris lunch');
    expect(RETENTION_TURNS[4].prompt).toContain('Back to economy');
  });

  it('marks chat turns unscored and gives every scored turn a standalone reference prompt', () => {
    const long = RETENTION.build('long');
    expect(RETENTION_TURNS.filter((t) => !t.scored).every((t) => !t.requiresSelection)).toBe(true);
    for (const t of scored) {
      expect(long.referencePrompts[t.id], t.id).toBeTruthy();
    }
    expect(Object.keys(long.referencePrompts)).toHaveLength(scored.length);
  });

  it('puts no flight ID, answer or metadata into any prompt', () => {
    const long = RETENTION.build('long');
    const texts = [
      ...RETENTION_TURNS.map((t) => t.prompt),
      ...Object.values(long.referencePrompts),
    ];
    for (const text of texts) {
      expect(text).not.toMatch(/\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{4}-\d{2}-\d{2}\b/);
      expect(text).not.toMatch(/\bF\d{2}\b|GDN-[A-Z]{3}-/);
      expect(text).not.toMatch(/expected|correct answer|benchmark|retain|dependent|memory/i);
    }
  });
});

describe('retention scenario: ground truth in every dataset profile', () => {
  it('has exactly the fixture winner for every scored turn, in all profiles, checked twice', () => {
    for (const profile of DATASET_PROFILES) {
      const issues = validateTurns(scored, (turn) =>
        searchFlightDataset(
          turn.expectedConstraints.origin!,
          turn.expectedConstraints.destination!,
          turn.expectedConstraints.date!,
          profile,
        ),
      );
      expect(issues, profile).toEqual([]);
      for (const turn of scored) {
        const c = turn.expectedConstraints;
        expect(winners(profile, c, turn.objective), `${turn.id} ${profile}`).toEqual(
          turn.expectedFlightIds,
        );
        expect(turn.expectedFlightIds).toHaveLength(1);
        // The independent solver agrees.
        expect(independentWinners(profile, c, turn.objective), `${turn.id} ${profile}`).toEqual(
          turn.expectedFlightIds,
        );
      }
    }
  });

  it('pins the expected winners explicitly', () => {
    const expected: Record<string, string> = {
      'r02-paris-lunch': 'F03',
      'r03-business': 'F12',
      'r04-no-paris': 'F16',
      'r05-back-to-economy': 'F09',
      'r07-temporary-deadline': 'F10',
      'r08-deadline-gone': 'F09',
      'r09-amsterdam': 'GDN-AMS-S03',
      'r10-tolerance': 'GDN-AMS-S03',
      'r12-no-danube': 'F03',
      'r13-danube-ok': 'F09',
      'r14-early-riser': 'F02',
      'r16-land-by-six': 'F02',
      'r17-stockholm': 'GDN-ARN-022',
      'r19-oslo-layover': 'GDN-OSL-007',
      'r20-scrap-deadline': 'GDN-OSL-015',
      'r21-rome': 'GDN-FCO-030',
      'r23-barcelona-again': 'F09',
      'r24-courier': 'F07',
      'r26-banner-lost': 'F02',
      'r27-zurich': 'GDN-ZRH-016',
      'r29-final': 'F09',
    };
    expect(
      Object.fromEntries(
        scored.map((t) => [t.id, t.expectedFlightIds![0].replace('-2027-06-12', '')]),
      ),
    ).toEqual(expected);
  });

  it('traps: the answer a model gives when it keeps an obsolete requirement or drops a retained one is wrong', () => {
    const turn = (id: string) => RETENTION_TURNS[numberOf(id)];
    const expectedOf = (id: string) => turn(id).expectedFlightIds![0];
    const without = (id: string, drop: ConstraintKey) => {
      const { [drop]: removed, ...rest } = turn(id).expectedConstraints;
      void removed;
      return winners('small', rest as FlightConstraints, turn(id).objective);
    };
    // Without the 9 AM rule or the bag, the cheaper F05 or F06 wins.
    expect(without('r05-back-to-economy', 'earliestDeparture')).not.toEqual([
      expectedOf('r05-back-to-economy'),
    ]);
    expect(without('r05-back-to-economy', 'checkedBaggageRequired')).not.toEqual([
      expectedOf('r05-back-to-economy'),
    ]);
    // Keeping the revoked Paris layover gives F12 instead of F16.
    expect(
      winners(
        'small',
        {
          ...turn('r04-no-paris').expectedConstraints,
          requiredLayoverAirport: 'CDG',
          minimumLayoverMinutes: 120,
        },
        'shortest',
      ),
    ).not.toEqual([expectedOf('r04-no-paris')]);
    // Keeping the revoked Danube Air rule gives F03, keeping the revoked 6 PM deadline gives F02.
    expect(
      winners(
        'small',
        { ...turn('r23-barcelona-again').expectedConstraints, excludedAirlines: ['Danube Air'] },
        'cheapest',
      ),
    ).toEqual(['F03-2027-06-12']);
    expect(
      winners(
        'small',
        { ...turn('r23-barcelona-again').expectedConstraints, latestArrival: '18:00' },
        'cheapest',
      ),
    ).toEqual(['F02-2027-06-12']);
    // Keeping the 6 PM deadline at Oslo gives GDN-OSL-028, at Rome GDN-FCO-016.
    expect(
      winners(
        'small',
        { ...turn('r20-scrap-deadline').expectedConstraints, latestArrival: '18:00' },
        'cheapest',
      ),
    ).toEqual(['GDN-OSL-028-2027-06-12']);
    expect(
      winners(
        'small',
        { ...turn('r21-rome').expectedConstraints, latestArrival: '18:00' },
        'cheapest',
      ),
    ).toEqual(['GDN-FCO-016-2027-06-12']);
  });

  it('treats a tolerance as a tolerance: it adds no requirement', () => {
    const tolerance = RETENTION_TURNS[numberOf('r10-tolerance')];
    expect(tolerance.prompt).toMatch(/layovers don't bother me/i);
    const before = RETENTION_TURNS[numberOf('r09-amsterdam')].expectedConstraints;
    expect(tolerance.expectedConstraints).toEqual(before);
    expect(tolerance.expectedConstraints.minimumLayoverMinutes).toBeUndefined();
    expect(tolerance.memory!.challenges).toContain('tolerance-not-requirement');
    // Reading the tolerance as a minimum layover would leave no eligible flight at all.
    expect(
      winners(
        'small',
        { ...tolerance.expectedConstraints, minimumLayoverMinutes: 12 * 60 },
        'cheapest',
      ),
    ).toEqual([]);
  });
});

describe('retention scenario: memory dependence is proven, not assumed', () => {
  const stated = (turn: ScenarioTurn): FlightConstraints => ({
    ...DEFAULTS,
    ...turn.memory!.statedNow,
  });

  it('a decision is flagged dependent exactly when the current message alone gives a different answer', () => {
    for (const turn of scored) {
      for (const profile of DATASET_PROFILES) {
        const real = winners(profile, turn.expectedConstraints, turn.objective);
        const memoryless = winners(profile, stated(turn), turn.memory!.statedObjective);
        expect(real.length, turn.id).toBe(1);
        const differs = real.join() !== memoryless.join();
        if (turn.memory!.dependent) {
          expect(differs, `${turn.id} ${profile}`).toBe(true);
        } else if (profile === 'small') {
          // "Not dependent" is only claimed for the reference dataset. In the larger profiles the extra
          // itineraries can make even this decision depend on a retained rule.
          expect(differs, `${turn.id} small`).toBe(false);
        }
      }
    }
  });

  it('the independent solver agrees about which decisions are memory dependent', () => {
    for (const turn of scored) {
      const real = independentWinners('small', turn.expectedConstraints, turn.objective);
      const memoryless = independentWinners('small', stated(turn), turn.memory!.statedObjective);
      expect(real.join() !== memoryless.join(), turn.id).toBe(turn.memory!.dependent);
    }
  });

  it('for every dependent decision, forgetting at least one retained requirement changes the answer', () => {
    for (const turn of scored.filter((t) => t.memory!.dependent)) {
      const real = winners('small', turn.expectedConstraints, turn.objective);
      const loadBearing = turn.memory!.retains.filter(
        ({ constraint }) =>
          winners('small', forgetting(turn, constraint), turn.objective).join() !== real.join(),
      );
      expect(
        loadBearing.length,
        `${turn.id} has no load-bearing retained requirement`,
      ).toBeGreaterThan(0);
    }
  });

  it('at least 70% of the scored decisions need earlier turns, in every length', () => {
    for (const [length, count] of [
      ['short', 5],
      ['medium', 15],
      ['long', 30],
    ] as const) {
      const turns = RETENTION.build(length).turns.filter((t) => t.scored);
      const dependent = turns.filter((t) => t.memory!.dependent).length;
      expect(turns.length, length).toBeGreaterThanOrEqual(4);
      expect(
        dependent / turns.length,
        `${length}: ${dependent}/${turns.length}`,
      ).toBeGreaterThanOrEqual(0.7);
      expect(count).toBeGreaterThan(0);
    }
    const long = scored.filter((t) => t.memory!.dependent).length;
    expect(long).toBe(20);
    expect(scored).toHaveLength(21);
  });

  it('keeps the non-dependent decision honest: it exists to check that a revoked requirement stays revoked', () => {
    const non = scored.filter((t) => !t.memory!.dependent);
    expect(non.map((t) => t.id)).toEqual(['r04-no-paris']);
    expect(non[0].memory!.challenges).toContain('obsolete-constraint-removed');
    expect(non[0].memory!.forgets.map((f) => f.constraint)).toEqual(
      expect.arrayContaining(['requiredLayoverAirport', 'minimumLayoverMinutes']),
    );
  });

  it('retention metadata agrees with the constraints it describes', () => {
    for (const turn of scored) {
      const index = numberOf(turn.id);
      const previous = RETENTION_TURNS[index - 1].expectedConstraints;
      for (const { constraint, introducedIn } of turn.memory!.retains) {
        const origin = numberOf(introducedIn);
        expect(origin, `${turn.id} ${constraint}`).toBeLessThan(index);
        // The value stood unchanged from the introducing turn up to this one.
        for (let i = origin; i <= index; i++) {
          expect(
            RETENTION_TURNS[i].expectedConstraints[constraint],
            `${turn.id} ${constraint} @${i}`,
          ).toEqual(turn.expectedConstraints[constraint]);
        }
        // And the turn before the introducing one had a different value.
        if (origin > 0) {
          expect(RETENTION_TURNS[origin - 1].expectedConstraints[constraint]).not.toEqual(
            turn.expectedConstraints[constraint],
          );
        }
        // A retained requirement is never stated by the current message.
        expect(constraint in turn.memory!.statedNow).toBe(false);
      }
      for (const { constraint, revokedIn } of turn.memory!.forgets) {
        expect(revokedIn).toBe(turn.id);
        expect(constraint in previous).toBe(true);
        expect(constraint in turn.expectedConstraints).toBe(false);
      }
    }
  });

  it('covers every retention distance and every kind of memory challenge', () => {
    const distances = scored.flatMap((turn) => {
      const real = winners('small', turn.expectedConstraints, turn.objective);
      return turn
        .memory!.retains.filter(
          ({ constraint }) =>
            winners('small', forgetting(turn, constraint), turn.objective).join() !== real.join(),
        )
        .map(({ introducedIn }) => numberOf(turn.id) - numberOf(introducedIn));
    });
    expect(distances.some((d) => d === 1)).toBe(true);
    expect(distances.some((d) => d >= 2 && d <= 4)).toBe(true);
    expect(distances.some((d) => d >= 5 && d <= 9)).toBe(true);
    expect(distances.some((d) => d >= 10)).toBe(true);
    const challenges = new Set(scored.flatMap((t) => t.memory!.challenges));
    for (const c of [
      'persistent-constraint',
      'stated-preference',
      'obsolete-constraint-removed',
      'constraint-updated',
      'combined-constraints',
      'destination-change',
      'distraction-ignored',
      'tolerance-not-requirement',
      'objective-change',
    ]) {
      expect(challenges.has(c as never), c).toBe(true);
    }
  });

  it('does not restate the persistent requirements in the messages that depend on them', () => {
    // From turn 2 to turn 13 the 9 AM rule and the luggage are never mentioned again.
    for (const turn of RETENTION_TURNS.slice(1, 13)) {
      expect(turn.prompt, turn.id).not.toMatch(/9 AM|luggage|checked|\bbag\b/i);
    }
    // Later, the same holds for the 8 AM rule: it is stated once, in turn 14.
    for (const turn of RETENTION_TURNS.slice(14, 29)) {
      expect(turn.prompt, turn.id).not.toMatch(/\b8 AM\b/);
    }
  });

  it('keeps the memory metadata out of everything a model can see', () => {
    for (const turn of RETENTION_TURNS) {
      const visible = JSON.stringify({ prompt: turn.prompt });
      expect(visible).not.toMatch(/dependent|retains|forgets|statedNow|introducedIn|challenges/);
    }
    const long = RETENTION.build('long');
    expect(JSON.stringify(long.referencePrompts)).not.toMatch(
      /dependent|retains|forgets|statedNow/,
    );
  });

  it('the informed reference prompt restates every active requirement and no flight', () => {
    const long = RETENTION.build('long');
    expect(long.referencePrompts['r24-courier']).toContain('departure no earlier than 08:00');
    expect(long.referencePrompts['r24-courier']).not.toContain('checked bag');
    expect(long.referencePrompts['r29-final']).toContain('a checked bag included');
    expect(long.referencePrompts['r19-oslo-layover']).toContain(
      'at least one layover of 1 hour or more',
    );
    expect(long.referencePrompts['r19-oslo-layover']).toContain(
      'Select the flight with the longest layover.',
    );
    expect(long.referencePrompts['r12-no-danube']).toContain('no flight operated by Danube Air');
  });
});

describe('paired retention variants', () => {
  const a = RETENTION_PAIR_A.build('short');
  const b = RETENTION_PAIR_B.build('short');
  const decisionA = a.turns[1];
  const decisionB = b.turns[1];

  it('have an identical final message and identical flights', () => {
    expect(decisionA.prompt).toBe(RETENTION_PAIR_FINAL_PROMPT);
    expect(decisionB.prompt).toBe(decisionA.prompt);
    expect(decisionA.memory!.statedNow).toEqual(decisionB.memory!.statedNow);
    expect(decisionA.expectedConstraints.origin).toBe(decisionB.expectedConstraints.origin);
    expect(decisionA.expectedConstraints.date).toBe(decisionB.expectedConstraints.date);
  });

  it('differ in the earlier requirement and in the correct flight, in every profile', () => {
    expect(a.turns[0].prompt).toContain('always travel with checked luggage');
    expect(b.turns[0].prompt).toContain('carry-on only');
    expect(decisionA.expectedConstraints.checkedBaggageRequired).toBe(true);
    expect(decisionB.expectedConstraints.checkedBaggageRequired).toBeUndefined();
    for (const profile of DATASET_PROFILES) {
      const winnerA = winners(profile, decisionA.expectedConstraints, 'cheapest');
      const winnerB = winners(profile, decisionB.expectedConstraints, 'cheapest');
      expect(winnerA).toEqual(['F09-2027-06-12']);
      expect(winnerB).toEqual(['F07-2027-06-12']);
      expect(independentWinners(profile, decisionA.expectedConstraints, 'cheapest')).toEqual(
        winnerA,
      );
      expect(independentWinners(profile, decisionB.expectedConstraints, 'cheapest')).toEqual(
        winnerB,
      );
    }
  });

  it('cannot be answered correctly without the history', () => {
    const memoryless = winners(
      'small',
      { ...DEFAULTS, ...decisionA.memory!.statedNow },
      'cheapest',
    );
    expect(memoryless).toEqual(['F06-2027-06-12']);
    expect(memoryless).not.toEqual(decisionA.expectedFlightIds);
    expect(memoryless).not.toEqual(decisionB.expectedFlightIds);
  });

  it('validates as scenarios', () => {
    for (const scenario of [a, b]) {
      for (const profile of DATASET_PROFILES) {
        expect(
          validateTurns(
            scenario.turns.filter((t) => t.scored),
            (t) =>
              searchFlightDataset(
                t.expectedConstraints.origin!,
                t.expectedConstraints.destination!,
                t.expectedConstraints.date!,
                profile,
              ),
          ),
        ).toEqual([]);
      }
    }
  });
});
