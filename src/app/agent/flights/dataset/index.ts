import { stableHash } from '../../snapshot-store';
import type { DatasetProfile, FlightTemplate } from '../template';
import { generateRoute, type RouteSpec } from './generator';
import { createBenchmarkGuard } from './benchmark-guard';
import { BCN_DISTRACTORS, STORY_ROUTE_FLIGHTS } from './handcrafted';
import { ORIGINAL_FLIGHTS } from './original-flights';

/** Bump this when any flight, price or schedule changes. Benchmark exports record it. */
export const DATASET_VERSION = '3.0.0';

/** The generator seed. The same version and seed always produce the same flights, IDs and prices. */
export const DATASET_SEED = 20270612;

/** Outbound destinations from Gdańsk. */
export const DESTINATIONS = [
  'BCN',
  'AMS',
  'CDG',
  'FCO',
  'BER',
  'VIE',
  'BRU',
  'PRG',
  'MXP',
  'MAD',
  'ZRH',
  'CPH',
  'ARN',
  'OSL',
  'GRZ',
] as const;

/** Itineraries added to the GDN-BCN route by each profile, on top of the original 16. */
export const BCN_MEDIUM_TARGET = 50;
export const BCN_LARGE_TARGET = 150;

const OUTBOUND_PER_ROUTE = 30;
const RETURN_PER_ROUTE = 12;

function bcnExtras(): FlightTemplate[] {
  const accept = createBenchmarkGuard(ORIGINAL_FLIGHTS);
  const mediumHandcrafted = BCN_DISTRACTORS.filter((t) => t.tier === 'medium');
  const largeHandcrafted = BCN_DISTRACTORS.filter((t) => t.tier === 'large');
  const mediumFill = BCN_MEDIUM_TARGET - ORIGINAL_FLIGHTS.length - mediumHandcrafted.length;
  const largeFill = BCN_LARGE_TARGET - BCN_MEDIUM_TARGET - largeHandcrafted.length;
  return [
    ...mediumHandcrafted,
    ...generateRoute(
      { from: 'GDN', to: 'BCN', count: mediumFill, idPrefix: 'GDN-BCN-M', tier: 'medium' },
      DATASET_SEED,
      accept,
    ),
    ...largeHandcrafted,
    ...generateRoute(
      { from: 'GDN', to: 'BCN', count: largeFill, idPrefix: 'GDN-BCN-L', tier: 'large' },
      DATASET_SEED,
      accept,
    ),
  ];
}

function otherRoutes(): FlightTemplate[] {
  const specs: RouteSpec[] = [];
  for (const code of DESTINATIONS) {
    if (code !== 'BCN') {
      specs.push({ from: 'GDN', to: code, count: OUTBOUND_PER_ROUTE, idPrefix: `GDN-${code}` });
    }
    specs.push({ from: code, to: 'GDN', count: RETURN_PER_ROUTE, idPrefix: `${code}-GDN` });
  }
  return specs.flatMap((spec) => {
    const story = STORY_ROUTE_FLIGHTS.filter((t) => t.id.startsWith(`${spec.idPrefix}-S`));
    return [...story, ...generateRoute(spec, DATASET_SEED)];
  });
}

let allTemplatesCache: readonly FlightTemplate[] | undefined;

/** Built on first use, then kept. The same version and seed always give the same list. */
export function allTemplates(): readonly FlightTemplate[] {
  allTemplatesCache ??= [...ORIGINAL_FLIGHTS, ...bcnExtras(), ...otherRoutes()];
  return allTemplatesCache;
}
const TIERS: Record<DatasetProfile, ReadonlySet<string>> = {
  small: new Set(['base']),
  medium: new Set(['base', 'medium']),
  large: new Set(['base', 'medium', 'large']),
};

const byProfile = new Map<DatasetProfile, readonly FlightTemplate[]>();
const byId = new Map<DatasetProfile, ReadonlyMap<string, FlightTemplate>>();

/** All templates visible in a profile, in a fixed order. */
export function templatesForProfile(profile: DatasetProfile): readonly FlightTemplate[] {
  let templates = byProfile.get(profile);
  if (!templates) {
    templates = allTemplates().filter((t) => TIERS[profile].has(t.tier ?? 'base'));
    byProfile.set(profile, templates);
  }
  return templates;
}

export function templateById(profile: DatasetProfile, id: string): FlightTemplate | undefined {
  let index = byId.get(profile);
  if (!index) {
    index = new Map(templatesForProfile(profile).map((t) => [t.id, t]));
    byId.set(profile, index);
  }
  return index.get(id);
}

/**
 * A fingerprint of every template of the dataset, recorded in exports. Two exports with the same
 * version string but different fingerprints did not use the same flights.
 */
export function datasetFingerprint(): string {
  return stableHash(JSON.stringify(allTemplates()));
}
