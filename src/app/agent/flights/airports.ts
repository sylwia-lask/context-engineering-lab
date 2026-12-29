export interface Airport {
  readonly code: string;
  readonly city: string;
  readonly name: string;
  readonly country: string;
  /** ISO 3166-1 alpha-2 country code. Used by country constraints. */
  readonly countryCode: string;
  /** Used only by the dataset generator to derive plausible flight times. */
  readonly lat: number;
  readonly lon: number;
  /** Extra lowercase names the model or a user might use. */
  readonly aliases: readonly string[];
}

function airport(
  code: string,
  city: string,
  name: string,
  country: string,
  countryCode: string,
  lat: number,
  lon: number,
  aliases: string[] = [],
): Airport {
  return { code, city, name, country, countryCode, lat, lon, aliases };
}

export const AIRPORTS: readonly Airport[] = [
  airport('GDN', 'Gdańsk', 'Gdańsk Lech Wałęsa Airport', 'Poland', 'PL', 54.38, 18.47, ['gdansk']),
  airport('BCN', 'Barcelona', 'Barcelona El Prat Airport', 'Spain', 'ES', 41.3, 2.08),
  airport('CDG', 'Paris', 'Paris Charles de Gaulle Airport', 'France', 'FR', 49.01, 2.55, [
    'paris cdg',
  ]),
  airport('CRL', 'Charleroi', 'Brussels South Charleroi Airport', 'Belgium', 'BE', 50.46, 4.45, [
    'brussels charleroi',
    'brussels south charleroi',
  ]),
  airport('VIE', 'Vienna', 'Vienna International Airport', 'Austria', 'AT', 48.11, 16.57, ['wien']),
  airport('FRA', 'Frankfurt', 'Frankfurt Airport', 'Germany', 'DE', 50.03, 8.57),
  airport('AMS', 'Amsterdam', 'Amsterdam Schiphol Airport', 'Netherlands', 'NL', 52.31, 4.76, [
    'schiphol',
  ]),
  airport('FCO', 'Rome', 'Rome Fiumicino Airport', 'Italy', 'IT', 41.8, 12.25, ['fiumicino']),
  airport('BER', 'Berlin', 'Berlin Brandenburg Airport', 'Germany', 'DE', 52.36, 13.5),
  airport('BRU', 'Brussels', 'Brussels Airport', 'Belgium', 'BE', 50.9, 4.48),
  airport('PRG', 'Prague', 'Prague Václav Havel Airport', 'Czechia', 'CZ', 50.1, 14.26, ['praha']),
  airport('MXP', 'Milan', 'Milan Malpensa Airport', 'Italy', 'IT', 45.63, 8.72, ['malpensa']),
  airport('MAD', 'Madrid', 'Madrid Barajas Airport', 'Spain', 'ES', 40.47, -3.56),
  airport('ZRH', 'Zurich', 'Zurich Airport', 'Switzerland', 'CH', 47.46, 8.55),
  airport('CPH', 'Copenhagen', 'Copenhagen Airport', 'Denmark', 'DK', 55.62, 12.65),
  airport('ARN', 'Stockholm', 'Stockholm Arlanda Airport', 'Sweden', 'SE', 59.65, 17.92, [
    'arlanda',
  ]),
  airport('OSL', 'Oslo', 'Oslo Gardermoen Airport', 'Norway', 'NO', 60.19, 11.1),
  airport('GRZ', 'Graz', 'Graz Airport', 'Austria', 'AT', 46.99, 15.44),
  airport('WAW', 'Warsaw', 'Warsaw Chopin Airport', 'Poland', 'PL', 52.17, 20.97),
  airport('MUC', 'Munich', 'Munich Airport', 'Germany', 'DE', 48.35, 11.79),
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

export function isKnownAirport(code: string): boolean {
  return AIRPORTS.some((a) => a.code === code);
}

/** Great-circle distance in kilometres. */
export function distanceKm(from: string, to: string): number {
  const a = airportByCode(from);
  const b = airportByCode(to);
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
