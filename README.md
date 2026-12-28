# Context Engineering Lab

_Explore the hidden cost of AI agent memory._

An interactive lab for watching what happens to an AI agent's context, token usage and latency as a conversation grows. It accompanies the article "Why Your AI Agent Gets Dumber (and More Expensive) Over Time".

You chat with **Steve**, a deliberately simple travel agent working for an indecisive conference speaker. A **Context Inspector** shows every request sent to Gemini: the exact context, the raw response and the usage metadata the API returned.

> **Status:** Steve is a tool-using agent with full conversation history. He searches a built-in, **fictional** flight database through Gemini function calling. Nothing is real and nothing is booked. Context strategies, cost estimates and accuracy checks come in later phases.

## Run locally

Requirements: Node.js 20.19+, 22.12+ or 24+ and npm.

```bash
npm install
npm start          # http://localhost:4200
```

Other commands:

```bash
npm run build      # production build in dist/context-engineering-lab/browser
npm test           # unit tests (Vitest)
```

The build output is a static site. Host `dist/context-engineering-lab/browser` on any static host.

## Bring your own key

1. Create a Gemini API key in [Google AI Studio](https://aistudio.google.com/apikey). Use a **restricted, disposable key** and delete it after your experiments.
2. Click **Add API key** in the header and paste it.

How the key is handled:

- It stays in memory only. It is never written to localStorage, sessionStorage or IndexedDB, and reloading the page forgets it.
- Requests go straight from your browser to Google. There is no backend, and using the app can incur API costs.
- Keys in a browser can be read by anyone with access to the session, by malicious extensions or through XSS. Don't use a valuable key, and don't use it on a shared machine.
- Inspector snapshots and error messages are sanitized. Anything shaped like a Google API key, and the loaded key itself, is replaced with `[REDACTED_API_KEY]`.
- The app loads no third-party scripts, fonts or analytics.

## The model

The default is `gemini-3.5-flash-lite`, the inexpensive stable Flash-Lite model in the [official model list](https://ai.google.dev/gemini-api/docs/models) at the time of writing. Pick another from the header list or type any model ID. Each request records the model it used.

## How it works

```
src/app/
  agent/    Plain TypeScript, no Angular. Reusable in CLI scripts and tests.
  state/    SessionStore: mirrors the agent into Angular signals. Models and example prompts.
  header/ chat/ inspector/ api-key-dialog/ shared/    UI components
```

The agent (`agent/agent.ts`) does the following on every user message:

1. Appends the message to `ConversationHistory`, the original conversation, which is never modified by context logic.
2. Builds the effective context with `buildContext()`. For now it sends the full history. A future strategy only changes this function.
3. Calls `generateContent` through `GeminiClient`, a thin wrapper around `@google/genai`, and times it. If the model asks for tools, the agent runs them, appends the results and repeats from step 2 until the model answers in text.
4. Records a `RequestRecord`: session, turn and request IDs, timestamp, model, latency, usage, the raw `usageMetadata`, and frozen, sanitized request and response snapshots.
5. Appends the model's content to the history exactly as returned, so provider-required parts such as thought signatures are preserved.

Metrics use only the `usageMetadata` Gemini returns. Nothing is estimated from text length. A field the API did not report is shown as `â€”`, which is different from a reported `0`. Cached tokens are a subset of input tokens and are never added again. Failed requests are recorded in the Requests tab and excluded from totals.

Private model reasoning is not requested or displayed. Only token counts for thinking are shown.

## Tools and the flight database

Steve has three local tools, declared to Gemini as standard function declarations (`agent/flights/flight-tools.ts`):

| Tool                                       | What it does                                                                     |
| ------------------------------------------ | -------------------------------------------------------------------------------- |
| `searchFlights(origin, destination, date)` | Lists every itinerary for a route. Airports can be IATA codes or city names.     |
| `getFlightDetails(flightId)`               | Segments, airports, flight numbers and baggage for one flight.                   |
| `selectFlight(flightId)`                   | Records Steve's current recommendation. Calling it again replaces the selection. |

A user message can trigger several model requests: the model asks for tools, the app runs them and returns the results as `functionResponse` parts, and this repeats until the model answers in text. `maxRequestsPerTurn` (default 8) stops runaway loops. If a request fails or the limit is reached, the whole turn is undone, including any flight selected during it.

Tools never throw. Bad input comes back as `{ "error": ... }` so the model can read it and recover.

The selected flight has a unique ID such as `F13-2026-06-12`, shown above the chat. It is plain state, so an experiment can later check it without asking another LLM.

### Flight database (fictional)

All airlines, flight numbers, times and prices are made up. The schedule is identical for every date, so results never depend on the clock. A flight ID is the row ID plus the date, for example `F03-2026-06-12`. Steve assumes the date 2026-06-12 unless told otherwise. Only Gdańsk (GDN) to Barcelona (BCN) is covered, one-way. All times are local, and all airports share one time zone.

| ID  | Route           | Airlines                   | Departs → arrives | Total   | Layover     | Cabin    | Price   | Checked bag  |
| --- | --------------- | -------------------------- | ----------------- | ------- | ----------- | -------- | ------- | ------------ |
| F01 | GDN → BCN       | Baltic Wing                | 06:05 → 09:30     | 3h 25m  | none        | economy  | 189 EUR | not included |
| F02 | GDN → BCN       | Baltic Wing                | 14:20 → 17:45     | 3h 25m  | none        | economy  | 259 EUR | 1 x 23 kg    |
| F03 | GDN → CDG → BCN | SkyNorth                   | 09:40 → 18:20     | 8h 40m  | CDG 4h 35m  | economy  | 247 EUR | 1 x 23 kg    |
| F04 | GDN → CDG → BCN | SkyNorth                   | 13:10 → 18:30     | 5h 20m  | CDG 1h 15m  | economy  | 298 EUR | 1 x 23 kg    |
| F05 | GDN → CDG → BCN | SkyNorth                   | 05:50 → 11:55     | 6h 05m  | CDG 2h 00m  | economy  | 221 EUR | 1 x 23 kg    |
| F06 | GDN → CRL → BCN | EuroHop                    | 06:30 → 22:35     | 16h 05m | CRL 12h 05m | economy  | 96 EUR  | not included |
| F07 | GDN → CRL → BCN | EuroHop                    | 10:20 → 22:35     | 12h 15m | CRL 8h 20m  | economy  | 118 EUR | not included |
| F08 | GDN → VIE → BCN | Danube Air                 | 08:50 → 15:55     | 7h 05m  | VIE 3h 10m  | economy  | 265 EUR | 1 x 23 kg    |
| F09 | GDN → VIE → BCN | Danube Air                 | 11:30 → 20:25     | 8h 55m  | VIE 5h 00m  | economy  | 240 EUR | 1 x 23 kg    |
| F10 | GDN → FRA → BCN | SkyNorth                   | 10:15 → 16:50     | 6h 35m  | FRA 2h 30m  | economy  | 279 EUR | 1 x 23 kg    |
| F11 | GDN → AMS → BCN | Baltic Wing + Pyrenees Air | 12:05 → 19:35     | 7h 30m  | AMS 3h 25m  | economy  | 312 EUR | 1 x 23 kg    |
| F12 | GDN → CDG → BCN | SkyNorth                   | 09:40 → 18:20     | 8h 40m  | CDG 4h 35m  | business | 690 EUR | 2 x 32 kg    |
| F13 | GDN → CDG → BCN | SkyNorth                   | 12:30 → 21:35     | 9h 05m  | CDG 5h 00m  | business | 740 EUR | 2 x 32 kg    |
| F14 | GDN → VIE → BCN | Danube Air                 | 08:50 → 15:55     | 7h 05m  | VIE 3h 10m  | business | 720 EUR | 2 x 32 kg    |
| F15 | GDN → FRA → BCN | SkyNorth                   | 10:15 → 16:50     | 6h 35m  | FRA 2h 30m  | business | 810 EUR | 2 x 32 kg    |
| F16 | GDN → BCN       | Baltic Wing                | 14:20 → 17:45     | 3h 25m  | none        | business | 610 EUR | 2 x 32 kg    |

Economy carry-on is 1 x 8 kg, business is 2 x 8 kg. Airports: GDN Gdańsk, BCN Barcelona, CDG Paris, CRL Charleroi, VIE Vienna, FRA Frankfurt, AMS Amsterdam.

The data is designed to create tension with the five example prompts. For instance, F06 is the cheapest option but leaves at 06:30 with a 12-hour wait, F03 and F13 have a long Paris layover, and F08, F09 and F14 go through Austria.

## Not built yet

Context strategies, pricing, accuracy evaluation, charts, export and MCP.
