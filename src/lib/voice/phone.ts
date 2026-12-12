/**
 * Turning what people write in an email signature into a number that can be
 * dialled.
 *
 * Returns null rather than guessing. A wrong digit does not fail: it rings a
 * stranger, who then gets a sales call from a robot.
 */

import { CALL_COUNTRY_BY_CODE, countryFromNumber } from "./countries.ts";

export type DialNumber = { phone: string; countryCode: string };

export function toDialNumber(raw: string, countryCode?: string): DialNumber | null {
  /* Signatures list several numbers; the first one is taken. */
  const first = raw.split(/[/;|,]|\bor\b|\s{3,}/i).find((piece) => /\d{5}/.test(piece.replace(/\D/g, "")));
  if (!first) return null;

  /* "+45 (0) 12 34" means: drop the zero when dialling from abroad. */
  const text = first
    .replace(/\(\s*0\s*\)/g, "")
    .replace(/\s*(ext|extn|extension|x)\.?\s*\d+\s*$/i, "")
    .replace(/^[^+\d(]+/, "");

  let digits = text.replace(/\D/g, "");
  let international = text.trimStart().startsWith("+");

  if (!international && digits.startsWith("00")) {
    digits = digits.slice(2);
    international = true;
  }

  if (!international) {
    const home = countryCode ? CALL_COUNTRY_BY_CODE.get(countryCode) : undefined;
    if (!home) return null;

    if (home.dial === "1") {
      if (digits.length === 10) digits = `1${digits}`;
      else if (!(digits.length === 11 && digits.startsWith("1"))) return null;
    } else if (digits.startsWith("0")) {
      digits = home.dial + (home.keepsZero ? digits : digits.slice(1));
    } else if (!(digits.startsWith(home.dial) && digits.length >= home.dial.length + 9)) {
      digits = home.dial + digits;
    }
  }

  if (digits.length < 8 || digits.length > 15) return null;

  const phone = `+${digits}`;
  const detected = countryFromNumber(phone);
  if (!detected) return null;

  /* +1 covers both the US and Canada; keep Canada if that is what we knew. */
  const code = detected.dial === "1" && countryCode === "CA" ? "CA" : detected.code;
  return { phone, countryCode: code };
}
