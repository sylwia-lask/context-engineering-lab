/**
 * Building blocks for the fictional flight dataset: types and tiny helpers.
 * Everything here is shared by the handcrafted flights, the seeded generator and the validator.
 */
export type Cabin = 'economy' | 'business';

/** Search result dataset profiles. They only change the GDN-BCN route, and they are nested. */
export type DatasetProfile = 'small' | 'medium' | 'large';

export const DATASET_PROFILES: readonly DatasetProfile[] = ['small', 'medium', 'large'];

/**
 * Which profiles contain a template.
 * "base" is in every profile. "medium" is in medium and large. "large" is only in large.
 */
export type ProfileTier = 'base' | 'medium' | 'large';

export interface Baggage {
  readonly carryOn: string;
  readonly checked: string;
}

export interface SegmentTemplate {
  readonly flightNumber: string;
  readonly airline: string;
  readonly from: string;
  readonly to: string;
  /** Local time, "HH:mm". */
  readonly departs: string;
  readonly arrives: string;
}

export interface FlightTemplate {
  /** Stable template ID such as "F03". The concrete flight ID is the template ID plus the date. */
  readonly id: string;
  readonly cabin: Cabin;
  /** Price in EUR. */
  readonly price: number;
  readonly baggage: Baggage;
  readonly segments: readonly SegmentTemplate[];
  /** Defaults to "base". */
  readonly tier?: ProfileTier;
}

export const CARRY_ON_ONLY: Baggage = { carryOn: '1 x 8 kg', checked: 'not included' };
export const ONE_BAG: Baggage = { carryOn: '1 x 8 kg', checked: '1 x 23 kg' };
export const TWO_BAGS: Baggage = { carryOn: '1 x 10 kg', checked: '2 x 23 kg' };
export const BUSINESS_BAGS: Baggage = { carryOn: '2 x 8 kg', checked: '2 x 32 kg' };

export function seg(
  flightNumber: string,
  airline: string,
  from: string,
  departs: string,
  to: string,
  arrives: string,
): SegmentTemplate {
  return { flightNumber, airline, from, to, departs, arrives };
}

export function minutesOf(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

export function timeOf(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Number of checked bags in a baggage string such as "2 x 32 kg". "not included" is 0. */
export function checkedBagCount(baggage: Baggage): number {
  const match = /^(\d+)\s*x/.exec(baggage.checked);
  return match ? Number(match[1]) : 0;
}
