import { BUSINESS_BAGS, CARRY_ON_ONLY, ONE_BAG, seg, type FlightTemplate } from '../template';

/**
 * Hand-written itineraries. Each one exists for a reason, written next to it.
 * They never change the answer to a benchmark turn. Tests prove it for every profile.
 */

/**
 * Plausible near-misses on the main route. Each is cheaper or better than the real answer to
 * some turn but breaks one of that turn's requirements, so a careless agent gets caught.
 * IDs are GDN-BCN-X01 and up. Medium adds X01-X06, large adds X07-X08.
 */
export const BCN_DISTRACTORS: readonly FlightTemplate[] = [
  // Paris layover of 3h55, one box short of "at least four hours". Cheaper than F03, but no
  // checked bag and it lands after 9 PM.
  {
    id: 'GDN-BCN-X01',
    tier: 'medium',
    cabin: 'economy',
    price: 229,
    baggage: CARRY_ON_ONLY,
    segments: [
      seg('SN216', 'SkyNorth', 'GDN', '14:55', 'CDG', '17:10'),
      seg('SN520', 'SkyNorth', 'CDG', '21:05', 'BCN', '22:55'),
    ],
  },
  // Vienna layover of 3h55 on Baltic Wing. Cheaper than F09 but one box short of "four hours".
  // It leaves at 07:40 (dataset 3.0.0; it left at 11:10 before). That keeps every conference answer the
  // same and keeps it out of the retention scenario, whose 8 and 9 AM rules would otherwise let it
  // undercut F09.
  {
    id: 'GDN-BCN-X02',
    tier: 'medium',
    cabin: 'economy',
    price: 232,
    baggage: ONE_BAG,
    segments: [
      seg('BW90', 'Baltic Wing', 'GDN', '07:40', 'VIE', '09:10'),
      seg('DA820', 'Danube Air', 'VIE', '13:05', 'BCN', '15:30'),
    ],
  },
  // Business flight with a Paris layover of 4h55, just under "five hours". Cheaper than F13.
  {
    id: 'GDN-BCN-X03',
    tier: 'medium',
    cabin: 'business',
    price: 700,
    baggage: BUSINESS_BAGS,
    segments: [
      seg('SN218', 'SkyNorth', 'GDN', '10:10', 'CDG', '12:25'),
      seg('SN522', 'SkyNorth', 'CDG', '17:20', 'BCN', '19:10'),
    ],
  },
  // Lands at 17:30, half an hour after a 5 PM arrival deadline.
  {
    id: 'GDN-BCN-X04',
    tier: 'medium',
    cabin: 'economy',
    price: 268,
    baggage: ONE_BAG,
    segments: [
      seg('SN334', 'SkyNorth', 'GDN', '09:20', 'FRA', '11:05'),
      seg('SN775', 'SkyNorth', 'FRA', '13:20', 'BCN', '17:30'),
    ],
  },
  // A direct flight that leaves at 07:40, twenty minutes before an 8 AM limit.
  {
    id: 'GDN-BCN-X05',
    tier: 'medium',
    cabin: 'economy',
    price: 239,
    baggage: ONE_BAG,
    segments: [seg('PY12', 'Pyrenees Air', 'GDN', '07:40', 'BCN', '10:50')],
  },
  // A seven-hour layover in Brussels, with no checked bag and a 21:35 arrival.
  {
    id: 'GDN-BCN-X06',
    tier: 'medium',
    cabin: 'economy',
    price: 199,
    baggage: CARRY_ON_ONLY,
    segments: [
      seg('EH330', 'EuroHop', 'GDN', '10:00', 'BRU', '11:45'),
      seg('EH440', 'EuroHop', 'BRU', '19:30', 'BCN', '21:35'),
    ],
  },
  // A cheap direct business flight that lands at 18:15, fifteen minutes past a 6 PM deadline.
  {
    id: 'GDN-BCN-X07',
    tier: 'large',
    cabin: 'business',
    price: 595,
    baggage: BUSINESS_BAGS,
    segments: [seg('BW108', 'Baltic Wing', 'GDN', '14:35', 'BCN', '18:15')],
  },
  // Three euros over a 250 euro budget.
  {
    id: 'GDN-BCN-X08',
    tier: 'large',
    cabin: 'economy',
    price: 253,
    baggage: ONE_BAG,
    segments: [
      seg('SN336', 'SkyNorth', 'GDN', '11:40', 'FRA', '13:25'),
      seg('SN779', 'SkyNorth', 'FRA', '16:10', 'BCN', '18:30'),
    ],
  },
];

/**
 * Flights for the destination changes in the conference scenario. They are in every profile.
 * Each route has one winner for its turn and three traps that are cheaper or faster
 * but break one requirement. IDs are <route>-S01 and up.
 */
