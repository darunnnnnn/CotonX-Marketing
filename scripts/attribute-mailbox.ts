/**
 * Records which mailbox each discovered sender was found in.
 *
 * scan-gmail.ts writes this itself now. This exists for rows stored before it
 * did, and it reads the same scan cache the scan itself used, so the
 * attribution is the scan's own evidence rather than a guess from timestamps.
 *
 * Idempotent: mailboxes is a set, and re-running adds nothing new.
 *
 *   node --experimental-strip-types scripts/attribute-mailbox.ts reyvanth@cotonex.com [--dry]
 */

import { readFileSync, existsSync } from "node:fs";

const MARKETING_REF = "qrxslrfkafrurfnfbkzf";
const TOKEN = readFileSync("secrets/supabase-access-token", "utf8").trim();

const MAILBOX = process.argv[2];
const DRY = process.argv.includes("--dry");

if (!MAILBOX) {
  console.error("Usage: attribute-mailbox.ts <mailbox@cotonex.com> [--dry]");
  process.exit(1);
}

const CACHE = `.scan-cache/${MAILBOX.replace(/[^a-z0-9]/gi, "_")}.json`;
if (!existsSync(CACHE)) {
  console.error(`No scan cache for ${MAILBOX} at ${CACHE}. Run scan-gmail.ts first.`);
  process.exit(1);
}

async function query<T>(sql: string, label: string): Promise<T[]> {
  const res = await fetch(`https://api.supabase.com/v1/projects/${MARKETING_REF}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: sql }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`${label} failed (${res.status}): ${body.slice(0, 400)}`);
  return JSON.parse(body) as T[];
}

/* ------------------------------------------------------------- gather -- */

type Head = { labels: string[]; from: string; to: string; cc: string };

const cache = JSON.parse(readFileSync(CACHE, "utf8")) as { heads: Head[] };

const addressOf = (header: string) =>
  (/<([^>]+)>/.exec(header || "")?.[1] || header || "").trim().toLowerCase();

const addressesIn = (header: string) =>
  (header || "").split(",").map(addressOf).filter((email) => email.includes("@"));

/* Same rule the scan uses: our own addresses are not correspondents. */
const OWN = /@cotonex\.com$/i;

const found = new Set<string>();
for (const head of cache.heads) {
  if (head.labels.includes("SENT")) {
    for (const email of [...addressesIn(head.to), ...addressesIn(head.cc)]) {
      if (!OWN.test(email)) found.add(email);
    }
  } else {
    const email = addressOf(head.from);
    if (email.includes("@") && !OWN.test(email)) found.add(email);
  }
}

console.log(`Mailbox        : ${MAILBOX}`);
console.log(`Messages cached: ${cache.heads.length.toLocaleString()}`);
console.log(`Correspondents : ${found.size.toLocaleString()}`);

if (DRY) {
  console.log(`\nDry run — nothing written.`);
  process.exit(0);
}

/* -------------------------------------------------------------- write -- */

const lit = (value: string) => `'${value.replace(/'/g, "''")}'`;
const emails = [...found];
const CHUNK = 500;
let touched = 0;

for (let index = 0; index < emails.length; index += CHUNK) {
  const list = emails.slice(index, index + CHUNK).map(lit).join(",");

  /* array_append only when absent, so a sender already attributed to this
     mailbox is left exactly as it was and the row's updated_at does not
     churn on every re-run. */
  const [row] = await query<{ count: number }>(
    `with updated as (
       update discovered_senders
       set mailboxes = array_append(mailboxes, ${lit(MAILBOX.toLowerCase())})
       where email in (${list})
         and not (${lit(MAILBOX.toLowerCase())} = any(mailboxes))
       returning 1
     )
     select count(*)::int as count from updated`,
    "attribute mailbox",
  );

  touched += row?.count ?? 0;
  process.stdout.write(`\r  ${Math.min(index + CHUNK, emails.length)}/${emails.length} checked`);
}

console.log(`\n\nAttributed ${touched.toLocaleString()} rows to ${MAILBOX}.`);

const summary = await query<{ mailbox: string; senders: number; buyers: number }>(
  `select mailbox, senders, buyers from mailbox_summary order by senders desc`,
  "mailbox summary",
);

console.log();
for (const row of summary) {
  console.log(`  ${row.mailbox.padEnd(28)} ${String(row.senders).padStart(6)} found, ${row.buyers} buyers`);
}
