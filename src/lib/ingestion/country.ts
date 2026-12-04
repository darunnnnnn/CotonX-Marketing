/**
 * Where the counterparty is, read off the mail itself.
 *
 * Country decides the send window (§15), so a wrong answer is not cosmetic —
 * it lands a campaign at 3am in the buyer's time zone and costs reputation.
 * Every answer therefore carries its evidence and a confidence, and "unknown"
 * is an allowed, preferred outcome over a guess.
 *
 * Four free signals, strongest first. A model is only worth paying for once
 * all of these have come back empty.
 */

import { SLD_PREFIXES, TLD_COUNTRIES } from "../enrichment/data.ts";
import type { Confidence } from "../enrichment/types.ts";

export type CountryClue = {
  code: string;
  confidence: Confidence;
  /** Shown in the explanation, so a verdict can be argued with. */
  reason: string;
};

/**
 * Dialling code -> ISO country. Longest prefix wins, which is why these are
 * matched against a length-sorted key list: +97 is not a country but +971
 * and +972 are.
 */
export const DIALLING_CODES: Record<string, string> = {
  "20": "EG", "27": "ZA", "30": "GR", "31": "NL", "32": "BE", "33": "FR",
  "34": "ES", "36": "HU", "39": "IT", "40": "RO", "41": "CH", "43": "AT",
  "44": "GB", "45": "DK", "46": "SE", "47": "NO", "48": "PL", "49": "DE",
  "51": "PE", "52": "MX", "54": "AR", "55": "BR", "56": "CL", "57": "CO",
  "60": "MY", "61": "AU", "62": "ID", "64": "NZ", "65": "SG", "66": "TH",
  "7": "RU", "81": "JP", "82": "KR", "84": "VN", "86": "CN", "90": "TR",
  "91": "IN", "92": "PK", "94": "LK", "212": "MA", "216": "TN", "234": "NG",
  "254": "KE", "351": "PT", "352": "LU", "353": "IE", "354": "IS", "358": "FI",
  "359": "BG", "370": "LT", "371": "LV", "372": "EE", "380": "UA", "385": "HR",
  "386": "SI", "420": "CZ", "421": "SK", "852": "HK", "880": "BD", "886": "TW",
  "960": "MV", "962": "JO", "965": "KW", "966": "SA", "968": "OM", "971": "AE",
  "972": "IL", "973": "BH", "974": "QA", "977": "NP",
  /* +1 is shared by the US and Canada. Treated as US at lower confidence;
     the address block usually settles it when it matters. */
  "1": "US",
};

const DIAL_KEYS = Object.keys(DIALLING_CODES).sort((a, b) => b.length - a.length);

/**
 * Country names as buyers actually write them, including in their own
 * language. A signature saying "Italia" is as good as a .it domain.
 */
const COUNTRY_NAMES: Record<string, string[]> = {
  DE: ["germany", "deutschland", "allemagne", "germania"],
  NL: ["netherlands", "nederland", "holland", "pays-bas"],
  FR: ["france", "frankreich", "francia"],
  IT: ["italy", "italia", "italie", "italien"],
  ES: ["spain", "espana", "espagne"],
  PT: ["portugal"],
  BE: ["belgium", "belgie", "belgique"],
  AT: ["austria", "osterreich"],
  CH: ["switzerland", "schweiz", "suisse", "svizzera"],
  DK: ["denmark", "danmark"],
  SE: ["sweden", "sverige"],
  NO: ["norway", "norge"],
  FI: ["finland", "suomi"],
  PL: ["poland", "polska"],
  GB: ["united kingdom", "england", "scotland", "wales", "great britain"],
  IE: ["ireland"],
  GR: ["greece", "hellas"],
  TR: ["turkey", "turkiye"],
  RU: ["russia", "russian federation"],
  UA: ["ukraine"],
  US: ["united states", "usa"],
  CA: ["canada"],
  MX: ["mexico"],
  BR: ["brazil", "brasil"],
  AR: ["argentina"],
  CL: ["chile"],
  CO: ["colombia"],
  AE: ["united arab emirates", "dubai", "abu dhabi", "sharjah"],
  SA: ["saudi arabia", "riyadh", "jeddah"],
  QA: ["qatar", "doha"],
  KW: ["kuwait"],
  OM: ["oman", "muscat"],
  BH: ["bahrain"],
  IL: ["israel"],
  ZA: ["south africa"],
  EG: ["egypt"],
  MA: ["morocco", "maroc"],
  NG: ["nigeria"],
  KE: ["kenya"],
  IN: ["india"],
  PK: ["pakistan"],
  BD: ["bangladesh"],
  LK: ["sri lanka"],
  CN: ["china"],
  HK: ["hong kong"],
  TW: ["taiwan"],
  JP: ["japan"],
  KR: ["south korea", "korea"],
  SG: ["singapore"],
  MY: ["malaysia"],
  TH: ["thailand"],
  VN: ["vietnam", "viet nam"],
  ID: ["indonesia"],
  AU: ["australia"],
  NZ: ["new zealand"],
  CZ: ["czech", "czechia"],
  HU: ["hungary"],
  RO: ["romania"],
  BG: ["bulgaria"],
  HR: ["croatia", "hrvatska"],
};

/* Built once: "italia" -> IT. Longest first, so "south korea" beats "korea". */
const NAME_TO_CODE = new Map<string, string>();
for (const [code, names] of Object.entries(COUNTRY_NAMES)) {
  for (const name of names) NAME_TO_CODE.set(name, code);
}
const NAME_KEYS = [...NAME_TO_CODE.keys()].sort((a, b) => b.length - a.length);

