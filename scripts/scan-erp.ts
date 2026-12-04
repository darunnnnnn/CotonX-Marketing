/**
 * Finds buyers in the mail the ERP has already ingested.
 *
 * The ERP classifies each message as "is this an enquiry". That is a different
 * question from "is this sender worth a campaign", which is why 2,351 senders
 * have been classified but only 160 became buyer records. This script asks the
 * second question against data that is already there, and reads a country off
 * every sender it keeps.
 *
 * Strictly read-only against the ERP: the only statement issued is SELECT.
 *
 *   node --experimental-strip-types scripts/scan-erp.ts [limit]
 */

import { readFileSync, writeFileSync } from "node:fs";

import { classifyThread, makeContext } from "../src/lib/ingestion/classify.ts";
import { detectCountry } from "../src/lib/ingestion/country.ts";
import { classifyMany } from "../src/lib/ingestion/gemini.ts";
import { parseSignature } from "../src/lib/ingestion/signature.ts";
import type { ParsedMessage, ParsedThread } from "../src/lib/ingestion/types.ts";

const ERP_REF = "nsdycdozdnjdtvlgwrei";
const MARKETING_REF = "qrxslrfkafrurfnfbkzf";

const TOKEN = readFileSync("secrets/supabase-erp-token", "utf8").trim();
const MARKETING_TOKEN = readFileSync("secrets/supabase-access-token", "utf8").trim();

const args = process.argv.slice(2);
const flag = (name: string) => {
  const hit = args.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};

const LIMIT = Number(flag("limit") ?? 2500);
/** Restricts the scan to one mailbox, so a single inbox can be worked through. */
const MAILBOX = flag("mailbox");
const STORE = args.includes("--store");
/** Asks the model about what the rules left undecided. Costs money. */
const GEMINI = args.includes("--gemini");

type Row = {
  sender_email: string;
  source_mailbox: string;
  subject: string | null;
  body_snippet: string | null;
  is_enquiry: boolean;
  created_at: string;
  recipient_emails: string[] | null;
};

/** One SELECT, through the management API. Nothing here writes. */
async function query<T>(sql: string): Promise<T[]> {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ERP_REF}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: sql }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`ERP query failed (${res.status}): ${body.slice(0, 300)}`);
  return JSON.parse(body) as T[];
}

const ownAddresses = (await query<{ email_address: string }>(
  `select email_address from email_integrations`,
)).map((row) => row.email_address);

console.log(`Mailboxes treated as internal: ${ownAddresses.length}`);

/* Senders the ERP has seen but never turned into a buyer record. */
const senders = (await query<{ sender_email: string }>(`
  select sender_email
  from ai_classification_logs
  where sender_email is not null
    and sender_email not like '%@cotonex.com'
    and lower(sender_email) not in (
      select lower(buyer_email) from buyers where buyer_email is not null
    )
    ${MAILBOX ? `and source_mailbox = '${MAILBOX.replace(/'/g, "''")}'` : ""}
  group by sender_email
  order by count(*) filter (where is_enquiry) desc, count(*) desc
  limit ${LIMIT}
