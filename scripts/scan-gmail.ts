/**
 * Finds buyers in a mailbox's whole Gmail history.
 *
 * The sister of scan-erp.ts, and the reason it exists: the ERP's copy of the
 * mail starts on 24 June 2026 and truncates bodies, so scanning it finds
 * three months of correspondents and loses most signatures. Gmail itself
 * holds every year, whole.
 *
 * The reading happens in an Edge Function on the ERP project, because the
 * mailbox tokens are encrypted with a key that exists only in that runtime.
 * This script drives it and does all the judging locally, so the scoring
 * rules stay in one place and the function stays a dumb pipe.
 *
 *   node --experimental-strip-types scripts/scan-gmail.ts reyvanth@cotonex.com \
 *     [--after=2021-01-01] [--max-pages=N] [--bodies-per-sender=2] [--store] [--fresh]
 *     [--include-inactive]
 *
 * Progress is cached, so an interrupted run resumes instead of re-reading
 * tens of thousands of messages. --fresh throws the cache away.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";

import { classifyThread, makeContext } from "../src/lib/ingestion/classify.ts";
import { analyseTrade } from "../src/lib/ingestion/trade.ts";
import type { TradeMessage } from "../src/lib/ingestion/trade.ts";
import { classifyMany } from "../src/lib/ingestion/gemini.ts";
import { detectCountry } from "../src/lib/ingestion/country.ts";
import { parseSignature } from "../src/lib/ingestion/signature.ts";
import type { ParsedMessage, ParsedThread } from "../src/lib/ingestion/types.ts";

const ERP_REF = "nsdycdozdnjdtvlgwrei";
const MARKETING_REF = "qrxslrfkafrurfnfbkzf";
const FUNCTION_URL = `https://${ERP_REF}.supabase.co/functions/v1/marketing-mailbox-scan`;

const MARKETING_TOKEN = readFileSync("secrets/supabase-access-token", "utf8").trim();
const SCAN_SECRET = readFileSync("secrets/marketing-scan-secret", "utf8").trim();

const args = process.argv.slice(2);
const flag = (name: string) => {
  const found = args.find((arg) => arg.startsWith(`--${name}=`));
  return found?.split("=").slice(1).join("=");
};

const MAILBOX = args.find((arg) => !arg.startsWith("--"));
const AFTER = flag("after") ?? "2021/01/01";
const MAX_PAGES = Number(flag("max-pages") ?? Infinity);
const BODIES_PER_SENDER = Number(flag("bodies-per-sender") ?? 2);
const STORE = args.includes("--store");
/* The ERP switches a mailbox off when it should stop syncing it daily. That is
   not a statement about the history, so reading a switched-off mailbox is
   allowed — but only when asked for by name, never by default. */
const INCLUDE_INACTIVE = args.includes("--include-inactive");

/* The model runs by default here, unlike scan-erp.ts where it is opt-in. The
   difference is what the two scans are for: the ERP scan reads three months
   and a person can look through what it leaves open, while this one reads
   five years and leaves thousands open. At that size "needs review" is not a
   queue anyone works through, so the verdict has to be settled by the scan. */
const GEMINI = !args.includes("--no-gemini");
const GEMINI_CONCURRENCY = Number(flag("gemini-concurrency") ?? 8);
const FRESH = args.includes("--fresh");

/* The Gmail quota belongs to the whole ERP — the webhook, process-email and
   renew-watches all spend it. These keep a discovery scan from competing
   with the mail the business runs on; raise them only out of hours. */
const CONCURRENCY = Number(flag("concurrency") ?? 4);
const PACE_MS = Number(flag("pace") ?? 120);

if (!MAILBOX) {
  console.error("Usage: scan-gmail.ts <mailbox@cotonex.com> [--after=YYYY-MM-DD] [--store]");
  process.exit(1);
}

const CACHE_DIR = ".scan-cache";
const CACHE = `${CACHE_DIR}/${MAILBOX.replace(/[^a-z0-9]/gi, "_")}.json`;

