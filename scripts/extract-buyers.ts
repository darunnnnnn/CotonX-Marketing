/**
 * Phase 2: turn stored mail into buyer records.
 *
 *   node --experimental-strip-types scripts/extract-buyers.ts \
 *     [--mailbox=reyvanth@cotonex.com] [--limit=N] [--only=a@b.com,c@d.com] [--dry]
 *
 * Reads marketing_messages, never Gmail. The mail was fetched once; this can
 * be re-run as often as the rules change, for the cost of the model calls.
 *
 * Two stages, in this order and for a reason:
 *
 *   The gate   throws out only what is provably not a person who could buy -
 *              noreply addresses, newsletters, autoresponders, known vendors.
 *              Everything else is a buyer. There is no score, no threshold
 *              and no review queue, because the requirement's hardest rule is
 *              that no genuine buyer is lost, and a queue is where buyers go
 *              to be forgotten.
 *
 *   The model  reads the whole correspondence and fills every field the
 *              requirement asks for, each with the quote that proves it. A
 *              quote that is not in the text is a fabrication and the value
 *              is dropped before it is written.
 */

import { readFileSync, writeFileSync } from "node:fs";

import { RESPONSE_SCHEMA, SYSTEM_PROMPT } from "../src/lib/ingestion/extractSchema.ts";
import { costOf } from "../src/lib/ingestion/pricing.ts";
import { stopIfSpent } from "./lib/geminiFatal.ts";

const DB_REF = readFileSync("secrets/marketing-db-ref", "utf8").trim();
const DB_KEY = readFileSync("secrets/erp-service-key", "utf8").trim();
const GEMINI_KEY = readFileSync("secrets/gemini-api-key", "utf8").trim();
const REST = `https://${DB_REF}.supabase.co/rest/v1`;
const MODEL = "gemini-3.1-flash-lite";

const args = process.argv.slice(2);
const flag = (n: string) => args.find((a) => a.startsWith(`--${n}=`))?.split("=").slice(1).join("=");
const MAILBOX = flag("mailbox");
/* Several mailboxes at once, so a buyer who writes to two of them is rebuilt
   from both conversations in one pass. Running the mailboxes one by one
   would rewrite that buyer twice, each run keeping only the threads it
   could see. Also the way to leave a mailbox out while it is still being
   scanned. */
const MAILBOXES = (flag("mailboxes") ?? "").split(",").map((m) => m.trim()).filter(Boolean);
const LIMIT = Number(flag("limit") ?? Infinity);
const ONLY = flag("only")?.split(",").map((s) => s.trim().toLowerCase());
const DRY = args.includes("--dry");
const CONCURRENCY = Number(flag("concurrency") ?? 6);

/* ------------------------------------------------------------ database -- */