`)).map((row) => row.sender_email);

console.log(`Senders to analyse: ${senders.length}`);

/* Fetched in batches: one statement for 2,300 senders returns tens of
   thousands of rows and times out the management API. */
const BATCH = 150;
const rows: Row[] = [];

for (let index = 0; index < senders.length; index += BATCH) {
  const slice = senders.slice(index, index + BATCH);
  const list = slice.map((email) => `'${email.replace(/'/g, "''")}'`).join(",");
  const batch = await query<Row>(`
    select sender_email, source_mailbox, subject, body_snippet,
           is_enquiry, created_at, recipient_emails
    from ai_classification_logs
    where sender_email in (${list})
      ${MAILBOX ? `and source_mailbox = '${MAILBOX.replace(/'/g, "''")}'` : ""}
    order by sender_email, created_at
  `);
  rows.push(...batch);

  /* Our own replies to these people. Without them every correspondent looks
     like someone who wrote once and was ignored, and the strongest signal in
     the classifier — a two-way conversation, worth 6 — can never fire. */
  const outbound = await query<Row>(`
    select sender_email, source_mailbox, subject, body_snippet,
           is_enquiry, created_at, recipient_emails
    from ai_classification_logs
    where sender_email like '%@cotonex.com'
      and recipient_emails && array[${list}]::text[]
    order by created_at
  `);
  rows.push(...outbound);

  process.stdout.write(
    `\r  fetched ${rows.length} rows (${Math.min(index + BATCH, senders.length)}/${senders.length} senders)`,
  );
}

console.log(`\nRows fetched: ${rows.length}`);

/* One pseudo-thread per correspondent, holding both sides of the exchange:
   their messages, keyed by sender, and ours, keyed by who we wrote to. */
const wanted = new Set(senders.map((email) => email.toLowerCase()));
const bySender = new Map<string, Row[]>();

const add = (key: string, row: Row) => {
  const existing = bySender.get(key);
  if (existing) existing.push(row);
  else bySender.set(key, [row]);
};

for (const row of rows) {
  const from = row.sender_email.toLowerCase();

  if (wanted.has(from)) {
    add(from, row);
    continue;
  }

  /* An outbound message belongs to every correspondent it was addressed to. */
  for (const recipient of row.recipient_emails ?? []) {
    const key = recipient.toLowerCase();
    if (wanted.has(key)) add(key, row);
  }
}

/* Chronological, so "conversation ran over time" measures the real span. */
for (const thread of bySender.values()) {
  thread.sort((a, b) => a.created_at.localeCompare(b.created_at));
}

const context = makeContext(ownAddresses);

/**
 * The ERP snippet is the raw message, so it carries the quoted copy of
 * whatever was replied to. Left in, the signature parser reads the quoted
 * greeting as the sender's name ("> Dear Madam"), so quoted lines go first.
 */
const unquote = (text: string) =>
  text
    .split(/\r?\n/)
    .filter((line) => !/^\s*>/.test(line))
    .join("\n");

const toMessage = (row: Row): ParsedMessage => ({
  id: `${row.sender_email}-${row.created_at}`,
  from: { email: row.sender_email.toLowerCase(), name: "" },
  to: (row.recipient_emails ?? []).map((email) => ({ email: email.toLowerCase(), name: "" })),
  cc: [],
  subject: row.subject ?? "",
  body: unquote(row.body_snippet ?? ""),
  date: new Date(row.created_at).toISOString(),
  headers: {},
});

const results = [];
/* Kept beside the results so the model step can re-read a thread without
   going back to the ERP for it. */
const corpusByEmail = new Map<string, { subjects: string[]; body: string }>();

for (const [email, senderRows] of bySender) {
  const thread: ParsedThread = {
    id: email,
    messages: senderRows.map(toMessage),
  };

  const classification = classifyThread(thread, context);

  /* Signature and country come from THEIR messages only. Reading ours would
     stamp every buyer with Cotonex's own name, phone and country. */
  const inbound = senderRows.filter((row) => row.sender_email.toLowerCase() === email);

  const corpus = inbound.map((row) => unquote(row.body_snippet ?? "")).join("\n");
  const signature = inbound.length
    ? parseSignature(unquote(inbound[inbound.length - 1].body_snippet ?? ""))
    : {};
  const country = detectCountry({
    email,
    phone: signature.phone ?? classification.extracted.phone,
    body: corpus,
  });

  corpusByEmail.set(email, {
    subjects: [...new Set(inbound.map((row) => row.subject ?? "").filter(Boolean))],
    body: corpus,
  });

  results.push({
    email,
    mails: senderRows.length,
    enquiries: inbound.filter((row) => row.is_enquiry).length,
    lastSeen: senderRows[senderRows.length - 1].created_at.slice(0, 10),
    verdict: classification.verdict,
    score: classification.score,
    excluded: classification.excluded,
    name: classification.extracted.name ?? signature.name,
    company: classification.extracted.company ?? signature.company,
    designation: classification.extracted.designation ?? signature.designation,
    phone: signature.phone ?? classification.extracted.phone,
    country: country.code,
    countryConfidence: country.confidence,
    countryClues: country.clues.map((clue) => clue.reason),
    countryConflict: country.conflict,
    signals: classification.signals.filter((signal) => signal.points !== 0).slice(0, 6),
  });
}

/* ------------------------------------------------------------- gemini -- */

if (GEMINI) {
  /* Only what the rules left open: an undecided verdict, or a missing
     country. An excluded row is left alone — a bulk sender does not become a
     buyer because a model was asked nicely. */
  const needsHelp = results.filter(
    (row) => !row.excluded && (row.verdict === "review" || !row.country),
  );

  console.log(`\nAsking Gemini about ${needsHelp.length} of ${results.length}...`);

  const apiKey = readFileSync("secrets/gemini-api-key", "utf8").trim();
  const verdicts = await classifyMany(
    needsHelp,
    (row) => ({
      email: row.email,
      subjects: corpusByEmail.get(row.email)?.subjects ?? [],
      body: corpusByEmail.get(row.email)?.body ?? "",
    }),
    apiKey,
    {
      concurrency: 8,
      onProgress: (done) => process.stdout.write(`\r  ${done}/${needsHelp.length}`),
    },
  );

  let moved = 0;
  let countries = 0;
  let failed = 0;

  for (const row of needsHelp) {
    const answer = verdicts.get(row);
    if (!answer) continue;

    if (answer.error) {
      failed += 1;
      continue;
    }

    /* The model settles an undecided verdict, and only an undecided one. */
    if (row.verdict === "review" && answer.verdict !== "review") {
      row.verdict = answer.verdict;
      moved += 1;
    }

    if (!row.country && answer.countryCode) {
      row.country = answer.countryCode;
      row.countryConfidence = answer.countryConfidence ?? "low";
      row.countryClues = [
        ...row.countryClues,
        ...answer.reasons.map((reason) => `Gemini: ${reason}`),
      ];
      countries += 1;
    }

    /* Recorded as signals worth nothing, so the score stays the rules' own
       number while the reasoning is still visible on the screen. */
    row.signals = [
      ...row.signals,
      ...answer.reasons.map((reason) => ({
        label: `Gemini: ${reason}`,
        points: 0,
        detail: answer.verdict,
      })),
    ];
  }

  console.log(
    `\n  verdicts settled : ${moved}` +
      `\n  countries found  : ${countries}` +
      `\n  calls failed     : ${failed}`,
  );
}

results.sort((a, b) => b.score - a.score);

/* ------------------------------------------------------------- report -- */

const verdicts = { buyer: 0, review: 0, not_buyer: 0 };
for (const result of results) verdicts[result.verdict] += 1;

const withCountry = results.filter((result) => result.code !== undefined || result.country);
const confident = results.filter(
  (result) => result.countryConfidence === "verified" || result.countryConfidence === "high",
);

console.log(`\nSenders analysed : ${results.length}`);
console.log(`  buyer          : ${verdicts.buyer}`);
console.log(`  review         : ${verdicts.review}`);
console.log(`  not a buyer    : ${verdicts.not_buyer}`);
console.log(`\nCountry found    : ${withCountry.length} / ${results.length}`);
console.log(`  high confidence: ${confident.length}`);
console.log(`  conflicts      : ${results.filter((result) => result.countryConflict).length}`);
console.log(`  unknown        : ${results.filter((result) => !result.country).length}`);

const byCountry = new Map<string, number>();
for (const result of results) {
  if (!result.country) continue;
  byCountry.set(result.country, (byCountry.get(result.country) ?? 0) + 1);
}
console.log(`\nTop countries:`);
for (const [code, count] of [...byCountry].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
  console.log(`  ${code}  ${count}`);
}

console.log(`\nTop 15 by score:`);
for (const result of results.slice(0, 15)) {
  const country = result.country ? `${result.country}/${result.countryConfidence}` : "—";
  console.log(
    `  ${String(result.score).padStart(3)}  ${result.verdict.padEnd(9)}  ${country.padEnd(14)}  ${result.email}`,
  );
}

writeFileSync("scan-results.json", JSON.stringify(results, null, 2));
console.log(`\nWrote scan-results.json (${results.length} rows)`);

/* --------------------------------------------------------------- store -- */

/** A SQL literal, or NULL. Everything written here is our own scan output. */
const lit = (value: string | number | undefined | null) => {
  if (value === undefined || value === null || value === "") return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  return `'${value.replace(/'/g, "''")}'`;
};

