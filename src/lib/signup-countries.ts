/**
 * Countries where new accounts are not offered, by ISO 3166-1 alpha-2 code.
 * To leave out another one, add its code here (for example GB or CH). The
 * console reads the result from GET /v1/auth/countries.
 */
const LEFT_OUT = new Set([
  // European Union
  ..."AT BE BG HR CY CZ DK EE FI FR DE GR HU IE".split(" "),
  ..."IT LV LT LU MT NL PL PT RO SK SI ES SE".split(" "),
  // European Economic Area
  ..."IS LI NO".split(" "),
  // Parts of the EU with their own code: Åland, and French Guiana, Guadeloupe,
  // Martinique, Saint Martin, Réunion and Mayotte. Territories linked to a
  // member but outside the EU (such as Greenland or Aruba) are not left out.
  ..."AX GF GP MQ MF RE YT".split(" "),
  // Also not offered at sign-up: Cuba, Iran, North Korea and Syria
  ..."CU IR KP SY".split(" "),
]);

/** Every assigned ISO 3166-1 alpha-2 code. */
const ISO_COUNTRIES = `
  AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI
  BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN
  CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK
  FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM
  HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN
  KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK
  ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP
  NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
  SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF
  TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI
  VN VU WF WS YE YT ZA ZM ZW
`
  .trim()
  .split(/\s+/);

/** SIGNUP_COUNTRIES lists the countries a new account can be opened from. */
export const SIGNUP_COUNTRIES: readonly string[] = ISO_COUNTRIES.filter(
  (code) => !LEFT_OUT.has(code),
);
