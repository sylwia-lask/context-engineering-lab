import { BUSINESS_BAGS, CARRY_ON_ONLY, ONE_BAG, seg, type FlightTemplate } from '../template';

/**
 * The original 16 Gdańsk to Barcelona itineraries from phase 1.
 * Their IDs and properties must never change. They are the "small" dataset profile.
 */
const BALTIC_WING = 'Baltic Wing';
const SKY_NORTH = 'SkyNorth';
const EURO_HOP = 'EuroHop';
const DANUBE_AIR = 'Danube Air';
const PYRENEES_AIR = 'Pyrenees Air';

// Reused segments, so economy and business flights share the same schedule.
const SN210 = seg('SN210', SKY_NORTH, 'GDN', '09:40', 'CDG', '11:55');
const SN512 = seg('SN512', SKY_NORTH, 'CDG', '16:30', 'BCN', '18:20');
const BW104 = seg('BW104', BALTIC_WING, 'GDN', '14:20', 'BCN', '17:45');
const DA77 = seg('DA77', DANUBE_AIR, 'GDN', '08:50', 'VIE', '10:20');
const DA812 = seg('DA812', DANUBE_AIR, 'VIE', '13:30', 'BCN', '15:55');
const SN330 = seg('SN330', SKY_NORTH, 'GDN', '10:15', 'FRA', '12:00');
const SN771 = seg('SN771', SKY_NORTH, 'FRA', '14:30', 'BCN', '16:50');

export const ORIGINAL_FLIGHTS: readonly FlightTemplate[] = [
  // Economy
  {
    id: 'F01',
    cabin: 'economy',
    price: 189,
    baggage: CARRY_ON_ONLY,
    segments: [seg('BW100', BALTIC_WING, 'GDN', '06:05', 'BCN', '09:30')],
  },
  { id: 'F02', cabin: 'economy', price: 259, baggage: ONE_BAG, segments: [BW104] },
  { id: 'F03', cabin: 'economy', price: 247, baggage: ONE_BAG, segments: [SN210, SN512] },
  {
    id: 'F04',
    cabin: 'economy',
    price: 298,
    baggage: ONE_BAG,
    segments: [
      seg('SN214', SKY_NORTH, 'GDN', '13:10', 'CDG', '15:25'),
      seg('SN518', SKY_NORTH, 'CDG', '16:40', 'BCN', '18:30'),
    ],
  },
  {
    id: 'F05',
    cabin: 'economy',
    price: 221,
    baggage: ONE_BAG,
    segments: [
      seg('SN206', SKY_NORTH, 'GDN', '05:50', 'CDG', '08:05'),
      seg('SN506', SKY_NORTH, 'CDG', '10:05', 'BCN', '11:55'),
    ],
  },
  {
    id: 'F06',
    cabin: 'economy',
    price: 96,
    baggage: CARRY_ON_ONLY,
    segments: [
      seg('EH300', EURO_HOP, 'GDN', '06:30', 'CRL', '08:25'),
      seg('EH415', EURO_HOP, 'CRL', '20:30', 'BCN', '22:35'),
    ],
  },
  {
    id: 'F07',
    cabin: 'economy',
    price: 118,
    baggage: CARRY_ON_ONLY,
    segments: [
      seg('EH302', EURO_HOP, 'GDN', '10:20', 'CRL', '12:10'),
      seg('EH415', EURO_HOP, 'CRL', '20:30', 'BCN', '22:35'),
    ],
  },
  { id: 'F08', cabin: 'economy', price: 265, baggage: ONE_BAG, segments: [DA77, DA812] },
  {
    id: 'F09',
    cabin: 'economy',
    price: 240,
    baggage: ONE_BAG,
    segments: [
      seg('DA79', DANUBE_AIR, 'GDN', '11:30', 'VIE', '13:00'),
      seg('DA816', DANUBE_AIR, 'VIE', '18:00', 'BCN', '20:25'),
    ],
  },
  { id: 'F10', cabin: 'economy', price: 279, baggage: ONE_BAG, segments: [SN330, SN771] },
  {
    id: 'F11',
    cabin: 'economy',
    price: 312,
    baggage: ONE_BAG,
    segments: [
      seg('BW220', BALTIC_WING, 'GDN', '12:05', 'AMS', '13:50'),
      seg('PY45', PYRENEES_AIR, 'AMS', '17:15', 'BCN', '19:35'),
    ],
  },
  // Business
  { id: 'F12', cabin: 'business', price: 690, baggage: BUSINESS_BAGS, segments: [SN210, SN512] },
  {
    id: 'F13',
    cabin: 'business',
    price: 740,
    baggage: BUSINESS_BAGS,
    segments: [
      seg('SN212', SKY_NORTH, 'GDN', '12:30', 'CDG', '14:45'),
      seg('SN516', SKY_NORTH, 'CDG', '19:45', 'BCN', '21:35'),
    ],
  },
  { id: 'F14', cabin: 'business', price: 720, baggage: BUSINESS_BAGS, segments: [DA77, DA812] },
  { id: 'F15', cabin: 'business', price: 810, baggage: BUSINESS_BAGS, segments: [SN330, SN771] },
  { id: 'F16', cabin: 'business', price: 610, baggage: BUSINESS_BAGS, segments: [BW104] },
];
