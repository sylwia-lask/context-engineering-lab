export interface ExamplePrompt {
  readonly title: string;
  readonly text: string;
}

/** "The Conference Speaker From Hell": the user's requirements change in every message. */
export const EXAMPLE_PROMPTS: readonly ExamplePrompt[] = [
  {
    title: '1. Paris lunch',
    text: "I'm flying from Gdańsk to Barcelona for a tech conference. I'd love a long layover in Paris so I can enjoy an elegant lunch and a glass of French wine. Nothing too early in the morning, please.",
  },
  {
    title: '2. Cheapest option',
    text: "Actually, I've just checked my bank account. Find me the cheapest possible connection. I don't mind spending 12 hours at Charleroi Airport.",
  },
  {
    title: '3. Via Vienna',
    text: "Wait, could we fly through Vienna? There's someone I might want to see there. Purely professional reasons, obviously.",
  },
  {
    title: '4. No Austria',
    text: "Forget Vienna. Let's avoid Austria altogether.",
  },
  {
    title: '5. Business class',
    text: "Good news! My employer is covering the expenses. Business class, please. And let's bring back that elegant lunch in Paris.",
  },
];