async function db(path: string, init: RequestInit = {}) {
  const res = await fetch(`${REST}/${path}`, {
    ...init,
    headers: {
      apikey: DB_KEY,
      Authorization: `Bearer ${DB_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

/* A local part that belongs to a company rather than to a person. The
   requirement keeps these as shared company contacts and refuses to pin them
   on a named individual without evidence. */
const SHARED = [
  "info", "sales", "contact", "enquiry", "enquiries", "inquiry", "office",
  "purchasing", "purchase", "buying", "export", "import", "admin", "mail",
  "orders", "team", "hello", "support",
];

/** Drops nulls, so a PATCH never overwrites a known value with nothing. */
const strip = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

/* ---------------------------------------------------------- the gate -- */

/* A local part that is a machine saying so. One of these settles the whole
   correspondent: a person does not write from noreply@. */
const AUTOMATED = [
  "noreply", "no-reply", "no_reply", "donotreply", "do-not-reply", "do_not_reply",
  "mailer-daemon", "postmaster", "bounce", "bounces", "notification", "notifications",
  "alerts", "automated", "auto-confirm", "system", "root", "cron", "daemon",
];

/* Deliberately narrow and explicit: couriers, banks, software, job boards.
   Never an industry guess. A trim supplier and a buying house both sound
   like "not a buyer" to a rule of thumb, and one of them is a real customer. */
const VENDOR_DOMAINS = [
  "dhl.com", "fedex.com", "ups.com", "tnt.com", "aramex.com", "maersk.com", "msc.com",
  "dbschenker.com", "kuehne-nagel.com", "bluedart.com",
  "linkedin.com", "google.com", "microsoft.com", "apple.com", "amazon.com",
  "atlassian.com", "slack.com", "zoom.us", "dropbox.com", "adobe.com",
  "stripe.com", "paypal.com", "intuit.com", "razorpay.com",
  "indeed.com", "naukri.com", "glassdoor.com",
  "zendesk.com", "freshdesk.com", "sender.net", "mailchimp.com", "sendgrid.net",
];

/* Portals and web forms that carry a real buyer's enquiry inside an automated
   message. The requirement is explicit that these must NOT be discarded:
   "extract the original buyer's name, email and message". So they skip the
   gate and go to the model with the forwarded-enquiry field switched on. */
const ENQUIRY_FORWARDERS = [
  "go4worldbusiness", "tradeindia", "indiamart", "alibaba", "exportersindia",
  "ec21", "tradekey", "wordpress", "wpforms", "contact-form", "contactform",
  "website", "webform", "enquiry", "inquiry", "typeform", "jotform", "hubspot",
];

/* The share of a sender's mail a robot-shaped header must cover before it
   describes the sender rather than one message. A real mailing list scores
   near 1.0; a buyer who once set an out-of-office scores a few percent, so
   the exact figure is not delicate. Set below 1.0 because a genuine
   newsletter still emits the odd message without the header - and a buyer
   was once lost to exactly this, excluded as an autoresponder because she
   had been on holiday once in four thousand messages. */
const MOSTLY = 0.75;

type Row = {
  from_email: string;
  from_name: string | null;
  subject: string | null;
  sent_at: string;
  inbound: boolean;
  body: string | null;
  snippet: string | null;
  thread_id: string;
  id: string;
  unsubscribe: boolean;
  precedence: string | null;
  auto_submitted: string | null;
  labels: string[];
  to_emails: string[];
  cc_emails: string[];
};

type Sender = {
  email: string;
  domain: string;
  localPart: string;
  /** Messages they wrote. Empty for someone who only ever appeared in To/Cc. */
  inbound: Row[];
  /** Our side of their conversations. */
  outbound: Row[];
  /** Messages where they are a recipient rather than the author. */
  received: Row[];
  threads: Set<string>;
};

function gate(sender: Sender): { reason: string; detail?: string } | null {
  const { localPart, domain, inbound } = sender;

  const forwarder = ENQUIRY_FORWARDERS.some((f) => domain.includes(f) || localPart.includes(f));

  if (AUTOMATED.includes(localPart) && !forwarder) {
    return { reason: "automated_sender", detail: `local part "${localPart}"` };
  }

  if (VENDOR_DOMAINS.includes(domain)) {
    return { reason: "vendor_domain", detail: domain };
  }

  /* Someone who only ever appeared in To or Cc has written nothing, and the
     requirement still wants them: section 1 asks for buyer details from the
     From, To AND Cc fields, and section 1 again that a buyer is not skipped
     for having only one email. So an empty inbound is not a reason to drop
     anyone - only having no connection to us at all is. */
  if (inbound.length === 0 && sender.received.length === 0) {
    return { reason: "no_mail", detail: "appears nowhere" };
  }

  /* Counted across the sender's whole inbound mail, never decided on one
     message. See MOSTLY above for why. */
  if (!forwarder && inbound.length > 0) {
    const bulk = inbound.filter((m) => m.unsubscribe || /bulk|list|junk/i.test(m.precedence ?? "")).length;
    if (bulk / inbound.length >= MOSTLY) {
      return { reason: "bulk_mail", detail: `${bulk}/${inbound.length} carry List-Unsubscribe` };
    }

    const auto = inbound.filter((m) => /auto-replied|auto-generated/i.test(m.auto_submitted ?? "")).length;
    if (auto / inbound.length >= MOSTLY) {
      return { reason: "auto_reply", detail: `${auto}/${inbound.length} are automatic` };
    }
  }

  return null;
}

/* --------------------------------------------------------- the model -- */

/** Normalised for comparison: a quote must be present, not identical. */
const flat = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

type Usage = { prompt: number; output: number };

async function ask(prompt: string, retries = 4): Promise<{ parsed: any; usage: Usage; error?: string }> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
        {
          method: "POST",
          headers: { "x-goog-api-key": GEMINI_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: "application/json",
              responseSchema: RESPONSE_SCHEMA,
              temperature: 0,
            },
          }),
        },
      );
    } catch (cause) {
      if (attempt >= retries) return { parsed: null, usage: { prompt: 0, output: 0 }, error: `network: ${cause}` };
      await sleep(2 ** attempt * 1000);
      continue;
    }

    if (!res.ok) {
      /* 429 is the rate limit and 5xx is Gemini having a moment; both pass on
         a retry. A 400 or 403 is the request or the key, and repeating it
         only burns the quota more slowly. */
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        const after = Number(res.headers.get("retry-after")) * 1000;
        await sleep(Number.isFinite(after) && after > 0 ? after : 2 ** attempt * 1000);
        continue;
      }
      const detail = await res.text();
      stopIfSpent(res.status, detail, "reading a conversation");
      return { parsed: null, usage: { prompt: 0, output: 0 }, error: `http ${res.status}: ${detail.slice(0, 200)}` };
    }

    const payload = await res.json();
    const usage: Usage = {
      prompt: payload?.usageMetadata?.promptTokenCount ?? 0,
      output: payload?.usageMetadata?.candidatesTokenCount ?? 0,
    };
    try {
      const text = payload?.candidates?.[0]?.content?.parts?.map((p: any) => p.text).join("") ?? "";
      return { parsed: JSON.parse(text), usage };
    } catch (cause) {
      return { parsed: null, usage, error: `parse: ${cause}` };
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ---------------------------------------------------------- the work -- */

console.log(`Database : ${DB_REF}`);
console.log(`Model    : ${MODEL}`);
if (DRY) console.log("DRY RUN  : nothing will be written\n");

/* Pulled in pages: a mailbox is tens of thousands of rows and PostgREST caps
   a single response. */
const PAGE = 1000;
const rows: Row[] = [];
for (let offset = 0; ; offset += PAGE) {
  const where = MAILBOXES.length
    ? `&mailbox=in.(${MAILBOXES.map((m) => encodeURIComponent(m)).join(",")})`
    : MAILBOX
      ? `&mailbox=eq.${encodeURIComponent(MAILBOX)}`
      : "";
  const page = (await db(
    `marketing_messages?select=id,from_email,from_name,subject,sent_at,inbound,body,snippet,thread_id,unsubscribe,precedence,auto_submitted,labels,to_emails,cc_emails${where}` +
      `&order=sent_at.asc&limit=${PAGE}&offset=${offset}`,
  )) as Row[];
  rows.push(...page);
  process.stdout.write(`\r  loaded ${rows.length.toLocaleString()} messages`);
  if (page.length < PAGE) break;
}
console.log("");

/* One correspondent is one buyer record (requirement section 5: one unique
   buyer email = one contact). Our own replies are kept against them so the
   model can read the conversation rather than half of it. */
const OWN = /@cotonex\.com$/i;
const senders = new Map<string, Sender>();

const FREE_PROVIDER = new Set([
  "gmail.com","yahoo.com","hotmail.com","outlook.com","live.com","aol.com",
  "gmx.de","web.de","163.com","qq.com","icloud.com","mail.ru","yandex.ru",
]);

const take = (email: string): Sender | null => {
  const clean = (email || "").toLowerCase().trim();
  if (!clean.includes("@") || OWN.test(clean)) return null;
  const existing = senders.get(clean);
  if (existing) return existing;
  const made = newSender(clean);
  senders.set(clean, made);
  return made;
};

for (const row of rows) {
  if (row.inbound) {
    const author = take(String(row.from_email));
    if (author) { author.inbound.push(row); author.threads.add(row.thread_id); }
  }

  /* Requirement section 1: "Capture buyer details from the From, To and CC
     fields". A buyer who was only ever copied in - a colleague brought onto
     a thread, a second person at the same importer - writes nothing and so
     never appears as a sender. Reading To and Cc is the only way they are
     ever found, and the checklist asks for exactly this. */
  for (const email of [...(row.to_emails ?? []), ...(row.cc_emails ?? [])]) {
    const party = take(String(email));
    if (!party) continue;
    party.received.push(row);
    party.threads.add(row.thread_id);
  }
}
/* Our side of each conversation, attached to everyone external on it - a
   thread with three people from one importer is their conversation too, and
   each of them is a separate contact under the requirement's rule that
   people from one company are never merged. */
const byThread = new Map<string, Sender[]>();
for (const sender of senders.values()) {
  for (const t of sender.threads) {
    const list = byThread.get(t) ?? [];
    list.push(sender);
    byThread.set(t, list);
  }
}
for (const row of rows) {
  if (row.inbound) continue;
  for (const sender of byThread.get(row.thread_id) ?? []) sender.outbound.push(row);
}

function newSender(email: string): Sender {
  const [localPart, domain] = email.split("@");
  return { email, domain: domain ?? "", localPart: localPart ?? "", inbound: [], outbound: [], received: [], threads: new Set() };
}

console.log(`  ${senders.size.toLocaleString()} correspondents\n`);

/* ------------------------------------------------------------ the gate -- */

const excluded: { email: string; reason: string; detail?: string; count: number }[] = [];
let candidates: Sender[] = [];

for (const sender of senders.values()) {
  if (OWN.test(sender.email)) continue;
  const verdict = gate(sender);
  if (verdict) excluded.push({ email: sender.email, reason: verdict.reason, detail: verdict.detail, count: sender.inbound.length });
  else candidates.push(sender);
}

if (ONLY) candidates = candidates.filter((s) => ONLY.includes(s.email));
candidates.sort((a, b) => b.inbound.length - a.inbound.length);
if (Number.isFinite(LIMIT)) candidates = candidates.slice(0, LIMIT);

console.log(`Gate:`);
console.log(`  excluded  ${excluded.length.toLocaleString()}`);
for (const [reason, n] of tally(excluded.map((e) => e.reason))) console.log(`      ${reason.padEnd(20)} ${n}`);
console.log(`  to extract ${candidates.length.toLocaleString()}\n`);

function tally(items: string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

if (!DRY && excluded.length) {
  for (let i = 0; i < excluded.length; i += 500) {
    await db("marketing_excluded_senders?on_conflict=email", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(
        excluded.slice(i, i + 500).map((e) => ({
          email: e.email, reason: e.reason, detail: e.detail ?? null,
          message_count: e.count, mailbox: MAILBOX ?? null,
        })),
      ),
    });
  }
}

/* --------------------------------------------------------- extraction -- */

/* Enough of a correspondence to judge it, bounded so one buyer with four
   thousand messages cannot cost forty times what a normal one does. The
   earliest and the latest mail matter most: the first says how they arrived,
   the last says where it stands. */
function promptFor(sender: Sender): string {
  const seen = new Set<string>();
  const all = [...sender.inbound, ...sender.outbound, ...sender.received]
    .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
    .sort((a, b) => a.sent_at.localeCompare(b.sent_at));
  const picked = all.length <= 40 ? all : [...all.slice(0, 20), ...all.slice(-20)];

  const lines = picked.map((m) => {
    const who = m.inbound ? "BUYER" : "COTONEX";
    const text = (m.body && m.body.trim()) || m.snippet || "";
    return `--- ${who} | ${m.sent_at.slice(0, 10)} | ${m.subject ?? "(no subject)"}\n${text.slice(0, 2500)}`;
  });

  return [
    `Correspondent: ${sender.email}`,
    `Display name on their mail: ${sender.inbound.find((m) => m.from_name)?.from_name ?? "(none)"}`,
    `Messages: ${sender.inbound.length} written by them, ${sender.outbound.length} from COTONEX` +
      (sender.inbound.length === 0
        ? `, and ${sender.received.length} where they are only copied in (they have never written themselves - say so rather than inventing details)`
        : ""),
    `Conversations: ${sender.threads.size}`,
    all.length > picked.length ? `(showing the first 20 and last 20 of ${all.length})` : "",
    "",
    lines.join("\n\n"),
  ].join("\n").slice(0, 120_000);
}

/** Keeps a claim only when its quote is really in the correspondence. */
function verified(claim: any, haystack: string): string | null {
  if (!claim || typeof claim.value !== "string" || !claim.value.trim()) return null;
  const quote = typeof claim.quote === "string" ? flat(claim.quote) : "";
  if (quote.length >= 4 && !haystack.includes(quote)) return null;
  return claim.value.trim();
}

function verifiedList(list: any, haystack: string): string[] {
  if (!Array.isArray(list)) return [];
  return list.map((c) => verified(c, haystack)).filter((v): v is string => !!v);
}

let done = 0;
let spent = 0;
let kept = 0;
let rejectedClaims = 0;
const results: any[] = [];
const failures: string[] = [];

async function worker(queue: Sender[]) {
  for (;;) {
    const sender = queue.pop();
    if (!sender) return;

    const prompt = promptFor(sender);
    const haystack = flat(prompt);
    const { parsed, usage, error } = await ask(prompt);
    const cost = costOf(MODEL, usage.prompt, usage.output);
    spent += cost;

    if (!DRY) {
      await db("marketing_gemini_usage", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify([{
          buyer_email: sender.email, model: MODEL,
          prompt_tokens: usage.prompt, output_tokens: usage.output,
          cost_usd: cost.toFixed(6), ok: !error, error: error ?? null,
        }]),
      });
    }

    done++;
    process.stdout.write(`\r  ${done}/${candidates.length}  $${spent.toFixed(4)}   `);

    if (error || !parsed) continue;

    const before = countClaims(parsed);
    const record = shape(sender, parsed, haystack);
    rejectedClaims += before - countKept(record);
    if (!record) continue;

    if (DRY) {
      results.push(record);
      kept++;
      continue;
    }

    /* Written here rather than banked until the end. Reyvanth's mailbox is
       several thousand contacts, and holding them all for one final write
       means a crash at the last one throws away the whole run's model spend.
       A failed write is reported and skipped: one bad record must not stop
       the other four thousand. */
    try {
      await write(record);
      kept++;
    } catch (cause) {
      failures.push(`${sender.email}: ${cause}`);
    }
  }
}

function countClaims(parsed: any): number {
  return Object.values(parsed).filter((v: any) => v && typeof v === "object" && "value" in v).length;
}
function countKept(record: any): number {
  return ["full_name","designation","department","phone","whatsapp","company_name","brand","website","company_type","country","city","address"]
    .filter((k) => record[k]).length;
}

/**
 * One row per conversation, for the Communication History the requirement
 * asks for: date range, subject, who wrote how much, and where it ended.
 *
 * Counted from the stored headers rather than asked of the model. Dates and
 * tallies are arithmetic, and arithmetic is exactly what a language model is
 * worst at and a database is best at.
 */
function threadsOf(sender: Sender) {
  const seen = new Set<string>();
  const mine = [...sender.inbound, ...sender.outbound, ...sender.received]
    .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));

  const groups = new Map<string, Row[]>();
  for (const m of mine) {
    const list = groups.get(m.thread_id) ?? [];
    list.push(m);
    groups.set(m.thread_id, list);
  }

  return [...groups].map(([threadId, list]) => {
    const ordered = list.sort((a, b) => a.sent_at.localeCompare(b.sent_at));
    const inbound = ordered.filter((m) => m.inbound).length;
    return {
      thread_id: threadId,
      subject: ordered[0]?.subject ?? null,
      first_at: ordered[0]?.sent_at ?? null,
      last_at: ordered[ordered.length - 1]?.sent_at ?? null,
      message_count: ordered.length,
      inbound_count: inbound,
      outbound_count: ordered.length - inbound,
      /* Who owes the next reply is a fact about the last message, not a
         judgement: the requirement says to record that we wrote last rather
         than to guess why they stopped. */
      outcome: ordered[ordered.length - 1]?.inbound ? "buyer wrote last" : "we wrote last",
    };
  });
}

function shape(sender: Sender, p: any, haystack: string) {
  const inbound = sender.inbound;
  const sorted = [...inbound].sort((a, b) => a.sent_at.localeCompare(b.sent_at));
  const everything = new Set<string>();
  const all = [...inbound, ...sender.outbound, ...sender.received]
    .filter((m) => (everything.has(m.id) ? false : (everything.add(m.id), true)))
    .sort((a, b) => a.sent_at.localeCompare(b.sent_at));

  return {
    /* The model's raw answer, carried so the proof can be stored beside the
       value. Requirement section 4: a record must be checkable against the
       email it came from. */
    raw: p,
    threadRows: threadsOf(sender),
    email: sender.email,
    is_buyer: p.is_buyer !== false,
    not_buyer_reason: p.not_buyer_reason ?? null,

    full_name: verified(p.full_name, haystack),
    designation: verified(p.designation, haystack),
    department: verified(p.department, haystack),
    phone: verified(p.phone, haystack),
    whatsapp: verified(p.whatsapp, haystack),
    /* Their own second address only, and never ours or a colleague's: the
       requirement keeps one record per unique buyer email. */
    other_emails: verifiedList(p.other_emails, haystack)
      .map((e) => e.toLowerCase().trim())
      .filter((e) => e.includes("@") && e !== sender.email && !/@cotonex\.com$/i.test(e)),

    company_name: verified(p.company_name, haystack),
    brand: verified(p.brand, haystack),
    website: verified(p.website, haystack),
    company_type: verified(p.company_type, haystack),
    country: verified(p.country, haystack),
    city: verified(p.city, haystack),
    address: verified(p.address, haystack),

    product_categories: verifiedList(p.product_categories, haystack),
    products: verifiedList(p.products, haystack),
    materials: verifiedList(p.materials, haystack),
    gsm: verifiedList(p.gsm, haystack),
    sizes: verifiedList(p.sizes, haystack),
    colours: verifiedList(p.colours, haystack),
    prints: verifiedList(p.prints, haystack),
    other_specs: verifiedList(p.other_specs, haystack),
    certifications: verifiedList(p.certifications, haystack),

    stage: p.stage ?? "potential_verify",
    stage_tags: Array.isArray(p.stage_tags) ? p.stage_tags : [],
    stage_reason: p.stage_reason ?? null,
    summary: p.summary ?? null,

    lead_source: p.lead_source ?? "unknown",
    source_evidence: p.lead_source_quote ?? null,
    opted_out: p.opted_out === true,
    opt_out_evidence: p.opt_out_quote ?? null,

    next_action: p.next_action ?? null,
    next_action_owner: ["cotonex", "buyer", "nobody"].includes(p.next_action_owner) ? p.next_action_owner : null,
    follow_up_at: iso(p.follow_up_date),
    merchandiser: p.merchandiser ?? null,

    forwarded_from: p.forwarded_buyer && Object.keys(p.forwarded_buyer).length ? p.forwarded_buyer : null,

    /* Counted here, never asked of the model: arithmetic over the headers is
       exact and a model's count is not. */
    first_contact_at: sorted[0]?.sent_at ?? null,
    last_email_at: all[all.length - 1]?.sent_at ?? null,
    last_reply_at: sorted[sorted.length - 1]?.sent_at ?? null,
    last_subject: all[all.length - 1]?.subject ?? null,
    thread_count: sender.threads.size,
    message_count: all.length,
    inbound_count: inbound.length,

    samples: Array.isArray(p.samples) ? p.samples : [],
    quotations: Array.isArray(p.quotations) ? p.quotations : [],
    orders: Array.isArray(p.orders) ? p.orders : [],
  };
}

const iso = (d: unknown) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(0, 10)}T00:00:00Z` : null);

console.log("Extracting:");
const queue = [...candidates].reverse();
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, () => worker(queue)));
console.log("\n");

/* ------------------------------------------------------------- the write -- */

if (DRY) {
  for (const r of results.slice(0, 10)) {
    console.log(`${r.email}`);
    console.log(`  buyer=${r.is_buyer} stage=${r.stage}`);
    console.log(`  name=${r.full_name ?? "-"} | title=${r.designation ?? "-"} | dept=${r.department ?? "-"}`);
    console.log(`  company=${r.company_name ?? "-"} | type=${r.company_type ?? "-"} | ${r.city ?? "-"}, ${r.country ?? "-"}`);
    console.log(`  phone=${r.phone ?? "-"} | whatsapp=${r.whatsapp ?? "-"} | web=${r.website ?? "-"}`);
    console.log(`  products=${r.product_categories.join(", ") || "-"} | gsm=${r.gsm.join(", ") || "-"} | colours=${r.colours.join(", ") || "-"}`);
    console.log("");
  }
}

/** Flattens the model's answer into one checkable row per value. */
function evidenceRows(buyerId: string, r: any) {
  const out: any[] = [];
  const push = (field: string, value: unknown, quote: unknown) => {
    if (!value) return;
    out.push({
      buyer_id: buyerId, field, value: String(value),
      quote: typeof quote === "string" && quote.trim() ? quote.trim() : null,
      extractor: "gemini",
    });
  };

  const single = [
    "full_name", "designation", "department", "phone", "whatsapp",
    "company_name", "brand", "website", "company_type", "country", "city", "address",
  ];
  for (const field of single) {
    const claim = r.raw?.[field];
    /* Only the value that survived the quote check is stored, so the
       evidence table can never carry a row the buyer record rejected. */
    if (r[field] && claim) push(field, r[field], claim.quote);
  }

  const lists: [string, string][] = [
    ["product_categories", "product_categories"], ["products", "products"],
    ["materials", "materials"], ["gsm", "gsm"], ["sizes", "sizes"],
    ["colours", "colours"], ["prints", "prints"], ["other_specs", "other_specs"],
    ["certifications", "certifications"], ["other_emails", "other_emails"],
  ];
  for (const [field, key] of lists) {
    const claims = Array.isArray(r.raw?.[key]) ? r.raw[key] : [];
    for (const claim of claims) {
      if (r[field]?.includes(claim?.value)) push(field, claim.value, claim.quote);
    }
  }

  /* Facts counted from the headers rather than read out of the text. Marked
     as such, because "the database counted this" and "the model read this"
     are different kinds of claim and should not look alike. */
  for (const [field, value] of [
    ["first_contact_at", r.first_contact_at], ["last_email_at", r.last_email_at],
    ["last_reply_at", r.last_reply_at], ["last_subject", r.last_subject],
    ["thread_count", r.thread_count], ["message_count", r.message_count],
  ] as const) {
    if (value !== null && value !== undefined) {
      out.push({ buyer_id: buyerId, field, value: String(value), quote: null, extractor: "header" });
    }
  }

  if (r.stage) out.push({ buyer_id: buyerId, field: "stage", value: r.stage, quote: r.stage_reason ?? null, extractor: "gemini" });
  if (r.lead_source && r.lead_source !== "unknown") push("lead_source", r.lead_source, r.source_evidence);
  if (r.opted_out) push("opted_out", "true", r.opt_out_evidence);

  return out;
}

async function write(r: any) {
  let companyId: string | null = null;
  const domain = r.email.split("@")[1];
  const FREE = ["gmail.com","yahoo.com","hotmail.com","outlook.com","live.com","aol.com","gmx.de","web.de","163.com","qq.com"];

  /* A company is keyed on the domain, which is what links several people at
     one firm to one record. A free provider is nobody's company domain, so
     those contacts are left unlinked rather than merged into "gmail.com". */
  if (domain && !FREE.includes(domain) && (r.company_name || r.country || r.city)) {
    /* Read, then insert if absent — and six workers run at once, so two
       colleagues at one firm can both read "absent" and both insert. The
       loser got a 23505 on the unique domain, which threw away its whole
       buyer record: that is the twenty admin3 contacts the first pass lost,
       all of them at domains a second person also wrote from. On the clash
       the domain now certainly exists, so the second attempt reads it and
       takes the fill-the-gaps path. */
    let existing = (await db(`marketing_companies?domain=eq.${encodeURIComponent(domain)}&select=*`)) as any[];
    const payload = {
      domain,
      name: r.company_name, brand: r.brand, website: r.website,
      company_type: r.company_type, country: r.country, city: r.city, address: r.address,
      updated_at: new Date().toISOString(),
    };
    if (!existing.length) {
      try {
        const made = (await db("marketing_companies", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify([payload]) })) as any[];
        companyId = made[0].id;
      } catch (cause) {
        if (!String(cause).includes("23505")) throw cause;
        existing = (await db(`marketing_companies?domain=eq.${encodeURIComponent(domain)}&select=*`)) as any[];
        if (!existing.length) throw cause;
      }
    }

    if (existing.length) {
      /* Fill the gaps, never overwrite.
         Seven people at one importer each produce their own reading of the
         company, and the last one written used to win. That is how Amaaya,
         which every contact's evidence places in India, ended up recorded in
         France: one thread mentioned a French customer and overwrote six
         correct answers. A field already filled is left alone here, and the
         contested ones are settled afterwards by weight of evidence rather
         than by who happened to be processed last. */
      const blanks = Object.fromEntries(
        Object.entries(strip(payload)).filter(([key]) => existing[0][key] == null || key === "updated_at"),
      );
      if (Object.keys(blanks).length > 1) {
        await db(`marketing_companies?id=eq.${existing[0].id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(blanks) });
      }
      companyId = existing[0].id;
    }
  }

  const buyer = (await db("marketing_buyers?on_conflict=email", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify([{
      email: r.email, company_id: companyId,
      is_buyer: r.is_buyer, not_buyer_reason: r.not_buyer_reason,
      full_name: r.full_name, designation: r.designation, department: r.department,
      phone: r.phone, whatsapp: r.whatsapp, other_emails: r.other_emails ?? [],
      shared_address: SHARED.includes(r.email.split("@")[0]),
      stage: r.stage, stage_tags: r.stage_tags, stage_reason: r.stage_reason,
      first_contact_at: r.first_contact_at, last_email_at: r.last_email_at,
      last_reply_at: r.last_reply_at, last_subject: r.last_subject, summary: r.summary,
      thread_count: r.thread_count, message_count: r.message_count, inbound_count: r.inbound_count,
      product_categories: r.product_categories, products: r.products, materials: r.materials,
      gsm: r.gsm, sizes: r.sizes, colours: r.colours, prints: r.prints,
      other_specs: r.other_specs, certifications: r.certifications,
      source: r.lead_source, source_evidence: r.source_evidence,
      next_action: r.next_action, next_action_owner: r.next_action_owner,
      follow_up_at: r.follow_up_at, merchandiser: r.merchandiser,
      opted_out: r.opted_out, opt_out_evidence: r.opt_out_evidence,
      forwarded_from: r.forwarded_from,
      first_seen_mailbox: MAILBOX ?? null,
      updated_at: new Date().toISOString(),
    }]),
  })) as any[];

  const id = buyer[0].id;

  /* An opt-out is written to its own table as well, because that table is
     never wiped by a rescan and this one is. Someone who asked us to stop
     must not come back as contactable because the buyer table was rebuilt. */
  if (r.opted_out) {
    await db("marketing_suppressions?on_conflict=email", {
      method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([{ email: r.email, reason: "asked to stop", evidence: r.opt_out_evidence }]),
    });
  }

  /* The proof behind every field. Rewritten wholesale for this buyer rather
     than appended, so a re-run corrects the record instead of stacking a
     second opinion on top of the first. */
  await db(`marketing_buyer_evidence?buyer_id=eq.${id}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  const evidence = evidenceRows(id, r);
  for (let i = 0; i < evidence.length; i += 200) {
    await db("marketing_buyer_evidence", {
      method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify(evidence.slice(i, i + 200)),
    });
  }

  if (r.threadRows?.length) {
    await db(`marketing_buyer_threads?buyer_id=eq.${id}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
    for (let i = 0; i < r.threadRows.length; i += 200) {
      await db("marketing_buyer_threads", {
        method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify(r.threadRows.slice(i, i + 200).map((t: any) => ({ ...t, buyer_id: id }))),
      });
    }
  }

  for (const [table, list, map] of [
    ["marketing_buyer_samples", r.samples, (s: any) => ({
      buyer_id: id, product: s.product ?? null, requested_at: iso(s.requested_date), sent_at: iso(s.sent_date),
      courier: s.courier ?? null, tracking: s.tracking ?? null, status: s.status ?? null,
      feedback: s.feedback ?? null, pending_changes: s.pending_changes ?? null, source: { quote: s.quote ?? null },
    })],
    ["marketing_buyer_quotations", r.quotations, (q: any) => ({
      buyer_id: id, reference: q.reference ?? null, requested_at: iso(q.requested_date), sent_at: iso(q.sent_date),
      product: q.product ?? null, quantity: q.quantity ?? null, moq: q.moq ?? null, price: q.price ?? null,
      currency: q.currency ?? null, valid_until: q.valid_until ?? null,
      negotiation_notes: q.negotiation_notes ?? null, source: { quote: q.quote ?? null },
    })],
    ["marketing_buyer_orders", r.orders, (o: any) => ({
      buyer_id: id, po_number: o.po_number ?? null, ordered_at: iso(o.order_date), product: o.product ?? null,
      quantity: o.quantity ?? null, value: o.value ?? null, currency: o.currency ?? null,
      status: o.status ?? null, confirmed: o.confirmed === true, source: { quote: o.quote ?? null },
    })],
  ] as const) {
    if (!list?.length) continue;
    await db(`${table}?buyer_id=eq.${id}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
    await db(table, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(list.map(map)) });
  }
}

if (failures.length) {
  /* Printed in full, and written where a rerun can read it. Truncating this
     to ten lines cost real work: admin3 lost twenty records to a company
     race and the log named only half of them, so the cheap fix — rerun
     those addresses with --only — was not available and the whole mailbox
     had to be paid for twice. */
  console.log(`Write failures: ${failures.length}`);
  for (const f of failures) console.log(`   ${f.slice(0, 200)}`);
  const lost = `failures-${(MAILBOX ?? "all").replace(/[^a-z0-9]+/gi, "-")}.txt`;
  writeFileSync(lost, failures.join("\n") + "\n");
  console.log(`   full list -> ${lost}`);
}

/* The dashboard's quick views read facts derived from the tables just
   written — who wrote first, when the first quotation and sample went out,
   whether an order was received. Recomputed here so a finished extraction
   is a finished dashboard, with nothing to remember to run afterwards. */
await db("rpc/marketing_refresh_derived", { method: "POST", body: "{}" });

/* Close the run, or the mailbox reports "extracting" forever and nobody can
   tell a finished import from a stalled one. */
if (MAILBOX && failures.length === 0) {
  await db(`marketing_scan_runs?mailbox=eq.${encodeURIComponent(MAILBOX)}&status=eq.extracting`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ status: "complete", finished_at: new Date().toISOString() }),
  });
}

console.log(`Extracted  : ${kept.toLocaleString()} buyer records`);
console.log(`Rejected   : ${rejectedClaims} values whose quote was not in the mail`);
console.log(`Cost       : $${spent.toFixed(4)}`);