const json = (value: unknown) => `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;

if (STORE) {
  console.log(`\nStoring into the marketing project...`);

  /* Upsert on email so a rescan refreshes a row rather than duplicating it,
     and so a decision a human already made survives the next scan. */
  const CHUNK = 100;
  let written = 0;

  for (let index = 0; index < results.length; index += CHUNK) {
    const values = results
      .slice(index, index + CHUNK)
      .map((row) =>
        `(${[
          lit(row.email),
          lit(row.mails),
          lit(row.enquiries),
          lit(row.lastSeen),
          lit(row.verdict),
          lit(row.score),
          lit(row.excluded),
          json(row.signals),
          lit(row.name),
          lit(row.designation),
          lit(row.company),
          lit(row.phone),
          lit(row.country),
          lit(row.countryConfidence),
          json(row.countryClues),
          lit(row.countryConflict),
        ].join(",")})`,
      )
      .join(",\n    ");

    const sql = `
      insert into discovered_senders (
        email, mails, enquiries, last_seen, verdict, score, excluded_reason,
        signals, contact_name, designation, company, phone,
        country_code, country_confidence, country_clues, country_conflict
      ) values
        ${values}
      on conflict (email) do update set
        mails = excluded.mails,
        enquiries = excluded.enquiries,
        last_seen = excluded.last_seen,
        verdict = excluded.verdict,
        score = excluded.score,
        excluded_reason = excluded.excluded_reason,
        signals = excluded.signals,
        contact_name = excluded.contact_name,
        designation = excluded.designation,
        company = excluded.company,
        phone = excluded.phone,
        country_code = excluded.country_code,
        country_confidence = excluded.country_confidence,
        country_clues = excluded.country_clues,
        country_conflict = excluded.country_conflict,
        scanned_at = now()
    `;

    const res = await fetch(
      `https://api.supabase.com/v1/projects/${MARKETING_REF}/database/query`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${MARKETING_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query: sql }),
      },
    );

    if (!res.ok) {
      throw new Error(`Store failed at row ${index}: ${(await res.text()).slice(0, 400)}`);
    }

    written += Math.min(CHUNK, results.length - index);
    process.stdout.write(`\r  stored ${written}/${results.length}`);
  }

  console.log(`\nStored ${written} rows in discovered_senders.`);
}