/* --------------------------------------------------------------- call -- */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/* The function's reply is JSON whose shape depends on the mode asked for, and
   every caller narrows it for itself. A recursive function needs its return
   type written out, so this is the one place `any` is the honest type. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(body: Record<string, unknown>, attempt = 0): Promise<any> {
  let res: Response;
  let text: string;

  /* The connection itself, not just the status code.
   *
   * Each of these calls holds a TLS connection open for ninety-five seconds
   * and a full mailbox needs hundreds of them, so a reset connection is an
   * ordinary event over an ordinary internet link rather than an edge case.
   * Unhandled it throws straight past the status-code retry below and ends a
   * scan that is hours in, which is exactly what happened at 30,682 messages.
   * The cursor is cached, so retrying re-reads nothing. */
  try {
    res = await fetch(FUNCTION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-scan-secret": SCAN_SECRET },
      body: JSON.stringify({
        mailbox: MAILBOX,
        concurrency: CONCURRENCY,
        paceMs: PACE_MS,
        includeInactive: INCLUDE_INACTIVE,
        ...body,
      }),
    });
    text = await res.text();
  } catch (cause) {
    const reason = (cause as Error & { cause?: Error }).cause?.message
      ?? (cause as Error).message;
    /* Patient out of all proportion to a normal request, because the two
       failures that have actually happened were a reset connection and then
       nine minutes of dead DNS - a home link going down, not the server
       refusing us. A full mailbox is a job measured in hours, every page
       read so far is on disk, and so waiting out an outage costs nothing
       while giving up costs the run. Sixty attempts at up to two minutes is
       about two hours of patience, and the counter resets on every call that
       succeeds, so a second outage later gets the same budget again. */
    if (attempt < 60) {
      const wait = Math.min(15_000 * (attempt + 1), 120_000);
      process.stdout.write(
        `
  No connection (${reason}) - waiting ${wait / 1000}s ` +
          `(attempt ${attempt + 1}/60)
`,
      );
      await sleep(wait);
      return call(body, attempt + 1);
    }
    throw new Error(
      `The network has been down for about two hours (${reason}). ` +
        `Progress is cached - re-run the same command to carry on.`,
      { cause },
    );
  }

  if (!res.ok) {
    /* The function already backs off inside a single invocation. A 502 here
       means it ran out of patience, which is the quota being genuinely busy
       — most likely the ERP's own ingestion. Waiting a minute and trying
       again is right; hammering it is not. */
    if ([502, 503, 504].includes(res.status) && attempt < 5) {
      const wait = 30_000 * (attempt + 1);
      process.stdout.write(`\n  Gmail is busy — waiting ${wait / 1000}s (attempt ${attempt + 1}/5)\n`);
      await sleep(wait);
      return call(body, attempt + 1);
    }

    let hint = text.slice(0, 300);
    if (res.status === 401) {
      hint = text.includes("NO_AUTH_HEADER")
        ? "the function still has JWT verification switched on"
        : "the function's MARKETING_SCAN_SECRET does not match secrets/marketing-scan-secret";
    }
    if (res.status === 404) hint = "marketing-mailbox-scan is not deployed on the ERP project yet";
    throw new Error(`Function call failed (${res.status}): ${hint}`);
  }

  return JSON.parse(text);
}

/* ------------------------------------------------------------- phase 1 -- */
/* Headers for every message in range. Metadata only: enough to find each
   distinct correspondent and see whether we ever wrote back, at a fraction
   of the quota that fetching bodies would cost. */

type Head = {
  id: string;
  threadId: string;
  labels: string[];
  at: string | null;
  from: string;
  to: string;
  cc: string;
  subject: string;
  unsubscribe: boolean;
  precedence: string;
  autoSubmitted: string;
  returnPath: string;
  snippet: string;
};

/* Bodies are cached beside the headers because re-scoring is a thing that
   actually happens - a scoring rule changes, or the model is asked something
   it was not asked before - and without them every re-score spends Gmail
   quota again on text we already have, competing with the ingestion the
   business runs on. Keyed by message id, so a body outlives the grouping
   decisions that chose it. */
type Cache = {
  heads: Head[];
  bodies?: Record<string, string>;
  nextPageToken: string | null;
  done: boolean;
};

let cache: Cache = { heads: [], bodies: {}, nextPageToken: null, done: false };
if (!FRESH && existsSync(CACHE)) {
  cache = JSON.parse(readFileSync(CACHE, "utf8")) as Cache;
  /* An older cache has no bodies key at all. */
  cache.bodies ??= {};
  console.log(
    `Resuming: ${cache.heads.length.toLocaleString()} messages already read` +
      `, ${Object.keys(cache.bodies).length.toLocaleString()} bodies cached.`,
  );
}

const saveCache = () => {
  if (!existsSync(CACHE_DIR)) mkdirSync(CACHE_DIR);
  writeFileSync(CACHE, JSON.stringify(cache));
};

console.log(`Mailbox : ${MAILBOX}`);
console.log(`Range   : after ${AFTER}\n`);

/* A page the function could not finish is handed back under its own cursor
   and read again, so the same message can arrive twice. Deduping here is
   what makes that retry free. */
const seen = new Set(cache.heads.map((head) => head.id));

