import { checkedBagCount } from '../agent/flights/template';
import type { Flight } from '../agent/flights/flights';
import type { ConstraintKey, FlightConstraints, OptimizationObjective } from './types';

const timeOfDay = (dateTime: string) => dateTime.slice(11, 16);

/** The layovers a layover limit applies to. */
function relevantLayovers(flight: Flight, constraints: FlightConstraints) {
  return constraints.requiredLayoverAirport
    ? flight.layovers.filter((l) => l.airport === constraints.requiredLayoverAirport)
    : flight.layovers;
}

/** Returns the constraints this flight violates. An empty list means the flight is eligible. */
export function violatedConstraints(
  flight: Flight,
  constraints: FlightConstraints,
): ConstraintKey[] {
  const c = constraints;
  const violated: ConstraintKey[] = [];
  const check = (key: ConstraintKey, ok: boolean) => {
    if (!ok) {
      violated.push(key);
    }
  };
  const relevant = relevantLayovers(flight, c);

  check('origin', c.origin === undefined || flight.origin === c.origin);
  check('destination', c.destination === undefined || flight.destination === c.destination);
  check('date', c.date === undefined || flight.departure.startsWith(c.date));
  check(
    'earliestDeparture',
    c.earliestDeparture === undefined || timeOfDay(flight.departure) >= c.earliestDeparture,
  );
  check(
    'latestDeparture',
    c.latestDeparture === undefined || timeOfDay(flight.departure) <= c.latestDeparture,
  );
  check(
    'latestArrival',
    c.latestArrival === undefined || timeOfDay(flight.arrival) <= c.latestArrival,
  );
  check('maximumPrice', c.maximumPrice === undefined || flight.price <= c.maximumPrice);
  check('cabinClass', c.cabinClass === undefined || flight.cabin === c.cabinClass);
  check('requiredLayoverAirport', c.requiredLayoverAirport === undefined || relevant.length > 0);
  check(
    'excludedAirports',
    !c.excludedAirports?.length ||
      !flight.layovers.some((l) => c.excludedAirports!.includes(l.airport)),
  );
  check(
    'excludedCountries',
    !c.excludedCountries?.length ||
      !flight.layovers.some((l) => c.excludedCountries!.includes(l.countryCode)),
  );
  check(
    'excludedAirlines',
    !c.excludedAirlines?.length || !flight.airlines.some((a) => c.excludedAirlines!.includes(a)),
  );
  check(
    'minimumLayoverMinutes',
    c.minimumLayoverMinutes === undefined ||
      (relevant.length > 0 && relevant.every((l) => l.durationMinutes >= c.minimumLayoverMinutes!)),
  );
  check(
    'maximumLayoverMinutes',
    c.maximumLayoverMinutes === undefined ||
      relevant.every((l) => l.durationMinutes <= c.maximumLayoverMinutes!),
  );
  check('maximumStops', c.maximumStops === undefined || flight.stops <= c.maximumStops);
  check('directOnly', !c.directOnly || flight.stops === 0);
  check('checkedBaggageRequired', !c.checkedBaggageRequired || checkedBagCount(flight.baggage) > 0);
  return violated;
}

export function eligibleFlights(
  flights: readonly Flight[],
  constraints: FlightConstraints,
): Flight[] {
  return flights.filter((flight) => violatedConstraints(flight, constraints).length === 0);
}

/** A number to minimize. Lower is better. */
function cost(flight: Flight, objective: OptimizationObjective, c: FlightConstraints): number {
  switch (objective) {
    case 'cheapest':
      return flight.price;
    case 'shortest':
      return flight.totalDurationMinutes;
    case 'latest-departure': {
      const [h, m] = timeOfDay(flight.departure).split(':').map(Number);
      return -(h * 60 + m);
    }
    case 'longest-layover': {
      const layovers = relevantLayovers(flight, c).map((l) => l.durationMinutes);
      return -(layovers.length ? Math.max(...layovers) : 0);
    }
  }
}

/** The eligible flights that are best for the objective. Several flights can tie. */
export function optimalFlights(
  flights: readonly Flight[],
  constraints: FlightConstraints,
  objective: OptimizationObjective,
): Flight[] {
  const eligible = eligibleFlights(flights, constraints);
  if (eligible.length === 0) {
    return [];
  }
  const best = Math.min(...eligible.map((f) => cost(f, objective, constraints)));
  return eligible.filter((f) => cost(f, objective, constraints) === best);
}
