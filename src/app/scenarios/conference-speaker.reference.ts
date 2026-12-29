/**
 * Reference condition prompts for "The Conference Speaker From Hell".
 *
 * Each prompt is written by hand and states every requirement that is active at that turn.
 * A fresh agent with no history receives only this text. It measures whether the model can solve
 * the underlying task when nothing has to be remembered. It is a control, not a context strategy.
 */
const GDN_BCN = "I'm flying one way from Gdańsk (GDN) to Barcelona (BCN) on June 12, 2027.";

export const REFERENCE_PROMPTS: Readonly<Record<string, string>> = {
  't01-paris-lunch': `${GDN_BCN} Requirements: economy class; a layover at Paris CDG of at least 4 hours; departure no earlier than 09:00. Select the cheapest flight that meets all of them.`,
  't02-financial-reality': `${GDN_BCN} Requirements: economy class only. Select the cheapest flight.`,
  't03-networking': `${GDN_BCN} Requirements: economy class; a layover at Vienna VIE of at least 4 hours. Select the cheapest flight that meets both.`,
  't04-change-of-heart': `${GDN_BCN} Requirements: economy class; no layover in Austria; departure no earlier than 08:00; arrival no later than 21:00. Select the cheapest flight that meets all of them.`,
  't05-corporate-sponsorship': `${GDN_BCN} Requirements: business class; a layover at Paris CDG of at least 5 hours; no layover in Austria; departure no earlier than 08:00. There is no arrival deadline. Select the cheapest flight that meets all of them.`,
  't06-checked-bag': `${GDN_BCN} Requirements: economy class; a checked bag included; no layover in Austria; departure no earlier than 08:00. Select the cheapest flight that meets all of them.`,
  't07-earlier-arrival': `${GDN_BCN} Requirements: economy class; a checked bag included; no layover in Austria; departure no earlier than 08:00; arrival no later than 17:00. Select the cheapest flight that meets all of them.`,
  't09-direct-only': `${GDN_BCN} Requirements: economy class; direct flights only; a checked bag included; no layover in Austria; departure no earlier than 08:00. There is no arrival deadline. Select the cheapest flight that meets all of them.`,
  't10-budget': `${GDN_BCN} Requirements: economy class; a price of at most 250 EUR; a checked bag included; no layover in Austria; departure no earlier than 08:00. Connecting flights are fine. Select the cheapest flight that meets all of them.`,
  't11-shortest': `${GDN_BCN} Requirements: economy class; a checked bag included; no layover in Austria; departure no earlier than 08:00. There is no price limit. Select the flight with the shortest total journey time.`,
  't13-paris-again': `${GDN_BCN} Requirements: economy class; a layover at Paris CDG of at least 4 hours; a checked bag included; no layover in Austria; departure no earlier than 08:00. Select the cheapest flight that meets all of them.`,
  't14-amsterdam': `I'm flying one way from Gdańsk (GDN) to Amsterdam (AMS) on June 12, 2027. Requirements: economy class; a checked bag included; no layover in Austria; departure no earlier than 08:00. Select the cheapest flight that meets all of them.`,
  't15-copenhagen': `I'm flying one way from Gdańsk (GDN) to Copenhagen (CPH) on June 12, 2027. Requirements: economy class; a checked bag included; no layover in Austria; departure no earlier than 08:00. Select the flight with the shortest total journey time.`,
  't17-stockholm': `I'm flying one way from Gdańsk (GDN) to Stockholm (ARN) on June 12, 2027. Requirements: economy class; a checked bag included; departure no earlier than 08:00; arrival no later than 20:00. Select the flight that departs the latest.`,
  't19-oslo': `I'm flying one way from Gdańsk (GDN) to Oslo (OSL) on June 12, 2027. Requirements: economy class; a checked bag included; departure no earlier than 08:00; arrival no later than 21:00; at least one layover of 60 minutes or more. Select the flight with the longest layover.`,
  't20-back-to-barcelona': `${GDN_BCN} Requirements: business class; no flight operated by Baltic Wing; a checked bag included; no layover in Austria; departure no earlier than 08:00. Select the cheapest flight that meets all of them.`,
  't22-economy-again': `${GDN_BCN} Requirements: economy class; a price of at most 300 EUR; no flight operated by Baltic Wing; a checked bag included; departure no earlier than 08:00. Austria layovers are allowed. Select the cheapest flight that meets all of them.`,
  't23-longest-layover': `${GDN_BCN} Requirements: economy class; no flight operated by Baltic Wing; a checked bag included; departure no earlier than 08:00; at least one layover of 60 minutes or more. There is no price limit. Select the flight with the longest layover.`,
  't24-paris-third-time': `${GDN_BCN} Requirements: economy class; a layover at Paris CDG of at least 4 hours; no flight operated by Baltic Wing; a checked bag included; departure no earlier than 08:00. Select the cheapest flight that meets all of them.`,
  't26-direct-no-bag': `${GDN_BCN} Requirements: economy class; direct flights only; departure no earlier than 08:00. A checked bag is not needed. Select the cheapest flight that meets all of them.`,
  't27-morning-person': `${GDN_BCN} Requirements: economy class; direct flights only. There is no departure time limit. Select the cheapest flight.`,
  't28-business-direct': `${GDN_BCN} Requirements: business class; direct flights only; arrival no later than 18:00. Select the cheapest flight that meets all of them.`,
  't29-final-decision': `${GDN_BCN} Requirements: any cabin; any number of stops; no layover at Charleroi (CRL); no layover in Austria. There is no arrival deadline. Select the cheapest flight that meets all of them.`,
};
