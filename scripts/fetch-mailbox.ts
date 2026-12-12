/**
 * Phase 1 of the buyer pipeline: get the mail, keep the mail.
 *
 *   node --experimental-strip-types scripts/fetch-mailbox.ts reyvanth@cotonex.com
 *     [--after=YYYY-MM-DD]   default: no cutoff, the whole history
 *     [--headers-only]       stop after the header pass
 *     [--max-calls=N]        stop early, for a trial run
 *
 * The old scan read two message bodies per sender and judged people on that.
 * It found a name for 14% of them and a phone for 2%. This reads everything
 * and stores it, because the extraction rules will be rewritten several times
 * and re-reading five years of Gmail costs hours and quota every time.
 *
 * So: Gmail is read once into `messages`, and every later pass runs against
 * the database. Interrupting this is safe - it resumes from the cursor kept
 * in `scan_runs`.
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
const MAILBOX = args.find((a) => !a.startsWith("--"));
const AFTER = flag("after");
/* A free-form Gmail search, for topping up a mailbox that has already been
   read in full: "in:spam OR in:trash" imports only what the default pass
   leaves out, instead of listing a hundred thousand messages again. */
const QUERY = flag("query");
const HEADERS_ONLY = args.includes("--headers-only");
/* Spam and Trash are skipped unless an administrator asks for them, on the
   command line or with marketing_mailboxes.include_spam_trash. They are
   read, never moved or restored. */
const SPAM_TRASH_FLAG = args.includes("--include-spam-trash");
const MAX_CALLS = Number(flag("max-calls") ?? Infinity);
/* The Gmail quota is shared with the ERP's own ingestion, so these stay
   modest by default and are raised from the command line out of hours.
   The function clamps both, so a bad value here cannot hurt the ERP. */
const CONCURRENCY = Number(flag("concurrency") ?? 8);
const PACE_MS = Number(flag("pace") ?? 80);

if (!MAILBOX) {
  console.error("Usage: fetch-mailbox.ts <mailbox@cotonex.com> [--after=YYYY-MM-DD] [--headers-only] [--include-spam-trash] [--query=...]");
  process.exit(1);
}

const OWN_DOMAIN = /@cotonex\.com$/i;

/* ------------------------------------------------------------ database -- */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A database call that survives the network.
 *
 * A five-year mailbox is hours of continuous HTTP, and over that long a
 * dropped TLS connection is not an exception, it is a certainty. The first
 * run of this script died on one ECONNRESET after 9,000 messages. Losing an
 * hour of reading to a packet is not a failure worth preserving, so both
 * network faults and the gateway's own 5xx are retried here rather than
 * thrown at a caller whose only recourse would be to start again.
 */
async function db(path: string, init: RequestInit = {}, attempt = 0): Promise<unknown> {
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

/* Email bodies carry bytes Postgres refuses to store inside json: a NUL, and
   the orphaned half of a surrogate pair left behind by a mangled encoding
   somewhere upstream. Either one makes the whole batch come back as PGRST102
   "Empty or invalid json", which killed admin3's body pass at message 320 of
   4,965. Stripped here, in the one place every row passes through. */
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const clean = (_key: string, value: unknown) =>
  typeof value === "string"
    ? value.replace(/\u0000/g, "").replace(LONE_SURROGATE, "")
    : value;

/** Upsert, because a rerun must not duplicate a message it already stored. */
const upsert = (table: string, rows: unknown[]) =>
  db(`${table}?on_conflict=id`, {
    method: "POST",
    body: JSON.stringify(rows, clean),
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
  });

/* --------------------------------------------------------- gmail pipe -- */

async function call(body: Record<string, unknown>, attempt = 0): Promise<any> {
  const RETRIES = 6;
  let res: Response;
  try {
    res = await fetch(FUNCTION_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-scan-secret": SCAN_SECRET },
    body: JSON.stringify({
      mailbox: MAILBOX,
      includeInactive: true,
      concurrency: CONCURRENCY,
      paceMs: PACE_MS,
      ...body,
    }),
    });
  } catch (cause) {
    /* The connection dropped mid-read. The cursor has not moved, so asking
       again costs one call and loses nothing. */
    if (attempt >= RETRIES) throw new Error(`scan function network: ${cause}`);
    await sleep(Math.min(2 ** attempt * 2000, 60_000));
    return call(body, attempt + 1);
  }

  if (!res.ok) {
    const detail = (await res.text()).slice(0, 200);
    /* A 5xx here is the function being killed mid-invocation, which happens
       on a slow page and succeeds on a retry from the same cursor. */
    /* Google's token endpoint answers "internal_failure" now and then,
       which arrives here as a 400. It is Google having a moment, not a
       bad request: a wait and the same call clears it. A night of
       reading was once lost to one of these. */
    const transient = /internal_failure|rateLimitExceeded|backendError|try again/i.test(detail);
    if ((res.status >= 500 || transient) && attempt < RETRIES) {
      await sleep(Math.min(2 ** attempt * 2000, 60_000));
      return call(body, attempt + 1);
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
    return call(body, attempt + 1);
  }
}

/* ---------------------------------------------------------- addresses -- */

const addressOf = (header: string) =>
  (/<([^>]+)>/.exec(header || "")?.[1] || header || "").trim().toLowerCase();

const nameOf = (header: string) => {
  const named = /^\s*"?([^"<]+?)"?\s*</.exec(header || "");
  return named ? named[1].trim() : null;
};

