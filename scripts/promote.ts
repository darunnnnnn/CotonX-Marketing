/**
 * Turns discovered senders into companies and contacts.
 *
 * Recall first, by instruction: losing a real buyer costs an order, and an
 * extra row costs a line in a table. So everything is promoted except the
 * senders that cannot be buyers by definition — unattended mailboxes, bulk
 * senders, auto-replies, and the known vendor domains. A low score is not a
 * reason to drop someone; it is a reason to rank them lower.
 *
 * Idempotent: re-running updates rather than duplicating, so it can be run
 * after every scan.
 *
 *   node --experimental-strip-types scripts/promote.ts [--dry]
 */

import { readFileSync } from "node:fs";

import { FREE_PROVIDERS } from "../src/lib/enrichment/data.ts";
import { countryName } from "../src/lib/domain/countries.ts";

const MARKETING_REF = "qrxslrfkafrurfnfbkzf";
const TOKEN = readFileSync("secrets/supabase-access-token", "utf8").trim();
const DRY = process.argv.includes("--dry");

/**
 * Exclusions that are facts about the sender rather than judgements about
 * them. Everything else is promoted, whatever it scored.
 */
const NEVER_A_BUYER = new Set([
  "automated_sender",
  "bulk_mail",
  "auto_reply",
  "marketing_platform",
  "calendar_invite",
  "vendor_domain",
  "internal_only",
  "no_counterparty",
]);