let pages = 0;
let stalled = 0;
while (!cache.done && pages < MAX_PAGES) {
  const before = seen.size;

  const batch = await call({
    mode: "headers",
    query: `after:${AFTER.replace(/-/g, "/")}`,
    pageToken: cache.nextPageToken ?? undefined,
  });

  for (const head of batch.messages as Head[]) {
    if (seen.has(head.id)) continue;
    seen.add(head.id);
    cache.heads.push(head);
  }

  cache.nextPageToken = batch.nextPageToken;
  cache.done = !batch.nextPageToken;
  pages++;
  saveCache();

  /* A cursor that keeps coming back with nothing new means the pace is too
     slow to finish even one page inside the budget. Looping on that forever
     would burn quota to no purpose. */
  if (seen.size === before && !cache.done) {
    if (++stalled >= 3) {
      console.log(
        `\n\nStuck: three passes added no new messages.` +
          `\nThe page is too big to finish in one invocation at this pace.` +
          `\nTry --pace=60 or --concurrency=8, or rerun out of hours.`,
      );
      break;
    }
  } else {
    stalled = 0;
  }

  process.stdout.write(
    `\r  read ${cache.heads.length.toLocaleString()} messages` +
      ` (${(batch.elapsedMs / 1000).toFixed(0)}s this call)`,
  );
}
console.log(cache.done ? "\n  complete.\n" : `\n  stopped early — rerun to continue.\n`);

/* ------------------------------------------------------------- phase 2 -- */
/* Group by counterparty. Gmail's SENT label is what distinguishes a reply we
   wrote from an enquiry we received, which is the single strongest signal in
   the scoring: a conversation that went both ways is a real one. */

const addressOf = (header: string) =>
  (/<([^>]+)>/.exec(header || "")?.[1] || header || "").trim().toLowerCase();

const nameOf = (header: string) => {
  const named = /^\s*"?([^"<]+?)"?\s*</.exec(header || "");
  return named ? named[1].trim() : "";
};

const addressesIn = (header: string) =>
  (header || "")
    .split(",")
    .map(addressOf)
    .filter((email) => email.includes("@"));

const OWN = /@cotonex\.com$/i;

/* `wrote` is the ids of the messages this person actually authored, which is
   not the same as the messages they appear on. The distinction matters twice
   over: a signature must only ever be read from their own message, and an
   exclusion rule about a sender must not be applied to someone who was merely
   copied in. */
type Party = { heads: Head[]; names: Set<string>; wrote: Set<string> };
const byParty = new Map<string, Party>();

const attach = (email: string, head: Head, name: string, authored = false) => {
  if (!email || OWN.test(email)) return;
  let party = byParty.get(email);
  if (!party) byParty.set(email, (party = { heads: [], names: new Set(), wrote: new Set() }));
  /* One message can name the same person twice - To and Cc both, or twice in
     one header - and counting it twice would inflate their mail count. */
  if (!party.heads.length || party.heads[party.heads.length - 1] !== head) party.heads.push(head);
  if (authored) party.wrote.add(head.id);
  if (name) party.names.add(name);
};

for (const head of cache.heads) {
  const sent = head.labels.includes("SENT");
  if (sent) {
    /* An outbound message belongs to everyone it was addressed to. */
    for (const email of [...addressesIn(head.to), ...addressesIn(head.cc)]) attach(email, head, "");
  } else {
    attach(addressOf(head.from), head, nameOf(head.from), true);
    /* And so does an inbound one. Reading only the From here lost 18,877
       people from this mailbox alone - every colleague a buyer ever copied on
       an enquiry - because the mailbox receives forty messages for each one it
       sends, so nearly all of its correspondence arrives rather than leaves.
       They are weaker candidates, judged below on what evidence they have,
       but a weak candidate is something to judge and not something to drop. */
    for (const email of [...addressesIn(head.to), ...addressesIn(head.cc)]) attach(email, head, "");
  }
}

console.log(`Correspondents : ${byParty.size.toLocaleString()}`);

/* ------------------------------------------------------------- phase 3 -- */
/* Bodies, for the newest few messages each correspondent actually sent.
   Signatures sit at the bottom of a message and barely change, so two per
   person is plenty — and it turns a body fetch per message into a body fetch
   per person, which is the difference between hours and minutes. */

const wantBodies: string[] = [];
const bodyOwner = new Map<string, string>();

for (const [email, party] of byParty) {
  const theirs = party.heads
    .filter((head) => party.wrote.has(head.id))
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))
    .slice(0, BODIES_PER_SENDER);
  for (const head of theirs) {
    wantBodies.push(head.id);
    bodyOwner.set(head.id, email);
  }
}

console.log(`Bodies to fetch: ${wantBodies.length.toLocaleString()}\n`);

const bodies = new Map<string, string>(Object.entries(cache.bodies ?? {}));

/* Only the ones we do not already hold. */
let pending = wantBodies.filter((id) => !bodies.has(id));
console.log(
  `  ${(wantBodies.length - pending.length).toLocaleString()} already cached, ` +
    `fetching ${pending.length.toLocaleString()}.`,
);

while (pending.length) {
  const batch = await call({ mode: "bodies", ids: pending.slice(0, 4000) });
  for (const message of batch.messages as { id: string; body?: string }[]) {
    if (message.body) {
      bodies.set(message.id, message.body);
      cache.bodies![message.id] = message.body;
    }
  }
  const remaining = batch.remaining as string[];
  pending = [...remaining, ...pending.slice(4000)];
  /* Saved as they arrive, so an interrupted body fetch is not re-paid for. */
  saveCache();
  process.stdout.write(`\r  fetched ${bodies.size.toLocaleString()}/${wantBodies.length.toLocaleString()}`);
}
console.log("\n");