const listOf = (header: string) =>
  (header || "")
    .split(",")
    .map(addressOf)
    .filter((e) => e.includes("@"));

/* ------------------------------------------------------------- the run -- */

type Head = {
  id: string;
  threadId: string;
  labels: string[];
  at: string | null;
  from: string;
  to: string;
  cc: string;
  subject: string;
  replyTo: string;
  unsubscribe: boolean;
  precedence: string;
  autoSubmitted: string;
  returnPath: string;
  snippet: string;
};

console.log(`Mailbox : ${MAILBOX}`);
console.log(`Range   : ${AFTER ? `after ${AFTER}` : "entire history (no cutoff)"}`);
console.log(`Database: ${DB_REF}\n`);

await db("marketing_mailboxes?on_conflict=email", {
  method: "POST",
  body: JSON.stringify([{ email: MAILBOX, active: true }]),
  headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
});

/* Resume an unfinished run rather than starting a second one over the same
   mailbox: two runs would read the same pages twice and spend the quota on
   work already done. */
const open = (await db(
  `marketing_scan_runs?mailbox=eq.${encodeURIComponent(MAILBOX)}&status=eq.fetching&order=started_at.desc&limit=1`,
)) as any[];

const mailboxRow = ((await db(
  `marketing_mailboxes?email=eq.${encodeURIComponent(MAILBOX)}&select=include_spam_trash`,
)) as any[])[0];
const INCLUDE_SPAM_TRASH = SPAM_TRASH_FLAG || mailboxRow?.include_spam_trash === true;
if (INCLUDE_SPAM_TRASH) console.log("Including Spam and Trash");

let run = open[0];
if (run) {
  console.log(`Resuming run ${run.id} — ${run.messages_read.toLocaleString()} messages already read.\n`);
} else {
  run = ((await db("marketing_scan_runs", {
    method: "POST",
    body: JSON.stringify([{ mailbox: MAILBOX, status: "fetching" }]),
    headers: { Prefer: "return=representation" },
  })) as any[])[0];
}

