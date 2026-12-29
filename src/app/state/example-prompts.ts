import { CONFERENCE_SPEAKER_TURNS } from '../scenarios/conference-speaker';

export interface ExamplePrompt {
  readonly title: string;
  readonly text: string;
}

/**
 * "The Conference Speaker From Hell": the user's requirements change in every message.
 * These are the first five turns of the benchmark scenario, word for word, so a conversation in the
 * playground can be compared with the benchmark.
 */
const TITLES = [
  '1. Paris lunch',
  '2. Cheapest option',
  '3. Via Vienna',
  '4. No Austria',
  '5. Business class',
];

export const EXAMPLE_PROMPTS: readonly ExamplePrompt[] = CONFERENCE_SPEAKER_TURNS.slice(0, 5).map(
  (turn, i) => ({ title: TITLES[i], text: turn.prompt }),
);
