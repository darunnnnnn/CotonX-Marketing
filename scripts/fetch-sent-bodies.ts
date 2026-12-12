/**
 * Backfill: the text of the mail COTONEX sent.
 *
 *   node --experimental-strip-types scripts/fetch-sent-bodies.ts [mailbox@cotonex.com]
 *     [--concurrency=N] [--pace=MS] [--max-batches=N]
 *
 * Phase 2 of fetch-mailbox.ts asked Gmail only for bodies where
 * `inbound is true`. That left 58,611 outgoing messages stored as envelopes
 * with no text: we know COTONEX replied on a date, under a subject, and
 * nothing about what it said. The client's requirement is explicit that this
 * is the half that matters most — "Sent emails are essential to prove that
 * COTONEX contacted a buyer and sent a quotation or sample details."
 *
 * Rather than re-run the whole fetcher, which would re-walk every Gmail
 * page it has already read, this fills the gaps in place on every row not
 * yet marked attachments_scanned:
 *
 *   - body        the trimmed text the extraction reads (filled if missing)
 *   - body_full   the untrimmed text, where trimming cut something, for the
 *                 person who opens the email — 16% of stored bodies were cut
 *   - attachments every file on the message, listed in marketing_attachments
 *                 (name, type, size); downloading is extract-attachments.ts
 *
 * Safe to interrupt and to re-run: the remaining work is whatever is still
 * unscanned, and an attachment already downloaded keeps its status.
 */

import { readFileSync } from "node:fs";

const ERP_REF = "nsdycdozdnjdtvlgwrei";
const FUNCTION_URL = `https://${ERP_REF}.supabase.co/functions/v1/marketing-mailbox-scan`;
const SCAN_SECRET = readFileSync("secrets/marketing-scan-secret", "utf8").trim();

const DB_REF = readFileSync("secrets/marketing-db-ref", "utf8").trim();
const DB_KEY = readFileSync("secrets/erp-service-key", "utf8").trim();
const REST = `https://${DB_REF}.supabase.co/rest/v1`;

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const ONLY = args.find((a) => !a.startsWith("--"));
const CONCURRENCY = Number(flag("concurrency") ?? 8);
const PACE_MS = Number(flag("pace") ?? 80);
const MAX_BATCHES = Number(flag("max-batches") ?? Infinity);
const BODY_BATCH = 80;

type Fetched = {
  id: string;
  error?: number | string;
  body?: string;
  full?: string | null;
  attachments?: {
    partId: string | null;
    filename: string;
    mimeType: string;
    size: number | null;
    inline: boolean;
  }[];
};

