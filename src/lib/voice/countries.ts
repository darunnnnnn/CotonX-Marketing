/**
 * Where a number is, and whether it is a decent hour to ring it.
 *
 * Dial codes and time zones for the places Cotonex's buyers are. A country not
 * listed here is not called: without a time zone there is no way to know that
 * the phone is not about to ring at three in the morning.
 */

import { COUNTRIES } from "../domain/countries.ts";

export type CallCountry = {
  code: string;
  name: string;
  dial: string;
  timeZone: string;
  /** Local hours a call may start in, end exclusive. */
  window: [number, number];
  /** 0 = Sunday. */
  workDays: number[];
  /** Italy writes its leading zero in international form; most do not. */
  keepsZero?: boolean;
};

const DIAL: Record<string, string> = {
  DE: "49", NL: "31", FR: "33", IT: "39", ES: "34", BE: "32", AT: "43", CH: "41",
  DK: "45", SE: "46", PL: "48", GB: "44", PT: "351", RU: "7", TR: "90", US: "1",
  CA: "1", MX: "52", BR: "55", AE: "971", AU: "61", JP: "81", IN: "91",
};

const EXTRA: [string, string, string, string, number[]?][] = [
  ["NO", "Norway", "47", "Europe/Oslo"],
  ["FI", "Finland", "358", "Europe/Helsinki"],
  ["IE", "Ireland", "353", "Europe/Dublin"],
  ["GR", "Greece", "30", "Europe/Athens"],
  ["CZ", "Czechia", "420", "Europe/Prague"],
  ["NZ", "New Zealand", "64", "Pacific/Auckland"],
  ["ZA", "South Africa", "27", "Africa/Johannesburg"],
  ["SA", "Saudi Arabia", "966", "Asia/Riyadh", [0, 1, 2, 3, 4]],
  ["SG", "Singapore", "65", "Asia/Singapore"],
  ["HK", "Hong Kong", "852", "Asia/Hong_Kong"],
  ["CN", "China", "86", "Asia/Shanghai"],
  ["KR", "South Korea", "82", "Asia/Seoul"],
  ["LK", "Sri Lanka", "94", "Asia/Colombo"],
  ["BD", "Bangladesh", "880", "Asia/Dhaka", [0, 1, 2, 3, 4]],
];

/* Mid-morning to late afternoon. North America is anchored to New York, so its
   window starts at noon there, which is nine in California. */
const window = (code: string): [number, number] =>
  code === "US" || code === "CA" ? [12, 17] : [10, 17];

export const CALL_COUNTRIES: CallCountry[] = [
  ...COUNTRIES.filter((country) => DIAL[country.code]).map((country) => ({
    code: country.code,
    name: country.name,
    dial: DIAL[country.code],
    timeZone: country.timeZone,
    window: window(country.code),
    workDays: country.workDays,
    keepsZero: country.code === "IT",
  })),
  ...EXTRA.map(([code, name, dial, timeZone, workDays]) => ({
    code,
    name,
    dial,
    timeZone,
    window: window(code),
    workDays: workDays ?? [1, 2, 3, 4, 5],
  })),
];

export const CALL_COUNTRY_BY_CODE = new Map(CALL_COUNTRIES.map((c) => [c.code, c]));

/* Longest dial code first, so +351 is Portugal and not something under +35.
   A shared code resolves to the first listed: +1 is read as the US. */
const BY_DIAL = [...CALL_COUNTRIES].sort((a, b) => b.dial.length - a.dial.length);

export function countryFromNumber(e164: string): CallCountry | undefined {
  const digits = e164.replace(/^\+/, "");
  if (digits.startsWith("1")) return CALL_COUNTRY_BY_CODE.get("US");
  return BY_DIAL.find((country) => digits.startsWith(country.dial));
}

const formatters = new Map<string, Intl.DateTimeFormat>();
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function localClock(timeZone: string, at: Date) {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: WEEKDAYS.indexOf(part("weekday")), hour: Number(part("hour")) };
}

export function isCallingHour(countryCode: string, at: Date): boolean {
  const country = CALL_COUNTRY_BY_CODE.get(countryCode);
  if (!country) return false;
  const { day, hour } = localClock(country.timeZone, at);
  return country.workDays.includes(day) && hour >= country.window[0] && hour < country.window[1];
}

/** The next moment, from `from` onwards, at which this country may be rung. */
export function nextCallingTime(countryCode: string, from: Date): Date | null {
  if (!CALL_COUNTRY_BY_CODE.has(countryCode)) return null;
  const STEP = 15 * 60_000;
  let at = from;
  /* Ten days covers any weekend plus the odd time zone. */
  for (let i = 0; i < 10 * 96; i += 1) {
    if (isCallingHour(countryCode, at)) return at;
    at = new Date(Math.floor(at.getTime() / STEP) * STEP + STEP);
  }
  return null;
}