/* ------------------------------------------------------------- phase 4 -- */
/* Scoring, with exactly the rules scan-erp.ts uses. Same thresholds, same
   lexicon, same exclusions — so a sender found by both routes gets the same
   verdict and the two scans can be compared. */

/* Exclusions that are statements about whoever sent a message. The rest
   (a vendor domain, an internal-only thread) describe the address itself and
   hold however the address turned up. */
const SENDER_REASONS = new Set([
  "automated_sender",
  "bulk_mail",
  "auto_reply",
  "marketing_platform",
  "calendar_invite",
  "free_provider_one_shot",
]);

const context = makeContext([MAILBOX.toLowerCase()]);

const unquote = (text: string) =>
  text.split(/\r?\n/).filter((line) => !/^\s*>/.test(line)).join("\n");

const results = [];

for (const [email, party] of byParty) {
  party.heads.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));

  const messages: ParsedMessage[] = party.heads.map((head) => {
    const sent = head.labels.includes("SENT");
    return {
      id: head.id,
      from: sent
        ? { email: MAILBOX.toLowerCase(), name: "" }
        : { email: addressOf(head.from), name: nameOf(head.from) },
      to: sent
        ? addressesIn(head.to).map((address) => ({ email: address, name: "" }))
        : [{ email: MAILBOX.toLowerCase(), name: "" }],
      cc: addressesIn(head.cc).map((address) => ({ email: address, name: "" })),
      subject: head.subject ?? "",
      body: unquote(bodies.get(head.id) ?? head.snippet ?? ""),
      date: head.at ?? new Date(0).toISOString(),
      /* The robot headers, passed through so the exclusion layer can see
         them. Without these a newsletter scores like a correspondent. */
      headers: {
        ...(head.unsubscribe ? { "list-unsubscribe": "1" } : {}),
        ...(head.precedence ? { precedence: head.precedence } : {}),
        ...(head.autoSubmitted ? { "auto-submitted": head.autoSubmitted } : {}),
        ...(head.returnPath ? { "return-path": head.returnPath } : {}),
      },
    };
  });

  const thread: ParsedThread = { id: email, messages };
  const classification = classifyThread(thread, context);

  /* Signature and country from THEIR messages only. Reading ours would stamp
     every buyer with Cotonex's own name, phone and country. */
  const theirBodies = party.heads
    .filter((head) => party.wrote.has(head.id))
    .map((head) => bodies.get(head.id))
    .filter(Boolean) as string[];

  const corpus = theirBodies.map(unquote).join("\n");
  const signature = theirBodies.length ? parseSignature(unquote(theirBodies[0])) : {};
  const country = detectCountry({
    email,
    phone: signature.phone ?? classification.extracted.phone,
    body: corpus,
  });

  /* Their own messages, not every message they appear on. */
  const inbound = party.heads.filter((head) => party.wrote.has(head.id));
  const copiedOnly = inbound.length === 0 && party.heads.some((head) => !head.labels.includes("SENT"));
  const last = party.heads[party.heads.length - 1];

  /* What the model will be shown. Their own subjects when they ever wrote to
     us; otherwise ours, labelled as ours — for the majority who only ever
     received mail, what we chose to send them is the only evidence there is,
     and "we sent them a bath towel quotation" is a real signal about who they
     are. Passing ours unlabelled would let the model read our words as
     theirs and describe Cotonex back to us. */
  const subjects = (inbound.length ? inbound : party.heads)
    .map((head) => head.subject ?? "")
    .filter(Boolean);

  const evidence = inbound.length
    ? corpus
    : `(They never replied. We wrote to them; our own subject lines are above.)`;

  /* The buying relationship, from every message this correspondent appears
     on rather than the two whose bodies were fetched. Subjects alone carry a
     great deal — "Purchase order 8841", "Sample dispatched", "Re: quotation" —
     and for the majority of senders, whose bodies were never fetched, the
     subject line is the whole of the evidence. Where a body is held it is
     used; where it is not, the snippet stands in. */
  const tradeMessages: TradeMessage[] = party.heads.map((head) => ({
    id: head.id,
    threadId: head.threadId,
    subject: head.subject ?? "",
    body: unquote(bodies.get(head.id) ?? head.snippet ?? ""),
    date: head.at ?? new Date(0).toISOString(),
    inbound: party.wrote.has(head.id),
  }));

  const trade = analyseTrade(tradeMessages, { email });

  /* Addresses this person also writes from, which §3 asks for. Only ones
     that look like the same human at the same company: a shared local part
     at a shared domain is a different contact, not an alias. */
  const localPart = email.split("@")[0];
  const otherEmails = [...party.names]
    .join(" ")
    .match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)
    ?.map((address) => address.toLowerCase())
    .filter((address) => address !== email && address.split("@")[0] === localPart) ?? [];

  results.push({
    email,
    mails: party.heads.length,
    /* Gmail has no "is this an enquiry" flag, so the nearest honest count is
       how many messages they actually sent us. */
    enquiries: inbound.length,
    lastSeen: (last.at ?? "").slice(0, 10) || null,
    verdict: classification.verdict,
    score: classification.score,
    /* Someone who only ever appeared in a Cc never sent us anything, so every
       sender-shaped exclusion the rules found describes whoever did send the
       message, not them. Applying it here would throw away a buyer's colleague
       because the buyer's mail server stamped the thread. They are left for
       the model to judge on their domain and the subjects instead. */
    excluded: copiedOnly && SENDER_REASONS.has(classification.excluded ?? "")
      ? undefined
      : classification.excluded,
    name: classification.extracted.name ?? signature.name ?? [...party.names][0],
    company: classification.extracted.company ?? signature.company,
    designation: classification.extracted.designation ?? signature.designation,
    phone: signature.phone ?? classification.extracted.phone,
    country: country.code,
    countryConfidence: country.confidence,
    countryClues: country.clues.map((clue) => clue.reason),
    countryConflict: country.conflict,
    signals: [
      ...classification.signals.filter((signal) => signal.points !== 0).slice(0, 6),
      ...(copiedOnly
        ? [{
            label: "Only ever copied in",
            points: 0,
            detail: "They never wrote to us and we never wrote to them directly - they were copied on someone else's thread.",
          }]
        : []),
    ],
    subjects,
    evidence,

    /* Everything the trade pass derived. Flattened onto the row because the
       store below writes one row per sender in one statement. */
    stage: trade.stage,
    stageTags: trade.tags,
    stageReason: trade.stageReason,
    firstContactAt: trade.firstContactAt,
    lastMessageAt: trade.lastMessageAt,
    lastReplyAt: trade.lastReplyAt,
    lastSubject: trade.lastSubject,
    threadCount: trade.threadCount,
    tradeSummary: trade.summary,
    website: signature.website,
    companyType: trade.companyType,
    companyTypeEvidence: trade.companyTypeEvidence,
    otherEmails,
    sharedAddress: trade.sharedAddress,
    productInterests: trade.productInterests,
    materials: trade.materials,
    certifications: trade.certifications,
    specifications: trade.specifications,
    samples: trade.samples,
    quotations: trade.quotations,
    orders: trade.orders,
    threads: trade.threads,
    nextAction: trade.nextAction,
    leadSource: trade.leadSource,
    leadSourceEvidence: trade.leadSourceEvidence,
    optedOut: trade.optedOut,
    optOutEvidence: trade.optOutEvidence,
    forwardedFrom: trade.forwarded,
  });
}