type Discovered = {
  email: string;
  verdict: string;
  score: number;
  excluded_reason: string | null;
  contact_name: string | null;
  designation: string | null;
  company: string | null;
  phone: string | null;
  country_code: string | null;
  last_seen: string | null;
  enquiries: number;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One statement, retried through a wobbly connection.
 *
 * A promote run is tens of thousands of rows over several minutes, so a
 * dropped TCP connection partway through is normal rather than exceptional -
 * and without a retry it ends the whole run with half the buyers written.
 * Every statement here is an upsert keyed on the email or the domain, so
 * repeating one is harmless.
 */
async function query<T>(sql: string, label: string, attempt = 0): Promise<T[]> {
  let res: Response;
  let body: string;

  try {
    res = await fetch(`https://api.supabase.com/v1/projects/${MARKETING_REF}/database/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: sql }),
    });
    body = await res.text();
  } catch (cause) {
    const reason = (cause as Error & { cause?: Error }).cause?.message ?? (cause as Error).message;
    if (attempt >= 20) {
      throw new Error(`${label}: the connection has been down for a while (${reason}).`, { cause });
    }
    const wait = Math.min(5_000 * (attempt + 1), 60_000);
    console.log(`  ${label}: no connection (${reason}) - retrying in ${wait / 1000}s`);
    await sleep(wait);
    return query<T>(sql, label, attempt + 1);
  }

  /* 429 is the API asking us to slow down and 5xx is its own fault; both are
     worth another go. A 4xx is our SQL being wrong, which retrying cannot fix. */
  if ((res.status === 429 || res.status >= 500) && attempt < 20) {
    const wait = Math.min(5_000 * (attempt + 1), 60_000);
    console.log(`  ${label}: ${res.status} from the API - retrying in ${wait / 1000}s`);
    await sleep(wait);
    return query<T>(sql, label, attempt + 1);
  }

  if (!res.ok) throw new Error(`${label} failed (${res.status}): ${body.slice(0, 400)}`);
  return JSON.parse(body) as T[];
}

const lit = (value: string | number | null | undefined) => {
  if (value === undefined || value === null || value === "") return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  return `'${value.replace(/'/g, "''")}'`;
};

const domainOf = (email: string) => email.toLowerCase().split("@")[1] ?? "";

/** "stilelibero-srl.it" -> "Stilelibero Srl", good enough until enrichment runs. */
function nameFromDomain(domain: string): string {
  const stem = domain.split(".")[0].replace(/[-_]+/g, " ");
  return stem.replace(/\b[a-z]/g, (character) => character.toUpperCase());
}

/* ------------------------------------------------------------- select -- */

const rows = await query<Discovered>(
  `select email, verdict, score, excluded_reason, contact_name, designation,
          company, phone, country_code, last_seen, enquiries
   from discovered_senders
   order by score desc`,
  "read discovered_senders",
);

const promotable = rows.filter(
  (row) => !(row.excluded_reason && NEVER_A_BUYER.has(row.excluded_reason)),
);

console.log(`Discovered       : ${rows.length}`);
console.log(`Never buyers     : ${rows.length - promotable.length} (robots, bulk, vendors)`);
console.log(`To promote       : ${promotable.length}`);

/* ------------------------------------------------------------ company -- */

type Pending = {
  domain: string | null;
  name: string;
  countryCode: string | null;
  members: Discovered[];
};

const companies = new Map<string, Pending>();

for (const row of promotable) {
  const domain = domainOf(row.email);
  if (!domain) continue;

  /* A personal address says nothing about a company, so each one becomes its
     own record rather than lumping every gmail buyer into one "Gmail" - unless
     their signature named a company, in which case the colleagues who share it
     belong together. Keying every personal address separately produced 360
     company rows all called "Huda Enterprises", because `on conflict (domain)`
     cannot catch them either: their domain is null, and in SQL one null is
     never equal to another, so the upsert inserts instead of merging. */
  const personal = FREE_PROVIDERS.has(domain);
  const named = row.company?.trim();
  const key = personal ? (named ? `company:${named.toLowerCase()}` : `personal:${row.email}`) : domain;

  const existing = companies.get(key);
  if (existing) {
    existing.members.push(row);
    existing.countryCode ??= row.country_code;
    if (row.company && existing.name === nameFromDomain(domain)) existing.name = row.company;
    continue;
  }

  companies.set(key, {
    domain: personal ? null : domain,
    name: row.company ?? (personal ? (row.contact_name ?? row.email) : nameFromDomain(domain)),
    countryCode: row.country_code,
    members: [row],
  });
}

console.log(`Companies        : ${companies.size}`);
console.log(`Contacts         : ${promotable.length}`);
console.log(`Without country  : ${[...companies.values()].filter((c) => !c.countryCode).length}`);

if (DRY) {
  console.log(`\nDry run — nothing written.`);
  process.exit(0);
}

/* ------------------------------------------------------------- insert -- */

const CHUNK = 150;
const list = [...companies.values()];

/* Companies first: a contact needs its company's id.
 *
 * Split by whether there is a domain, because the two need different conflict
 * targets. A company with a domain is unique on it. One without - a buyer
 * writing from gmail - cannot be: null is never equal to null in SQL, so
 * `on conflict (domain)` silently inserts a new row every time and the table
 * fills with copies. It had produced 360 rows all called "Huda Enterprises",
 * and 6,534 duplicates in all. Those are keyed on the name instead, against
 * the partial unique index migration 20261111030000 adds. */
const withDomain = list.filter((company) => company.domain);
const withoutDomain = list.filter((company) => !company.domain);

const rowFor = (company: Pending) =>
  `(${lit(company.name.slice(0, 200))},${lit(company.domain)},` +
  `${lit(company.countryCode)},${lit(company.countryCode ? countryName(company.countryCode) : null)},` +
  `'{gmail}'::source_id[])`;

const KEEP_COUNTRY = `do update set
       country_code = coalesce(companies.country_code, excluded.country_code),
       country = coalesce(companies.country, excluded.country)`;

let written = 0;
for (const [group, conflict] of [
  [withDomain, `(domain)`],
  [withoutDomain, `(lower(trim(name))) where domain is null`],
] as const) {
  for (let index = 0; index < group.length; index += CHUNK) {
    let chunk = group.slice(index, index + CHUNK);

    /* The no-domain conflict target is the name, so two companies in the same
       chunk with the same lowercased name hit Postgres' "cannot affect row a
       second time" error - it refuses to let one upsert statement update the
       same row twice. Harmless to collapse here: they would merge into one
       row the moment they landed anyway. */
    if (conflict.includes("name")) {
      const seen = new Map<string, Pending>();
      for (const company of chunk) seen.set(company.name.trim().toLowerCase(), company);
      chunk = [...seen.values()];
    }

    const values = chunk.map(rowFor).join(",");
    if (!values) continue;

    await query(
      `insert into companies (name, domain, country_code, country, sources)
       values ${values}
       on conflict ${conflict} ${KEEP_COUNTRY}`,
      "insert companies",
    );

    written += chunk.length;
    process.stdout.write(`\r  companies ${written}/${list.length}`);
  }
}

console.log();

/* Contacts, resolved to their company by domain. A personal address has no
   domain on its company, so it is matched by the company name instead. */
const contactRows = list.flatMap((company) =>
  company.members.map((member) => ({ company, member })),
);

for (let index = 0; index < contactRows.length; index += CHUNK) {
  const values = contactRows
    .slice(index, index + CHUNK)
    .map(({ company, member }) => {
      const lookup = company.domain
        ? `(select id from companies where domain = ${lit(company.domain)})`
        : `(select id from companies where domain is null and lower(trim(name)) = lower(trim(${lit(company.name.slice(0, 200))})) limit 1)`;

      /* Enquiries are the strongest evidence of real buying intent we have. */
      const priority = member.enquiries > 0 || member.verdict === "buyer" ? "high" : "medium";

      return (
        `(${lookup},${lit(member.contact_name)},${lit(member.email)},${lit(member.phone)},` +
        `${lit(member.designation)},'${priority}'::role_priority,'{gmail}'::source_id[],${lit(member.last_seen)})`
      );
    })
    .join(",");

  await query(
    `insert into contacts (company_id, name, email, phone, designation, role_priority, sources, last_touch_at)
     values ${values}
     on conflict (email) do update set
       name = coalesce(contacts.name, excluded.name),
       phone = coalesce(contacts.phone, excluded.phone),
       designation = coalesce(contacts.designation, excluded.designation),
       role_priority = excluded.role_priority`,
    "insert contacts",
  );

  process.stdout.write(`\r  contacts ${Math.min(index + CHUNK, contactRows.length)}/${contactRows.length}`);
}

const [totals] = await query<{ companies: number; contacts: number }>(
  `select (select count(*) from companies) as companies,
          (select count(*) from contacts) as contacts`,
  "totals",
);

console.log(`\n\nCompanies now    : ${totals.companies}`);
console.log(`Contacts now     : ${totals.contacts}`);