const patchRun = (patch: Record<string, unknown>) =>
  db(`marketing_scan_runs?id=eq.${run.id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
    headers: { Prefer: "return=minimal" },
  });

/* ------------------------------------------------- phase 1: the headers -- */

let cursor: string | null = run.cursor ?? null;
let read: number = run.messages_read ?? 0;
let calls = 0;

console.log("Phase 1 — headers");

for (;;) {
  if (calls >= MAX_CALLS) {
    console.log(`\n  stopped at --max-calls=${MAX_CALLS}. Rerun to continue.`);
    break;
  }

  const batch = await call({
    mode: "headers",
    ...(INCLUDE_SPAM_TRASH ? { includeSpamTrash: true } : {}),
    ...(QUERY ? { query: QUERY } : AFTER ? { query: `after:${AFTER.replace(/-/g, "/")}` } : {}),
    ...(cursor ? { pageToken: cursor } : {}),
  });
  calls++;

  const heads = (batch.messages ?? []) as Head[];

  /* Written in chunks: PostgREST holds the whole body in memory and a page
     of five hundred messages with their headers is already a large request. */
  for (let i = 0; i < heads.length; i += 200) {
    const rows = heads.slice(i, i + 200).map((head) => {
      const from = addressOf(head.from);
      return {
        id: head.id,
        mailbox: MAILBOX,
        thread_id: head.threadId,
        from_email: from,
        from_name: nameOf(head.from),
        to_emails: listOf(head.to),
        cc_emails: listOf(head.cc),
        subject: head.subject ?? null,
        sent_at: head.at ?? new Date(0).toISOString(),
        /* Gmail's own SENT label is the authority on who wrote a message;
           the address is the fallback for mail that predates the label. */
        inbound: !(head.labels ?? []).includes("SENT") && !OWN_DOMAIN.test(from),
        labels: head.labels ?? [],
        /* The three headers that settle "machine or person" for nothing.
           Carried, not judged: the rules live in the extractor. */
        unsubscribe: head.unsubscribe === true,
        precedence: head.precedence || null,
        auto_submitted: head.autoSubmitted || null,
        return_path: head.returnPath || null,
        reply_to: head.replyTo || null,
        /* Gmail's own preview. Free with the header call, and enough text to
           judge a sender before a single body has been read. */
        snippet: head.snippet || null,
      };
    });
    if (rows.length) await upsert("marketing_messages", rows);
  }

  read += heads.length;
  cursor = batch.nextPageToken ?? null;

  await patchRun({ messages_read: read, cursor });
  process.stdout.write(`\r  ${read.toLocaleString()} messages stored  (call ${calls}, ${Math.round((batch.elapsedMs ?? 0) / 1000)}s)   `);

  if (!cursor) {
    console.log("\n  header pass complete.\n");
    break;
  }
}

if (HEADERS_ONLY || cursor) {
  const total = ((await db(`marketing_messages?mailbox=eq.${encodeURIComponent(MAILBOX)}&select=id`, {
    headers: { Prefer: "count=exact", Range: "0-0" },
  })) as any[]) ?? [];
  console.log(`Stored so far: ${read.toLocaleString()} messages.`);
  if (cursor) console.log("Not finished — rerun the same command to continue.");
  process.exit(0);
}

/* -------------------------------------------------- phase 2: the bodies -- */

console.log("Phase 2 — bodies for every inbound message");

const BODY_BATCH = 80;

/* Counted once, so the progress line means something. The loop's own query
   only ever sees the next page. */
/* Asked for as a header count, not a row count: PostgREST caps a plain
   select at 1,000 rows, so counting the array gave "4,824 / 1,000". */
const countRes = await fetch(
  `${REST}/marketing_messages?mailbox=eq.${encodeURIComponent(MAILBOX)}&inbound=is.true&body=is.null&select=id`,
  { headers: { apikey: DB_KEY, Authorization: `Bearer ${DB_KEY}`, Prefer: "count=exact", Range: "0-0" } },
);
const totalPending = Number(countRes.headers.get("content-range")?.split("/")[1] ?? 0);
let fetched = 0;
console.log(`  ${totalPending.toLocaleString()} inbound bodies to fetch\n`);

for (;;) {
  const pending = (await db(
    `marketing_messages?mailbox=eq.${encodeURIComponent(MAILBOX)}&inbound=is.true&body=is.null` +
      `&select=id,mailbox,thread_id,from_email,sent_at,inbound&order=sent_at.desc&limit=${BODY_BATCH}`,
  )) as { id: string; mailbox: string; thread_id: string; from_email: string; sent_at: string; inbound: boolean }[];

  if (pending.length === 0) {
    console.log("\n  all inbound bodies fetched.\n");
    break;
  }

  const answer = await call({ mode: "bodies", ids: pending.map((m) => m.id) });
  const got = (answer.messages ?? []) as { id: string; body?: string; error?: number }[];
  const byId = new Map(got.map((m) => [m.id, m.body ?? ""]));

  /* Written back as one upsert rather than one PATCH per message: at twelve
     thousand inbound emails the per-row round trip costs more wall clock
     than the Gmail reads it is feeding on.

     A message Gmail refuses is stored with an empty body rather than left
     null, or the loop asks for it again on every pass and never ends. */
  await upsert(
    "marketing_messages",
    pending.map((row) => ({ ...row, body: byId.get(row.id) ?? "" })),
  );

  fetched += pending.length;
  process.stdout.write(`\r  ${fetched.toLocaleString()} / ${totalPending.toLocaleString()} bodies   `);
}

await patchRun({ status: "extracting", finished_at: new Date().toISOString(), cursor: null });
console.log("Fetch complete. Run extract-buyers.ts next.");
