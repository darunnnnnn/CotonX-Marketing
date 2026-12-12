/**
 * Signature block extraction.
 *
 * A buyer's signature carries their job title, direct phone and company — the
 * same fields Apollo charges a credit for. Three years of mail is full of them.
 *
 * Deliberately conservative: a wrong designation is worse than none, because it
 * flows into campaign personalisation and the review queue trusts it.
 */

import { BUYING_TITLES } from "./lexicon.ts";
import type { Extracted } from "./types.ts";

/* Enough digits to be a real number, loose enough for European formats. */
const PHONE_RE = /(?:\+|00)\d[\d\s().-]{7,20}\d|\b0\d[\d\s().-]{7,18}\d\b/g;

const SIGNATURE_MARKERS = [
  /^--\s*$/,
  /^-{2,}\s*$/,
  /^_{2,}\s*$/,
  /^(?:best|kind|warm)\s+regards[,.]?\s*$/i,
  /^regards[,.]?\s*$/i,
  /^sincerely[,.]?\s*$/i,
  /^thanks(?:\s+and\s+regards)?[,.]?\s*$/i,
  /^thank you[,.]?\s*$/i,
  /^mit freundlichen gr(?:ü|ue)(?:ß|ss)en[,.]?\s*$/i,
  /^met vriendelijke groet(?:en)?[,.]?\s*$/i,
  /^cordialement[,.]?\s*$/i,
  /^bien cordialement[,.]?\s*$/i,
  /^saludos(?:\s+cordiales)?[,.]?\s*$/i,
  /^cordiali saluti[,.]?\s*$/i,
  /^distinti saluti[,.]?\s*$/i,
];

const PHONE_LABEL_RE =
  /^(?:tel|telephone|phone|mobile|mob|cell|direct|t|m|p|fon|festnetz|tél|telefono|teléfono)[.:\s]/i;

const COMPANY_SUFFIX_RE =
  /\b(?:gmbh(?:\s*&\s*co\.?\s*kg)?|ag|kg|ohg|mbh|b\.?v\.?|n\.?v\.?|s\.?a\.?r\.?l\.?|s\.?a\.?s\.?|s\.?p\.?a\.?|s\.?r\.?l\.?|s\.?l\.?|ltd|limited|llc|inc|corp|plc|oy|ab|aps|a\/s)\b\.?/i;

/* A website in a signature block.
 *
 * Anchored on the host rather than on a scheme, because most signatures write
 * "www.casabella.it" with no http:// in front of it. Social links are
 * excluded: a buyer's LinkedIn page is not their company website, and the
 * requirement asks specifically for the latter.
 */
