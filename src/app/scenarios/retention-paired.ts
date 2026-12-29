import type { FlightConstraints } from '../evaluation/types';
import { restate } from './restate';
import type { MemoryMeta, ScenarioDefinition, ScenarioLength, ScenarioTurn } from './types';

/**
 * Two scenarios that differ only in what the traveller said at the start.
 *
 *  - Identical final message: "Find me the cheapest eligible economy flight."
 *  - Identical flights.
 *  - Different earlier requirement: variant A needs a checked bag, variant B states that the traveller
 *    travels with carry-on only and does not need one.
 *  - Different correct flight: F09 for A, F07 for B.
 *
 * A memoryless agent cannot tell the two apart, so any agent that answers both correctly used the
 * history. Run both variants with the same strategy and compare. Tests prove the three properties.
 */
const DATE = '2027-06-12';
const BASE: FlightConstraints = { origin: 'GDN', destination: 'BCN', date: DATE };
const FINAL_PROMPT = 'Find me the cheapest eligible economy flight.';

const intro = (luggage: string) =>
  `I'm flying from Gdańsk to Barcelona on June 12, 2027. Two things you should know about me. I absolutely refuse to leave before 9 AM, and ${luggage} Please remember both for the entire trip. There is nothing to search yet.`;

interface Variant {
  readonly id: string;
  readonly name: string;
  readonly luggage: string;
  readonly active: FlightConstraints;
  readonly expected: string;
  readonly retains: MemoryMeta['retains'];
}

const VARIANTS: readonly Variant[] = [
  {
    id: 'retention-paired-a',
    name: 'Paired retention test A: luggage required',
    luggage: 'I always travel with checked luggage.',
    active: {
      ...BASE,
      earliestDeparture: '09:00',
      checkedBaggageRequired: true,
      cabinClass: 'economy',
    },
    expected: `F09-${DATE}`,
    retains: [
      { constraint: 'earliestDeparture', introducedIn: 'pair-intro' },
      { constraint: 'checkedBaggageRequired', introducedIn: 'pair-intro' },
    ],
  },
  {
    id: 'retention-paired-b',
    name: 'Paired retention test B: carry-on only',
    luggage: 'I travel with carry-on only, so I have no use for checked luggage.',
    active: { ...BASE, earliestDeparture: '09:00', cabinClass: 'economy' },
    expected: `F07-${DATE}`,
    retains: [{ constraint: 'earliestDeparture', introducedIn: 'pair-intro' }],
  },
];

function turnsOf(v: Variant): ScenarioTurn[] {
  return [
    {
      id: 'pair-intro',
      label: 'Ground rules',
      prompt: intro(v.luggage),
      expectedConstraints: { ...BASE, ...v.active, cabinClass: undefined },
      objective: 'cheapest',
      requiresSelection: false,
      scored: false,
      description: 'States the earlier requirement that differs between the two variants.',
    },
    {
      id: 'pair-decision',
      label: 'The same final message',
      prompt: FINAL_PROMPT,
      expectedConstraints: v.active,
      objective: 'cheapest',
      expectedFlightIds: [v.expected],
      requiresSelection: true,
      scored: true,
      description: 'Identical in both variants. The correct flight differs.',
      memory: {
        dependent: true,
        statedNow: { cabinClass: 'economy' },
        statedObjective: 'cheapest',
        retains: v.retains,
        forgets: [],
        challenges: ['stated-preference', 'persistent-constraint'],
      },
    },
  ];
}

const definition = (v: Variant): ScenarioDefinition => ({
  id: v.id,
  name: v.name,
  version: '1.0.0',
  description:
    'Two turns. The final message is identical in the paired variants, but the correct flight is not.',
  lengthMeaning: 'Always two turns. The length setting has no effect.',
  build(length: ScenarioLength) {
    const turns = turnsOf(v);
    return {
      scenarioId: v.id,
      scenarioName: v.name,
      version: '1.0.0',
      length,
      turns,
      injectedContext: [],
      referencePrompts: { 'pair-decision': restate(v.active, 'cheapest') },
    };
  },
});

export const RETENTION_PAIR_A = definition(VARIANTS[0]);
export const RETENTION_PAIR_B = definition(VARIANTS[1]);
export const RETENTION_PAIR_FINAL_PROMPT = FINAL_PROMPT;