/* ------------------------------------------------------------ phase 4b -- */
/* Signatures that belong to somebody else.
 *
 * A forwarded trade enquiry carries the original sender's sign-off at the
 * bottom, and the parser reads the bottom of the message. So when an agent
 * circulates one enquiry to a hundred people, a hundred different addresses
 * come back carrying the same name and the same company. It showed up as 360
 * contacts called "Huda Enterprises", among them vedantenterprisesonline@
 * gmail.com, and 132 called "Rahul Kumar", among them mnselvakumar@gmail.com.
 *
 * The test is simple: a real signature belongs to one address. One that turns
 * up under several unrelated addresses is quoted text, not a signature. It is
 * kept for the address it plausibly belongs to - where the name shows through
 * in the email itself - and dropped for the rest, because no name at all is
 * better than another company's name on your contact. */

const SHARED_LIMIT = 3;

const owners = (pick: (row: (typeof results)[number]) => string | undefined) => {
  const map = new Map<string, Set<string>>();
  for (const row of results) {
    const value = pick(row)?.trim().toLowerCase();
    if (!value) continue;
    let set = map.get(value);
    if (!set) map.set(value, (set = new Set()));
    set.add(row.email);
  }
  return map;
};

const wordsIn = (value: string) => value.toLowerCase().match(/[a-z]{3,}/g) ?? [];

/* Does the address itself carry the name? "hudaenterprises381@gmail.com" does;
   "vedantenterprisesonline@gmail.com" does not. */
const belongsTo = (email: string, value: string) => {
  const flat = email.toLowerCase().replace(/[^a-z]/g, "");
  return wordsIn(value).some((word) => flat.includes(word));
};

const nameOwners = owners((row) => row.name);
const companyOwners = owners((row) => row.company);

let droppedNames = 0;
let droppedCompanies = 0;

for (const row of results) {
  const name = row.name?.trim().toLowerCase();
  if (name && (nameOwners.get(name)?.size ?? 0) > SHARED_LIMIT && !belongsTo(row.email, name)) {
    row.name = undefined;
    droppedNames += 1;
  }

  const company = row.company?.trim().toLowerCase();
  if (
    company &&
    (companyOwners.get(company)?.size ?? 0) > SHARED_LIMIT &&
    !belongsTo(row.email, company)
  ) {
    row.company = undefined;
    droppedCompanies += 1;
  }
}

