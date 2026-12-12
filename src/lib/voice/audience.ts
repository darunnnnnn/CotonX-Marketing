/**
 * Who gets rung.
 *
 * Two sources: buyers from the database, and numbers typed in by hand. Both go
 * through the same rules, and everyone left out is left out for a reason the
 * screen can show.
 */

import { toDialNumber } from "./phone.ts";

export type CallCandidate = {
  buyerId: string | null;
  name: string | null;
  company: string | null;
  rawPhone: string | null;
  countryCode: string | null;
  /** They have written to us. Cold numbers are not called by a machine. */
  warm: boolean;
  optedOut: boolean;
};

export type CallTarget = {
  buyer_id: string | null;
  name: string | null;
  company: string | null;
  phone: string;
  country_code: string;
};

export type ExclusionReason = "no_number" | "unreadable_number" | "opted_out" | "not_warm" | "duplicate";

export const EXCLUSION_LABELS: Record<ExclusionReason, string> = {
  no_number: "No phone number",
  unreadable_number: "Number could not be read or country unknown",
  opted_out: "Asked not to be contacted",
  not_warm: "Never wrote to us",
  duplicate: "Same number twice",
};

export function buildCallAudience(
  candidates: CallCandidate[],
  doNotCall: Set<string>,
): { targets: CallTarget[]; excluded: Record<ExclusionReason, number> } {
  const targets: CallTarget[] = [];
  const excluded: Record<ExclusionReason, number> = {
    no_number: 0,
    unreadable_number: 0,
    opted_out: 0,
    not_warm: 0,
    duplicate: 0,
  };
  const seen = new Set<string>();

  for (const person of candidates) {
    if (person.optedOut) {
      excluded.opted_out += 1;
      continue;
    }
    if (!person.warm) {
      excluded.not_warm += 1;
      continue;
    }
    if (!person.rawPhone?.trim()) {
      excluded.no_number += 1;
      continue;
    }

    const number = toDialNumber(person.rawPhone, person.countryCode ?? undefined);
    if (!number) {
      excluded.unreadable_number += 1;
      continue;
    }
    if (doNotCall.has(number.phone)) {
      excluded.opted_out += 1;
      continue;
    }
    if (seen.has(number.phone)) {
      excluded.duplicate += 1;
      continue;
    }

    seen.add(number.phone);
    targets.push({
      buyer_id: person.buyerId,
      name: person.name,
      company: person.company,
      phone: number.phone,
      country_code: number.countryCode,
    });
  }

  return { targets, excluded };
}

/** "Name, +45 12 34 56 78" or just a number, one per line. */
export function parseManualNumbers(text: string): CallCandidate[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = line.search(/(\+|00)?\(?\d[\d\s().-]{6,}$/);
      const name = at > 0 ? line.slice(0, at).replace(/[\s,;:\t-]+$/, "") : "";
      return {
        buyerId: null,
        name: name || null,
        company: null,
        rawPhone: at >= 0 ? line.slice(at) : line,
        countryCode: null,
        /* The person typing the list is vouching for it; the screen says so. */
        warm: true,
        optedOut: false,
      };
    });
}