const WEBSITE_RE =
  /\b(?:https?:\/\/)?www\.[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+(?:\/[^\s<>"')]*)?|\bhttps?:\/\/[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+(?:\/[^\s<>"')]*)?/i;

const SOCIAL_HOSTS =
  /(?:linkedin|facebook|twitter|x\.com|instagram|youtube|wa\.me|whatsapp|t\.me|xing|pinterest|tiktok)(?:[./]|$)/i;

const NOISE_RE =
  /(confidential|disclaimer|privacy|unsubscribe|sent from my|this (?:e-?mail|message)|please consider the environment|registered (?:office|in)|vat\s|ust-?id|handelsregister|kvk)/i;

/** Finds where the signature starts, or null if there is no clear marker. */
function signatureStart(lines: string[]): number | null {
  /* Search from the bottom: a quoted reply can contain earlier sign-offs. */
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (SIGNATURE_MARKERS.some((marker) => marker.test(lines[index].trim()))) {
      return index + 1;
    }
  }
  return null;
}

function cleanPhone(raw: string): string {
  const trimmed = raw.trim().replace(/[\s().-]+$/, "");
  const digits = trimmed.replace(/\D/g, "");
  /* Reject dates, order numbers and years masquerading as numbers. */
  if (digits.length < 9 || digits.length > 15) return "";
  return trimmed.replace(/\s{2,}/g, " ");
}

/* Phrases shaped exactly like a person's name that are not one. Sign-offs and
   greetings in the languages this mail actually arrives in, plus the header
   labels a forwarded or quoted message leaves behind. */
const NOT_A_NAME_RE =
  /(?:^|\b)(?:thanks?|thank you|regards?|sincerely|yours|cheers|best wishes|warm wishes|dear|hello|hi there|good morning|good afternoon|good evening|to whom|mit freundlichen|freundlichen gr|met vriendelijke|vriendelijke groet|cordialement|saludos|atentamente|cordiali saluti|distinti saluti|ystävällisin|med venlig|med vennlig|vänliga hälsningar|court notice|subject|from|sent|to|cc|bcc|date|l(?:ä|a)hett(?:ä|a)j(?:ä|a)|von|gesendet|betreff|oggetto|objet|asunto)(?:\b|$)/i;

function looksLikeName(line: string): boolean {
  /* Decoration first: people wrap sign-offs in asterisks and dashes, and the
     bare phrase underneath is what has to be judged. */
  const bare = line.replace(/^[-*_•|\s]+/, "").replace(/[-*_•|\s]+$/, "").trim();

  if (bare.length > 48 || bare.length < 4) return false;
  if (/[@|/\\]|www\.|https?:/i.test(bare)) return false;
  if (/\d/.test(bare)) return false;

  /* A colon means a label, not a person: "Subject:", "From:", or the same in
     whatever language the sender writes - a quoted header that survived the
     body being trimmed. No name contains one, so this needs no lexicon, which
     matters because the word-boundary test misses accented labels such as
     Finnish "Lähettäjä:". */
  if (bare.includes(":")) return false;

  /* A sign-off, a greeting or a forwarded header label is capitalised like a
     name and is the same length as one, so the shape test alone cannot tell
     them apart. Left in, they became buyers called "Thanks & Regards" and
     "Dear Sir" - and, because a company name falls back to the contact name,
     companies by those names too. */
  if (NOT_A_NAME_RE.test(bare)) return false;

  const words = bare.split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  /* Initial capitals on at least two words. */
  return words.filter((word) => /^[A-ZÄÖÜÁÉÍÓÚÀÈÌÒÙÇÑ]/.test(word)).length >= 2;
}

/**
 * Pulls name, designation, phone and company out of a message body.
 * Every field is optional; absence is the normal case.
 */
export function parseSignature(body: string): Extracted {
  const found: Extracted = {};
  const allLines = body.split(/\r?\n/);

  const start = signatureStart(allLines);
  /* With no marker, fall back to the last few lines — most signatures live
     there — but never scan the whole body, which produces false positives. */
  const block = (start !== null ? allLines.slice(start) : allLines.slice(-12))
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !NOISE_RE.test(line))
    .slice(0, 12);

  if (block.length === 0) return found;

  for (const line of block) {
    const lower = line.toLowerCase();

    if (!found.designation) {
      const title = BUYING_TITLES.find((candidate) => lower.includes(candidate));
      if (title) {
        /* Keep the writer's own capitalisation and wording. */
        found.designation = line.length <= 60 ? line.replace(/^[-•|\s]+/, "") : title;
      }
    }

    if (!found.phone) {
      const labelled = PHONE_LABEL_RE.test(line);
      const matches = line.match(PHONE_RE);
      if (matches) {
        for (const match of matches) {
          const phone = cleanPhone(match);
          /* An unlabelled number needs to look international to be trusted. */
          if (phone && (labelled || phone.startsWith("+") || phone.startsWith("00"))) {
            found.phone = phone;
            break;
          }
        }
      }
    }

    if (!found.company && COMPANY_SUFFIX_RE.test(line) && line.length <= 60) {
      found.company = line.replace(/^[-•|\s]+/, "").trim();
    }

    if (!found.name && looksLikeName(line)) {
      found.name = line;
    }

    if (!found.website) {
      const match = WEBSITE_RE.exec(line);
      const url = match?.[0]?.replace(/[.,;:)]+$/, "");
      /* An address is not a website, and a social profile is not the company
         site. Both turn up in the same block as one. */
      if (url && !url.includes("@") && !SOCIAL_HOSTS.test(url)) {
        found.website = url;
      }
    }
  }

  return found;
}

/** True when a title is a buying role — a strong buyer signal on its own. */
export function isBuyingTitle(title: string | undefined): boolean {
  if (!title) return false;
  const lower = title.toLowerCase();
  return BUYING_TITLES.some((candidate) => lower.includes(candidate));
}
