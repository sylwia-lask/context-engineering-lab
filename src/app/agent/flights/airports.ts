export interface Airport {
  readonly code: string;
  readonly city: string;
  readonly name: string;
  readonly country: string;
  /** Extra lowercase names the model or a user might use. */
  readonly aliases: readonly string[];
}

export const AIRPORTS: readonly Airport[] = [
  {
    code: 'GDN',
    city: 'Gdańsk',
    name: 'Gdańsk Lech Wałęsa Airport',
    country: 'Poland',
    aliases: ['gdansk'],
  },
  {
    code: 'BCN',
    city: 'Barcelona',
    name: 'Barcelona El Prat Airport',
    country: 'Spain',
    aliases: [],
  },
  {
    code: 'CDG',
    city: 'Paris',
    name: 'Paris Charles de Gaulle Airport',
    country: 'France',
    aliases: ['paris cdg'],
  },
  {
    code: 'CRL',
    city: 'Charleroi',
    name: 'Brussels South Charleroi Airport',
    country: 'Belgium',
    aliases: ['brussels charleroi', 'brussels south charleroi'],
  },
  {
    code: 'VIE',
    city: 'Vienna',
    name: 'Vienna International Airport',
    country: 'Austria',
    aliases: ['wien'],
  },
  { code: 'FRA', city: 'Frankfurt', name: 'Frankfurt Airport', country: 'Germany', aliases: [] },
  {
    code: 'AMS',
    city: 'Amsterdam',
    name: 'Amsterdam Schiphol Airport',
    country: 'Netherlands',
    aliases: ['schiphol'],
  },
];

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/ł/gi, 'l')
    .trim()
    .toLowerCase();
}

/** Finds an airport by IATA code or city name, ignoring case and diacritics. */
export function findAirport(query: unknown): Airport | undefined {
  if (typeof query !== 'string') {
    return undefined;
  }
  const wanted = normalize(query);
  return AIRPORTS.find(
    (airport) =>
      airport.code.toLowerCase() === wanted ||
      normalize(airport.city) === wanted ||
      airport.aliases.includes(wanted),
  );
}

export function airportByCode(code: string): Airport {
  const airport = AIRPORTS.find((a) => a.code === code);
  if (!airport) {
    throw new Error(`Unknown airport code ${code}`);
  }
  return airport;
}
