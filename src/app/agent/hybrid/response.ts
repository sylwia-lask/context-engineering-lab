import type { Flight } from '../flights/flights';

/**
 * The user-facing answer of a hybrid turn. It is generated from the actual outcome, by code: no model
 * request writes it. It never summarises the active requirements, because a running summary in every
 * answer would be a second memory channel (the same reason the base system prompt has no
 * requirement list by default). Any flight information it shows comes from the selected flight.
 */
export const RESPONSE_FORMAT_VERSION = '1.1.0';

export type ResponseCase =
  | { readonly kind: 'selected'; readonly flight: Flight }
  | { readonly kind: 'no-eligible' }
  | { readonly kind: 'not-requested' }
  | { readonly kind: 'incomplete-route'; readonly missing: readonly string[] }
  | { readonly kind: 'unknown-airport'; readonly label: string; readonly value: string }
  | { readonly kind: 'search-error'; readonly error: string }
  | { readonly kind: 'selection-rejected'; readonly error: string };

const time = (dateTime: string) => dateTime.slice(11, 16);

export function composeResponse(response: ResponseCase): string {
  switch (response.kind) {
    case 'selected': {
      const f = response.flight;
      const route = [f.origin, ...f.layovers.map((l) => l.airport), f.destination].join(' > ');
      return `Selected flight ${f.id}: ${route}, departs ${time(f.departure)}, arrives ${time(f.arrival)}, ${f.price} EUR, ${f.cabin}.`;
    }
    case 'no-eligible':
      return 'No flight satisfies the requirements I understood, so I did not select one.';
    case 'not-requested':
      return 'Noted. I did not select a flight. Tell me when you want me to look for one.';
    case 'incomplete-route':
      return `I cannot search yet: the ${response.missing.join(', ')} ${response.missing.length === 1 ? 'is' : 'are'} missing. I did not select a flight.`;
    case 'unknown-airport':
      return `I cannot search: "${response.value}" is not an airport I know (${response.label}). I did not select a flight.`;
    case 'search-error':
      return `The flight search did not work (${response.error}). I did not select a flight.`;
    case 'selection-rejected':
      return `The flight selection was rejected (${response.error}). I did not select a flight.`;
  }
}