/** Postcode shapes distinctive enough to stand on their own. */
const POSTCODE_PATTERNS: { code: string; pattern: RegExp; label: string }[] = [
  { code: "DE", pattern: /\bD-\d{5}\b/, label: "German postcode (D-xxxxx)" },
  { code: "AT", pattern: /\bA-\d{4}\b/, label: "Austrian postcode (A-xxxx)" },
  { code: "CH", pattern: /\bCH-\d{4}\b/, label: "Swiss postcode (CH-xxxx)" },
  { code: "NL", pattern: /\b\d{4}\s?[A-Z]{2}\b/, label: "Dutch postcode (1234 AB)" },
  { code: "GB", pattern: /\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/, label: "UK postcode" },
];

/** VAT registration prefixes are country-coded and rarely wrong. */
const VAT_PATTERN =
  /\b(AT|BE|BG|HR|CY|CZ|DK|EE|FI|FR|DE|EL|GR|HU|IE|IT|LV|LT|LU|MT|NL|PL|PT|RO|SK|SI|ES|SE|GB)\s?\d[\dA-Z]{6,12}\b/;

const domainOf = (email: string) => email.toLowerCase().split("@")[1] ?? "";

/** Country from a ccTLD, including second-level forms like co.uk, com.tr. */
export function countryFromDomain(domain: string): CountryClue | undefined {
  const parts = domain.toLowerCase().split(".").filter(Boolean);
  if (parts.length < 2) return undefined;

  const tld = parts[parts.length - 1];
  /* Guard against reading the "com" of a bare .com as a country. */
  if (SLD_PREFIXES.has(tld)) return undefined;

  const hit = TLD_COUNTRIES[tld];
  if (!hit) return undefined;

  return { code: hit.code, confidence: "high", reason: `Country-code domain .${tld}` };
}

/** Country from an international dialling prefix. */
export function countryFromPhone(phone: string | undefined): CountryClue | undefined {
  if (!phone) return undefined;

  /* Only a +NN number proves anything. A local-format number could be
     anywhere, so it is ignored rather than guessed at. */
  const match = phone.replace(/[^\d+]/g, "").match(/^\+(\d{1,4})/);
  if (!match) return undefined;

  const digits = match[1];
  const key = DIAL_KEYS.find((candidate) => digits.startsWith(candidate));
  if (!key) return undefined;

  return {
    code: DIALLING_CODES[key],
    /* +1 cannot separate the US from Canada on its own. */
    confidence: key === "1" ? "medium" : "high",
    reason: `Dialling code +${key}`,
  };
}

/**
 * Country from the address block: an explicit country name, a distinctive
 * postcode, or a VAT number. Reads the tail of the text, where signatures
 * live, so a country mentioned in passing mid-thread does not win.
 */
export function countryFromAddress(text: string): CountryClue | undefined {
  if (!text) return undefined;
  const tail = text.slice(-1200);
  const haystack = tail.toLowerCase();

  for (const name of NAME_KEYS) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(?:^|[^\\p{L}])${escaped}(?:[^\\p{L}]|$)`, "iu").test(haystack)) {
      return {
        code: NAME_TO_CODE.get(name)!,
        confidence: "medium",
        reason: `Address mentions "${name}"`,
      };
    }
  }

  for (const entry of POSTCODE_PATTERNS) {
    if (entry.pattern.test(tail)) {
      return { code: entry.code, confidence: "medium", reason: entry.label };
    }
  }

  const vat = tail.match(VAT_PATTERN);
  if (vat) {
    /* EL is the VAT prefix Greece uses; the ISO code is GR. */
    const code = vat[1].toUpperCase() === "EL" ? "GR" : vat[1].toUpperCase();
    return { code, confidence: "high", reason: `VAT number begins ${vat[1]}` };
  }

  return undefined;
}

const RANK: Record<Confidence, number> = { verified: 3, high: 2, medium: 1, low: 0 };

export type CountryVerdict = {
  code?: string;
  confidence?: Confidence;
  clues: CountryClue[];
  /** Set when the clues disagree, so the row can be routed to review. */
  conflict?: string;
};

/**
 * Combines the free signals. Agreement raises confidence; disagreement is
 * reported rather than resolved, because a silent pick here is how a campaign
 * ends up in the wrong time zone.
 */
export function detectCountry(input: {
  email?: string;
  phone?: string;
  body?: string;
}): CountryVerdict {
  const clues: CountryClue[] = [];

  const domain = input.email ? domainOf(input.email) : "";
  const fromDomain = domain ? countryFromDomain(domain) : undefined;
  if (fromDomain) clues.push(fromDomain);

  const fromPhone = countryFromPhone(input.phone);
  if (fromPhone) clues.push(fromPhone);

  const fromAddress = input.body ? countryFromAddress(input.body) : undefined;
  if (fromAddress) clues.push(fromAddress);

  if (clues.length === 0) return { clues };

  const codes = new Set(clues.map((clue) => clue.code));
  const best = [...clues].sort((a, b) => RANK[b.confidence] - RANK[a.confidence])[0];

  if (codes.size > 1) {
    return {
      code: best.code,
      /* Never auto-accept a country the evidence argues about. */
      confidence: "low",
      clues,
      conflict: [...codes].join(" vs "),
    };
  }

  /* Two independent signals agreeing is as good as it gets without a human. */
  const confidence: Confidence = clues.length >= 2 ? "verified" : best.confidence;
  return { code: best.code, confidence, clues };
}