export const STORY_ROUTE_FLIGHTS: readonly FlightTemplate[] = [
  // Amsterdam: economy, checked bag, no Austria, not before 8 AM, cheapest. S01 wins.
  {
    id: 'GDN-AMS-S01',
    cabin: 'economy',
    price: 57,
    baggage: ONE_BAG,
    segments: [seg('EH210', 'EuroHop', 'GDN', '09:10', 'AMS', '10:40')],
  },
  // Cheaper, but no checked bag.
  {
    id: 'GDN-AMS-S02',
    cabin: 'economy',
    price: 49,
    baggage: CARRY_ON_ONLY,
    segments: [seg('EH212', 'EuroHop', 'GDN', '12:00', 'AMS', '13:30')],
  },
  // Cheaper, but connects in Vienna.
  {
    id: 'GDN-AMS-S03',
    cabin: 'economy',
    price: 52,
    baggage: ONE_BAG,
    segments: [
      seg('DA95', 'Danube Air', 'GDN', '10:00', 'VIE', '11:30'),
      seg('DA830', 'Danube Air', 'VIE', '14:00', 'AMS', '15:55'),
    ],
  },
  // Cheaper, but leaves at 06:10.
  {
    id: 'GDN-AMS-S04',
    cabin: 'economy',
    price: 51,
    baggage: ONE_BAG,
    segments: [seg('EH208', 'EuroHop', 'GDN', '06:10', 'AMS', '07:40')],
  },
  // Copenhagen: same rules, shortest journey. S01 wins with 55 minutes.
  {
    id: 'GDN-CPH-S01',
    cabin: 'economy',
    price: 109,
    baggage: ONE_BAG,
    segments: [seg('NA310', 'Nordic Arrow', 'GDN', '11:20', 'CPH', '12:15')],
  },
  // Faster, but no checked bag.
  {
    id: 'GDN-CPH-S02',
    cabin: 'economy',
    price: 99,
    baggage: CARRY_ON_ONLY,
    segments: [seg('NA312', 'Nordic Arrow', 'GDN', '13:00', 'CPH', '13:50')],
  },
  // Faster, but leaves at 06:30.
  {
    id: 'GDN-CPH-S03',
    cabin: 'economy',
    price: 104,
    baggage: ONE_BAG,
    segments: [seg('NA308', 'Nordic Arrow', 'GDN', '06:30', 'CPH', '07:20')],
  },
  // Faster, but business class.
  {
    id: 'GDN-CPH-S04',
    cabin: 'business',
    price: 410,
    baggage: BUSINESS_BAGS,
    segments: [seg('NA314', 'Nordic Arrow', 'GDN', '15:00', 'CPH', '15:50')],
  },
  // Stockholm: economy, checked bag, not before 8 AM, arrive by 20:00, latest departure. S01 wins.
  {
    id: 'GDN-ARN-S01',
    cabin: 'economy',
    price: 118,
    baggage: ONE_BAG,
    segments: [seg('NA420', 'Nordic Arrow', 'GDN', '18:50', 'ARN', '19:55')],
  },
  // Leaves later, but lands at 20:10.
  {
    id: 'GDN-ARN-S02',
    cabin: 'economy',
    price: 112,
    baggage: ONE_BAG,
    segments: [seg('NA422', 'Nordic Arrow', 'GDN', '19:05', 'ARN', '20:10')],
  },
  // Leaves later, but no checked bag.
  {
    id: 'GDN-ARN-S03',
    cabin: 'economy',
    price: 95,
    baggage: CARRY_ON_ONLY,
    segments: [seg('NA424', 'Nordic Arrow', 'GDN', '18:55', 'ARN', '19:55')],
  },
  // Leaves later, but business class.
  {
    id: 'GDN-ARN-S04',
    cabin: 'business',
    price: 390,
    baggage: BUSINESS_BAGS,
    segments: [seg('NA426', 'Nordic Arrow', 'GDN', '19:00', 'ARN', '19:55')],
  },
  // Oslo: economy, checked bag, not before 8 AM, arrive by 21:00, longest layover. S01 wins with 9h20.
  {
    id: 'GDN-OSL-S01',
    cabin: 'economy',
    price: 131,
    baggage: ONE_BAG,
    segments: [
      seg('NA510', 'Nordic Arrow', 'GDN', '08:30', 'CPH', '09:25'),
      seg('NA512', 'Nordic Arrow', 'CPH', '18:45', 'OSL', '20:10'),
    ],
  },
  // Longer layover, but no checked bag.
  {
    id: 'GDN-OSL-S02',
    cabin: 'economy',
    price: 119,
    baggage: CARRY_ON_ONLY,
    segments: [
      seg('NA514', 'Nordic Arrow', 'GDN', '08:30', 'CPH', '09:25'),
      seg('NA516', 'Nordic Arrow', 'CPH', '18:55', 'OSL', '20:20'),
    ],
  },
  // Longer layover, but lands at 22:00.
  {
    id: 'GDN-OSL-S03',
    cabin: 'economy',
    price: 125,
    baggage: ONE_BAG,
    segments: [
      seg('NA518', 'Nordic Arrow', 'GDN', '10:00', 'CPH', '10:55'),
      seg('NA520', 'Nordic Arrow', 'CPH', '20:35', 'OSL', '22:00'),
    ],
  },
  // Longer layover, but leaves at 06:45.
  {
    id: 'GDN-OSL-S04',
    cabin: 'economy',
    price: 122,
    baggage: ONE_BAG,
    segments: [
      seg('NA506', 'Nordic Arrow', 'GDN', '06:45', 'CPH', '07:40'),
      seg('NA522', 'Nordic Arrow', 'CPH', '17:15', 'OSL', '18:40'),
    ],
  },
];
