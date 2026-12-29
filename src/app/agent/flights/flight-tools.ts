import type { ToolDeclaration } from '../types';
import { AIRPORTS, airportByCode, findAirport } from './airports';
import { ORIGINAL_ORDER, orderResults, type ResultOrder } from './ordering';
import {
  findFlightById,
  isValidDate,
  searchFlightDataset,
  type DatasetProfile,
  type Flight,
} from './flights';

/** A compact view of a flight, used in search results and selections. */
function summarize(flight: Flight) {
  const city = (code: string) => airportByCode(code).city;
  return {
    id: flight.id,
    route: [flight.origin, ...flight.layovers.map((l) => l.airport), flight.destination].join(
      ' > ',
    ),
    originCountry: flight.originCountryCode,
    destinationCountry: flight.destinationCountryCode,
    departure: flight.departure,
    arrival: flight.arrival,
    totalDurationMinutes: flight.totalDurationMinutes,
    stops: flight.stops,
    layovers: flight.layovers.map((l) => ({
      airport: l.airport,
      city: city(l.airport),
      country: l.countryCode,
      durationMinutes: l.durationMinutes,
    })),
    airlines: flight.airlines,
    price: flight.price,
    currency: flight.currency,
    cabin: flight.cabin,
    baggage: flight.baggage,
  };
}

function details(flight: Flight) {
  const airport = (code: string) => {
    const a = airportByCode(code);
    return { code, city: a.city, name: a.name, country: a.country, countryCode: a.countryCode };
  };
  return {
    ...summarize(flight),
    segments: flight.segments.map((s) => ({
      flightNumber: s.flightNumber,
      airline: s.airline,
      from: airport(s.from),
      to: airport(s.to),
      departure: s.departure,
      arrival: s.arrival,
      durationMinutes: s.durationMinutes,
    })),
  };
}

/** Public, human-readable summary of a flight ID, for the UI. */
export function describeFlight(flightId: string, profile: DatasetProfile = 'large') {
  const flight = findFlightById(flightId, profile);
  return flight ? summarize(flight) : undefined;
}

const DECLARATIONS: ToolDeclaration[] = [
  {
    name: 'searchFlights',
    description:
      'Searches the flight database for one-way flights between two airports on a date. ' +
      'Returns every matching itinerary (direct and connecting, economy and business) with times, layovers, countries, baggage, price and cabin.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        origin: {
          type: 'string',
          description: 'Origin airport as an IATA code or city name, e.g. "GDN" or "Gdańsk".',
        },
        destination: {
          type: 'string',
          description: 'Destination airport as an IATA code or city name, e.g. "BCN".',
        },
        date: { type: 'string', description: 'Departure date in YYYY-MM-DD format.' },
      },
      required: ['origin', 'destination', 'date'],
    },
  },
  {
    name: 'getFlightDetails',
    description:
      'Returns full details of one flight: every segment with airports, flight numbers and times, plus the baggage allowance.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        flightId: {
          type: 'string',
          description: 'The flight ID, exactly as returned by searchFlights.',
        },
      },
      required: ['flightId'],
    },
  },
  {
    name: 'selectFlight',
    description:
      "Records the flight you are currently recommending as the user's selected flight. " +
      'Calling it again replaces the previous selection. Nothing is booked or paid.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        flightId: { type: 'string', description: 'The flight ID from searchFlights.' },
      },
      required: ['flightId'],
    },
  },
];

/** Bump when a tool name, description or parameter schema changes. Exports record it with a hash. */
export const TOOL_DECLARATIONS_VERSION = '2.0.0';
export const TOOL_DECLARATIONS: readonly ToolDeclaration[] = DECLARATIONS;

/**
 * The local flight tools and the one piece of state they change: the selected flight.
 * Tools never throw. Problems come back as `{ error }` so the model can read and react to them.
 * The dataset profile is fixed for the lifetime of the tools.
 */
export class FlightTools {
  readonly declarations: readonly ToolDeclaration[] = DECLARATIONS;
  private selected: string | null = null;

  constructor(
    readonly profile: DatasetProfile = 'small',
    readonly order: ResultOrder = ORIGINAL_ORDER,
  ) {}

  /** The ID of the selected flight, or null. A deterministic result that tests can check. */
  get selectedFlightId(): string | null {
    return this.selected;
  }

  /** Restores an earlier selection, used when a failed turn is rolled back. */
  restore(flightId: string | null): void {
    this.selected = flightId;
  }

  reset(): void {
    this.selected = null;
  }

  execute(name: string, args: unknown): Record<string, unknown> {
    const input =
      typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
    switch (name) {
      case 'searchFlights':
        return this.search(input);
      case 'getFlightDetails': {
        const flight = findFlightById(input['flightId'], this.profile);
        return flight ? details(flight) : unknownFlight(input['flightId']);
      }
      case 'selectFlight': {
        const flight = findFlightById(input['flightId'], this.profile);
        if (!flight) {
          return unknownFlight(input['flightId']);
        }
        this.selected = flight.id;
        return { selected: true, flight: summarize(flight) };
      }
      default:
        return { error: `Unknown tool "${name}".` };
    }
  }

  private search(input: Record<string, unknown>): Record<string, unknown> {
    const origin = findAirport(input['origin']);
    const destination = findAirport(input['destination']);
    const date = input['date'];
    if (!origin || !destination) {
      return {
        error: `Unknown airport "${String(!origin ? input['origin'] : input['destination'])}".`,
        knownAirports: AIRPORTS.map((a) => a.code),
      };
    }
    if (!isValidDate(date)) {
      return { error: 'Invalid date. Use the YYYY-MM-DD format.' };
    }
    const flights = orderResults(
      searchFlightDataset(origin.code, destination.code, date, this.profile),
      this.order,
      `${origin.code}>${destination.code}@${date}`,
    ).map(summarize);
    return {
      origin: origin.code,
      destination: destination.code,
      date,
      count: flights.length,
      flights,
      ...(flights.length === 0 && { note: 'No flights found on this route.' }),
    };
  }
}

function unknownFlight(flightId: unknown): Record<string, unknown> {
  return { error: `No flight with ID "${String(flightId)}". Use an ID returned by searchFlights.` };
}