let attachmentsSeen = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function db(path: string, init: RequestInit = {}, attempt = 0): Promise<any> {
  const RETRIES = 6;
  let res: Response;
  try {
    res = await fetch(`${REST}/${path}`, {
      ...init,
      headers: {
        apikey: DB_KEY,
        Authorization: `Bearer ${DB_KEY}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
  } catch (cause) {
    if (attempt >= RETRIES) throw new Error(`${path} -> network: ${cause}`);
    await sleep(Math.min(2 ** attempt * 1000, 30_000));
    return db(path, init, attempt + 1);
  }
  const text = await res.text();
  if (!res.ok) {
    if (res.status >= 500 && attempt < RETRIES) {
      await sleep(Math.min(2 ** attempt * 1000, 30_000));
      return db(path, init, attempt + 1);
    }
    throw new Error(`${path} -> ${res.status}: ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : null;
}

/* Postgres refuses a NUL or a lone surrogate inside json, and five years of
   mail from mixed clients contains both. Stripped on the way out. */
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const clean = (_key: string, value: unknown) =>
  typeof value === "string" ? value.replace(/\u0000/g, "").replace(LONE_SURROGATE, "") : value;

const upsert = (rows: unknown[]) =>
  db("marketing_messages?on_conflict=id", {
    method: "POST",
    body: JSON.stringify(rows, clean),
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
  });

async function call(mailbox: string, body: Record<string, unknown>, attempt = 0): Promise<any> {
  const RETRIES = 6;
  let res: Response;
  try {
    res = await fetch(FUNCTION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-scan-secret": SCAN_SECRET },
      body: JSON.stringify({ mailbox, includeInactive: true, concurrency: CONCURRENCY, paceMs: PACE_MS, ...body }),
    });
  } catch (cause) {
    if (attempt >= RETRIES) throw new Error(`scan function network: ${cause}`);
    await sleep(Math.min(2 ** attempt * 2000, 60_000));
    return call(mailbox, body, attempt + 1);
  }
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 200);
    /* Google's token endpoint answers "internal_failure" now and then,
       which arrives here as a 400. It is Google having a moment, not a
       bad request: a wait and the same call clears it. A night of
       reading was once lost to one of these. */
    const transient = /internal_failure|rateLimitExceeded|backendError|try again/i.test(detail);
    if ((res.status >= 500 || transient) && attempt < RETRIES) {
      await sleep(Math.min(2 ** attempt * 2000, 60_000));
      return call(mailbox, body, attempt + 1);
    }
    throw new Error(`scan function ${res.status}: ${detail}`);
  }
  /* The body is read inside the retry as well: a page of five hundred
     messages is hundreds of kilobytes, and a socket closed halfway
     through it threw past the guard above and killed a scan at a
     hundred thousand messages. */
  try {
    return await res.json();
  } catch (cause) {
    if (attempt >= RETRIES) throw new Error(`scan function body: ${cause}`);
    await sleep(Math.min(2 ** attempt * 2000, 60_000));
    return call(mailbox, body, attempt + 1);
  }
}

const countPending = async (mailbox: string) => {
  const res = await fetch(
    `${REST}/marketing_messages?mailbox=eq.${encodeURIComponent(mailbox)}&attachments_scanned=is.false&select=id`,
    { headers: { apikey: DB_KEY, Authorization: `Bearer ${DB_KEY}`, Prefer: "count=exact", Range: "0-0" } },
  );
  const range = res.headers.get("content-range");
  await res.text();
  return Number(range?.split("/")[1] ?? 0);
};

/* ------------------------------------------------------------- run -- */

const mailboxes: string[] = ONLY
  ? [ONLY]
  : (await db("marketing_mailboxes?select=email&order=email")).map((m: { email: string }) => m.email);

console.log(`Backfilling message bodies for ${mailboxes.length} mailbox(es)\n`);

let batches = 0;
for (const mailbox of mailboxes) {
  const pendingAtStart = await countPending(mailbox);
  if (pendingAtStart === 0) {
    console.log(`${mailbox}: everything scanned.`);
    continue;
  }
  console.log(`${mailbox}: ${pendingAtStart.toLocaleString()} messages to scan`);

  let done = 0;
  for (;;) {
    if (batches >= MAX_BATCHES) {
      console.log(`\n  stopped at --max-batches=${MAX_BATCHES}`);
      process.exit(0);
    }

    const pending = (await db(
      `marketing_messages?mailbox=eq.${encodeURIComponent(mailbox)}&attachments_scanned=is.false` +
        `&select=id,mailbox,thread_id,from_email,sent_at,inbound,body&order=sent_at.desc&limit=${BODY_BATCH}`,
    )) as {
      id: string;
      mailbox: string;
      thread_id: string;
      from_email: string;
      sent_at: string;
      inbound: boolean;
      body: string | null;
    }[];

    if (pending.length === 0) break;

    const answer = await call(mailbox, { mode: "bodies", ids: pending.map((m) => m.id) });
    const got = (answer.messages ?? []) as Fetched[];
    const byId = new Map(got.filter((m) => !m.error).map((m) => [m.id, m]));
    /* The function stops at its time budget and names what it did not
       reach. Those stay unscanned and come round again next batch, rather
       than being marked done with nothing in them. */
    const unreached = new Set<string>(answer.remaining ?? []);

    const rows = pending
      .filter((row) => !unreached.has(row.id))
      .map((row) => {
        const m = byId.get(row.id);
        return {
          id: row.id,
          mailbox: row.mailbox,
          thread_id: row.thread_id,
          from_email: row.from_email,
          sent_at: row.sent_at,
          inbound: row.inbound,
          /* Kept if Gmail would not return the message this time. An empty
             string rather than null when there is nothing at all, so the
             extraction does not wait on it forever. */
          body: m?.body ?? row.body ?? "",
          body_full: m?.full ?? null,
          attachments_scanned: true,
        };
      });
    if (rows.length === 0) {
      await sleep(2000);
      continue;
    }
    await upsert(rows);

    /* Listed, never re-statused: on a rescan these columns are refreshed and
       status, storage_path and extracted are left as they are. */
    const files = rows.flatMap((row) =>
      (byId.get(row.id)?.attachments ?? []).map((a) => ({
        message_id: row.id,
        part_id: a.partId ?? a.filename,
        filename: a.filename,
        mime_type: a.mimeType,
        size: a.size,
        inline: a.inline,
      })),
    );
    if (files.length) {
      await db("marketing_attachments?on_conflict=message_id,part_id", {
        method: "POST",
        body: JSON.stringify(files, clean),
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      });
      attachmentsSeen += files.length;
    }

    done += rows.length;
    batches++;
    process.stdout.write(`  ${done.toLocaleString()} / ${pendingAtStart.toLocaleString()} messages · ${attachmentsSeen.toLocaleString()} attachments   `);
  }
  console.log(`\r  ${done.toLocaleString()} / ${pendingAtStart.toLocaleString()}  done.      `);
}

console.log("\nBackfill complete.");