console.log(
  `Borrowed signatures dropped: ${droppedNames.toLocaleString()} names, ` +
    `${droppedCompanies.toLocaleString()} companies.
`,
);

/* ------------------------------------------------------------- phase 5 -- */
/* The model, on everything the rules could not settle.
 *
 * Asked about two separate gaps: an undecided verdict, and a missing country.
 * An excluded row is not sent — a mailer-daemon or a helpdesk robot is not a
 * buyer because a model was asked nicely, and paying to be told so would be
 * most of the bill.
 */

if (GEMINI) {
  const needsHelp = results.filter(
    (row) => !row.excluded && (row.verdict === "review" || !row.country),
  );

  console.log(
    `
Asking Gemini about ${needsHelp.length.toLocaleString()} of ${results.length.toLocaleString()} ` +
      `(${results.filter((row) => row.excluded).length.toLocaleString()} excluded by rule, not sent)...`,
  );

  if (needsHelp.length) {
    const apiKey = readFileSync("secrets/gemini-api-key", "utf8").trim();
    const started = Date.now();

    const answers = await classifyMany(
      needsHelp,
      (row) => ({ email: row.email, subjects: row.subjects, body: row.evidence }),
      apiKey,
      {
        concurrency: GEMINI_CONCURRENCY,
        onProgress: (done) => {
          const rate = done / ((Date.now() - started) / 1000);
          const left = Math.round((needsHelp.length - done) / Math.max(rate, 0.01));
          process.stdout.write(
            `
  ${done.toLocaleString()}/${needsHelp.length.toLocaleString()}` +
              `  ${rate.toFixed(1)}/s  ~${Math.floor(left / 60)}m left   `,
          );
        },
      },
    );

    let settled = 0;
    let countries = 0;
    let failed = 0;

    for (const row of needsHelp) {
      const answer = answers.get(row);
      if (!answer) continue;

      if (answer.error) {
        failed += 1;
        row.signals = [...row.signals, { label: `Gemini failed: ${answer.error}`, points: 0 }];
        continue;
      }

      /* The model settles an undecided verdict and only an undecided one. A
         row the rules called a buyer stays a buyer: the rules read headers
         and counted real exchanges, which is evidence the model never sees. */
      if (row.verdict === "review" && answer.verdict !== "review") {
        row.verdict = answer.verdict;
        settled += 1;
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

      /* Worth no points, so the score stays the rules' own number while the
         reasoning is still on the screen beside it. */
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
      `
  settled ${settled.toLocaleString()} verdicts, ` +
        `found ${countries.toLocaleString()} countries, ${failed.toLocaleString()} calls failed`,
    );
  }
}

/* ------------------------------------------------------------- phase 6 -- */
/* Nothing is left for a person to decide.
 *
 * Whatever is still "review" here is a correspondent the rules could not read
 * and the model would not commit on — usually someone who never replied, so
 * there is no signature, no country and no sentence to judge. The choice is
 * which way to fail, and the instruction has been consistent: extra rows cost
 * a wasted email, a missed row costs a buyer. So these go in as buyers,
 * carrying a signal that says exactly why, which keeps the decision arguable
 * on the screen instead of hidden in this script.
 */

const unsettled = results.filter((row) => row.verdict === "review" && !row.excluded);

for (const row of unsettled) {
  row.verdict = "buyer";
  row.signals = [
    ...row.signals,
    {
      label: "Included although undecided",
      points: 0,
      detail: "Neither the rules nor the model could judge this one. Kept rather than dropped.",
    },
  ];
}

if (unsettled.length) {
  console.log(
    `
Still undecided after the model: ${unsettled.length.toLocaleString()} — ` +
      `kept as buyers rather than dropped.`,
  );
}

/* ------------------------------------------------------------- report -- */

const verdicts = { buyer: 0, review: 0, not_buyer: 0 } as Record<string, number>;
for (const row of results) verdicts[row.verdict] = (verdicts[row.verdict] ?? 0) + 1;

console.log(`Messages read  : ${cache.heads.length.toLocaleString()}`);
console.log(`Correspondents : ${results.length.toLocaleString()}`);
console.log(`  buyer        : ${verdicts.buyer ?? 0}`);
console.log(`  review       : ${verdicts.review ?? 0}`);
console.log(`  not a buyer  : ${verdicts.not_buyer ?? 0}`);
console.log(`With a country : ${results.filter((row) => row.country).length.toLocaleString()}`);
console.log(`With a name    : ${results.filter((row) => row.name).length.toLocaleString()}`);
console.log(`With a phone   : ${results.filter((row) => row.phone).length.toLocaleString()}`);

if (!STORE) {
  console.log(`\nNothing written — pass --store to save into discovered_senders.`);
  process.exit(0);
}

/* --------------------------------------------------------------- store -- */

const lit = (value: string | number | undefined | null) => {
  if (value === undefined || value === null || value === "") return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  return `'${String(value).replace(/'/g, "''")}'`;
};
const json = (value: unknown) => `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;

/* A text[] literal. Built through the same quote-doubling as everything else
   here, because a buyer's own words reach these columns — a company called
   "O'Brien & Sons" in a product-interest array would otherwise end the
   statement early. */
const arr = (values: readonly string[] | undefined) =>
  !values || values.length === 0
    ? `'{}'::text[]`
    : `array[${values.map((value) => lit(value)).join(",")}]::text[]`;

/* A nullable jsonb object: null stays null rather than becoming 'null'::jsonb,
   so "we never worked this out" and "we worked out that there is nothing"
   stay different answers in the database. */
const jsonOrNull = (value: unknown) =>
  value === undefined || value === null ? "NULL" : json(value);

const boolLit = (value: boolean | undefined) => (value ? "true" : "false");

const CHUNK = 100;
let written = 0;

/**
 * The columns written, in order. Named here rather than inline so the value
 * list below can be checked against it before anything is sent.
 *
 * Worth the ceremony: this insert now has forty-five columns, the values are
 * built positionally, and a single missing entry shifts everything after it
 * one place left. Postgres would accept most of that happily — a summary is
 * a text column and so is a stage — and the damage would show up weeks later
 * as a database full of plausible nonsense.
 */
const COLUMNS = [
  "email", "mails", "enquiries", "last_seen", "verdict", "score",
  "excluded_reason", "signals", "contact_name", "designation", "company",
  "phone", "country_code", "country_confidence", "country_clues",
  "country_conflict", "mailboxes",
  "stage", "stage_tags", "stage_reason",
  "first_contact_at", "last_message_at", "last_reply_at",
  "last_subject", "thread_count", "summary",
  "website", "company_type", "company_type_evidence",
  "other_emails", "shared_address",
  "product_interests", "materials", "certifications", "specifications",
  "samples", "quotations", "orders", "threads", "next_action",
  "lead_source", "lead_source_evidence",
  "opted_out", "opt_out_evidence", "forwarded_from",
] as const;

for (let index = 0; index < results.length; index += CHUNK) {
  const values = results
    .slice(index, index + CHUNK)
    .map((row) => {
      const cells = [
        lit(row.email), lit(row.mails), lit(row.enquiries), lit(row.lastSeen),
        lit(row.verdict), lit(row.score), lit(row.excluded), json(row.signals),
        lit(row.name), lit(row.designation), lit(row.company), lit(row.phone),
        lit(row.country), lit(row.countryConfidence), json(row.countryClues),
        lit(row.countryConflict),
        `array[${lit(MAILBOX.toLowerCase())}]::text[]`,

        /* The trade pass. Same order as the column list below; keep the two
           in step or Postgres will happily put a summary in a date column. */
        lit(row.stage), arr(row.stageTags), lit(row.stageReason),
        lit(row.firstContactAt), lit(row.lastMessageAt), lit(row.lastReplyAt),
        lit(row.lastSubject), lit(row.threadCount), lit(row.tradeSummary),
        lit(row.website), lit(row.companyType), lit(row.companyTypeEvidence),
        arr(row.otherEmails), boolLit(row.sharedAddress),
        arr(row.productInterests), arr(row.materials),
        arr(row.certifications), arr(row.specifications),
        json(row.samples), json(row.quotations), json(row.orders),
        json(row.threads), jsonOrNull(row.nextAction),
        lit(row.leadSource), lit(row.leadSourceEvidence),
        boolLit(row.optedOut), jsonOrNull(row.optOutEvidence),
        jsonOrNull(row.forwardedFrom),
      ];

      if (cells.length !== COLUMNS.length) {
        throw new Error(
          `Store would write ${cells.length} values into ${COLUMNS.length} columns. ` +
            `The value list and COLUMNS have drifted apart; fix them together.`,
        );
      }

      return `(${cells.join(",")})`;
    })
    .join(",\n    ");

  /* Upsert on email, and keep whichever side knows more. A Gmail scan has
     fuller signatures than the ERP scan, but an ERP-only sender must not be
     blanked by a Gmail run that never saw them — so coalesce rather than
     overwrite on the fields that get extracted. */
  const sql = `
    insert into discovered_senders (
      ${COLUMNS.join(", ")}
    ) values
      ${values}
    on conflict (email) do update set
      mails = greatest(discovered_senders.mails, excluded.mails),
      enquiries = greatest(discovered_senders.enquiries, excluded.enquiries),
      last_seen = greatest(discovered_senders.last_seen, excluded.last_seen),
      verdict = excluded.verdict,
      score = greatest(discovered_senders.score, excluded.score),
      excluded_reason = excluded.excluded_reason,
      signals = excluded.signals,
      contact_name = coalesce(excluded.contact_name, discovered_senders.contact_name),
      designation = coalesce(excluded.designation, discovered_senders.designation),
      company = coalesce(excluded.company, discovered_senders.company),
      phone = coalesce(excluded.phone, discovered_senders.phone),
      country_code = coalesce(excluded.country_code, discovered_senders.country_code),
      country_confidence = excluded.country_confidence,
      country_clues = excluded.country_clues,
      country_conflict = excluded.country_conflict,
      /* Added to, never replaced. A buyer who writes to two of our people
         belongs in both mailboxes, and overwriting would make the second
         scan erase the first one's finding. */
      mailboxes = (
        select array_agg(distinct m)
        from unnest(discovered_senders.mailboxes || excluded.mailboxes) as m
      ),

      /* The trade pass overwrites rather than coalescing, and the difference
         from the signature fields above is deliberate. A signature is a fact
         one message happened to carry, so the run that found it knows more
         than the run that did not. A stage is a reading of the whole
         correspondence as this scan saw it: keeping an older "sample sent"
         because the newer pass said "order received" would pin the buyer to
         a stage they left. The history is not lost — it is in stage_tags. */
      stage = excluded.stage,
      stage_tags = excluded.stage_tags,
      stage_reason = excluded.stage_reason,
      first_contact_at = least(
        discovered_senders.first_contact_at, excluded.first_contact_at
      ),
      last_message_at = greatest(
        discovered_senders.last_message_at, excluded.last_message_at
      ),
      last_reply_at = greatest(
        discovered_senders.last_reply_at, excluded.last_reply_at
      ),
      last_subject = coalesce(excluded.last_subject, discovered_senders.last_subject),
      thread_count = greatest(discovered_senders.thread_count, excluded.thread_count),
      summary = coalesce(excluded.summary, discovered_senders.summary),
      website = coalesce(excluded.website, discovered_senders.website),
      company_type = coalesce(excluded.company_type, discovered_senders.company_type),
      company_type_evidence = coalesce(
        excluded.company_type_evidence, discovered_senders.company_type_evidence
      ),
      other_emails = (
        select coalesce(array_agg(distinct e), '{}')
        from unnest(discovered_senders.other_emails || excluded.other_emails) as e
      ),
      shared_address = excluded.shared_address,

      /* Interests accumulate across mailboxes. A buyer who discussed towels
         with one merchandiser and bed linen with another is interested in
         both, and whichever mailbox is scanned second must not erase the
         first one's finding. */
      product_interests = (
        select coalesce(array_agg(distinct i), '{}')
        from unnest(discovered_senders.product_interests || excluded.product_interests) as i
      ),
      materials = (
        select coalesce(array_agg(distinct m2), '{}')
        from unnest(discovered_senders.materials || excluded.materials) as m2
      ),
      certifications = (
        select coalesce(array_agg(distinct c), '{}')
        from unnest(discovered_senders.certifications || excluded.certifications) as c
      ),
      specifications = (
        select coalesce(array_agg(distinct s), '{}')
        from unnest(discovered_senders.specifications || excluded.specifications) as s
      ),

      /* Activity is replaced by the richer read, not merged: merging two
         jsonb arrays of events with no stable key duplicates every sample
         each time a mailbox is rescanned. */
      samples = case
        when jsonb_array_length(excluded.samples) >= jsonb_array_length(discovered_senders.samples)
        then excluded.samples else discovered_senders.samples end,
      quotations = case
        when jsonb_array_length(excluded.quotations) >= jsonb_array_length(discovered_senders.quotations)
        then excluded.quotations else discovered_senders.quotations end,
      orders = case
        when jsonb_array_length(excluded.orders) >= jsonb_array_length(discovered_senders.orders)
        then excluded.orders else discovered_senders.orders end,
      threads = case
        when jsonb_array_length(excluded.threads) >= jsonb_array_length(discovered_senders.threads)
        then excluded.threads else discovered_senders.threads end,
      next_action = coalesce(excluded.next_action, discovered_senders.next_action),

      lead_source = coalesce(excluded.lead_source, discovered_senders.lead_source),
      lead_source_evidence = coalesce(
        excluded.lead_source_evidence, discovered_senders.lead_source_evidence
      ),

      /* An opt-out is one-way. Once someone has asked us to stop, a later
         scan of a mailbox that never saw them say it must not clear the
         flag — that is the one field here where being wrong means mailing
         somebody who told us not to. */
      opted_out = discovered_senders.opted_out or excluded.opted_out,
      opt_out_evidence = coalesce(
        discovered_senders.opt_out_evidence, excluded.opt_out_evidence
      ),
      forwarded_from = coalesce(excluded.forwarded_from, discovered_senders.forwarded_from),

      scanned_at = now()
  `;

  const res = await fetch(`https://api.supabase.com/v1/projects/${MARKETING_REF}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${MARKETING_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: sql }),
  });
  if (!res.ok) throw new Error(`Store failed at row ${index}: ${(await res.text()).slice(0, 400)}`);

  written += Math.min(CHUNK, results.length - index);
  process.stdout.write(`\r  stored ${written}/${results.length}`);
}

console.log(`\n\nStored ${written} rows. Run promote.ts next.`);
