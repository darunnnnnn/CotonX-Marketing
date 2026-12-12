/**
 * Attachments: keep the original, read what is in it (requirements §2).
 *
 *   node --experimental-strip-types scripts/extract-attachments.ts
 *     [--limit=N]       stop after N files, for a trial
 *     [--no-extract]    download and store only, no model calls
 *     [--dry]           list what would be done, change nothing
 *     [--buyers-only]   only files on a genuine buyer's thread, skipping
 *                       small images; the cheap, high-value pass
 *     [--min-image=N]   with --buyers-only, the image size worth reading
 *
 * Works only on attachments inside a buyer's thread — the same rule that
 * decides which mail a person can read. An internal payroll sheet sent
 * between two COTONEX staff is listed by the scan but never copied here.
 *
 * For each file:
 *   1. download it from Gmail through the read-only scan function
 *   2. keep the original in the private marketing-attachments bucket
 *   3. if it is a PDF, Word, Excel, PowerPoint or CSV file, have the model
 *      read it for the commercial detail — quotation, PO, price list, specs —
 *      and keep every value with the line it came from
 *
 * Safe to interrupt and re-run: a file already stored is not downloaded
 * again, and a file already read is not paid for again.
 */

import { readFileSync } from "node:fs";
import { officeText } from "./lib/officeText.ts";
import { stopIfSpent } from "./lib/geminiFatal.ts";
import { costOf } from "../src/lib/ingestion/pricing.ts";

const ERP_REF = "nsdycdozdnjdtvlgwrei";
const BASE = `https://${ERP_REF}.supabase.co`;
const FUNCTION_URL = `${BASE}/functions/v1/marketing-mailbox-scan`;
const SCAN_SECRET = readFileSync("secrets/marketing-scan-secret", "utf8").trim();
const DB_KEY = readFileSync("secrets/erp-service-key", "utf8").trim();
const GEMINI_KEY = readFileSync("secrets/gemini-api-key", "utf8").trim();
const MODEL = "gemini-3.1-flash-lite";
const BUCKET = "marketing-attachments";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const LIMIT = Number(flag("limit") ?? Infinity);
const EXTRACT = !args.includes("--no-extract");
const DRY = args.includes("--dry");
/* Reading a file costs money, and most attachments belong to a contact who
   never turned into a buyer. --buyers-only keeps the model on the people the
   module is actually about: those who wrote to us and were not ruled out. */
const BUYERS_ONLY = args.includes("--buyers-only");
/* Signatures and screenshots carry no commercial detail worth paying for. */
const MIN_IMAGE = Number(flag("min-image") ?? 100_000);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------ plumbing -- */

async function db(path: string, init: RequestInit = {}, attempt = 0): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: DB_KEY,
        Authorization: `Bearer ${DB_KEY}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
  } catch (cause) {
    if (attempt >= 5) throw cause;
    await sleep(2 ** attempt * 1000);
    return db(path, init, attempt + 1);
  }
  const text = await res.text();
  if (!res.ok) {
    if (res.status >= 500 && attempt < 5) {
      await sleep(2 ** attempt * 1000);
      return db(path, init, attempt + 1);
    }
    throw new Error(`${path} -> ${res.status}: ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : null;
}

const patch = (id: string, values: Record<string, unknown>) =>
  db(`marketing_attachments?id=eq.${id}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(values),
  });

async function download(mailbox: string, items: { id: string; partId: string }[], attempt = 0): Promise<any[]> {
  const res = await fetch(FUNCTION_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-scan-secret": SCAN_SECRET },
    body: JSON.stringify({ mailbox, mode: "attachment", includeInactive: true, concurrency: 4, items }),
  });
  if (!res.ok) {
    if (res.status >= 500 && attempt < 4) {
      await sleep(2 ** attempt * 2000);
      return download(mailbox, items, attempt + 1);
    }
    throw new Error(`scan function ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return (await res.json()).files ?? [];
}

/* Storage paths: mailbox/message/part-filename. Filenames from email are
   anything at all, so they are reduced to characters a path can carry. */
const pathFor = (a: Pending) =>
  `${a.mailbox}/${a.message_id}/${a.part_id}-${a.filename.replace(/[^\w.\-]+/g, "_").slice(-120)}`;

async function store(path: string, bytes: Buffer, mimeType: string) {
  const res = await fetch(`${BASE}/storage/v1/object/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST",
    headers: {
      apikey: DB_KEY,
      Authorization: `Bearer ${DB_KEY}`,
      "Content-Type": mimeType || "application/octet-stream",
      "x-upsert": "true",
    },
    body: bytes,
  });
  if (!res.ok) throw new Error(`storage ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

/* ------------------------------------------------------------- reading -- */

const SCHEMA = {
  type: "object",
  properties: {
    document_type: {
      type: "string",
      enum: [
        "quotation",
        "proforma_invoice",
        "purchase_order",
        "order_confirmation",
        "internal_order_sheet",
        "price_list",
        "specification",
        "invoice",
        "packing_list",
        "artwork",
        "other",
      ],
    },
    issued_by: { type: "string", enum: ["buyer", "cotonex", "other", "unknown"] },
    reference: { type: "string", nullable: true },
    document_date: { type: "string", nullable: true, description: "YYYY-MM-DD" },
    buyer_company: { type: "string", nullable: true },
    currency: { type: "string", nullable: true },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          product: { type: "string" },
          specification: { type: "string", nullable: true },
          quantity: { type: "string", nullable: true },
          unit_price: { type: "string", nullable: true },
          amount: { type: "string", nullable: true },
        },
        required: ["product"],
      },
    },
    total: { type: "string", nullable: true },
    moq: { type: "string", nullable: true },
    delivery: { type: "string", nullable: true, description: "delivery / shipment date or terms" },
    payment_terms: { type: "string", nullable: true },
    summary: { type: "string", description: "one sentence: what this document is" },
    quotes: {
      type: "array",
      description: "verbatim lines from the document that support the values above",
      items: {
        type: "object",
        properties: { field: { type: "string" }, quote: { type: "string" } },
        required: ["field", "quote"],
      },
    },
  },
  required: ["document_type", "issued_by", "items", "summary", "quotes"],
};

const SYSTEM = `You read one business document attached to an email at COTONEX, an Indian home-textile exporter, and record its commercial content.

Rules:
- Record only what the document states. Never infer a price, quantity or date that is not written in it. Leave a field null rather than guess.
- For every value you record, add a verbatim quote from the document to "quotes".
- document_type: a buyer's purchase order is "purchase_order". COTONEX's own production or order sheet is "internal_order_sheet" — never call that a purchase order. A price offer from COTONEX is "quotation" or "proforma_invoice".
- issued_by: who wrote the document — the buyer, COTONEX, or someone else.
- items: one per product line, at most 40. Keep the document's own wording for products and specifications (GSM, size, composition, colour).`;

type Pending = {
  id: string;
  buyer_id: string;
  message_id: string;
  part_id: string;
  filename: string;
  mime_type: string | null;
  size: number | null;
  status: string;
  storage_path: string | null;
  extracted: unknown;
  mailbox: string;
  inbound: boolean;
  from_email: string;
  subject: string | null;
  sent_at: string;
};

/* Kinds worth keeping. Images other than signature decoration are kept as
   the original — artwork and photos of samples matter — but not read. */
const KEEP = /\.(pdf|docx?|xlsx?|xlsm|csv|pptx?|txt|jpe?g|png|gif|webp|tiff?|zip|rar|7z)$/i;
const READ = /\.(pdf|docx|xlsx|xlsm|csv|pptx|txt)$/i;
const IMAGE = /\.(jpe?g|png|gif|webp|tiff?)$/i;

async function read(file: Pending, bytes: Buffer) {
  const isPdf = /\.pdf$/i.test(file.filename) || file.mime_type === "application/pdf";
  const text = isPdf ? null : officeText(bytes, file.filename, file.mime_type ?? "");
  if (!isPdf && (!text || text.replace(/---[^\n]*---/g, "").trim().length < 20)) {
    return { skipped: "no readable text in the file" };
  }

  const context =
    `Email ${file.inbound ? "received from" : "sent by COTONEX from"} ${file.inbound ? file.from_email : file.mailbox}` +
    ` on ${file.sent_at.slice(0, 10)}, subject "${file.subject ?? ""}". Attachment: ${file.filename}.`;

  const parts: any[] = [{ text: context }];
  if (isPdf) parts.push({ inline_data: { mime_type: "application/pdf", data: bytes.toString("base64") } });
  else parts.push({ text: `Document text:\n\n${text!.slice(0, 60_000)}` });

  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": GEMINI_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: "user", parts }],
        generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA, temperature: 0 },
      }),
    });
    if (!res.ok) {
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await sleep(2 ** attempt * 1500);
        continue;
      }
      const detail = await res.text();
      stopIfSpent(res.status, detail, `reading ${file.filename}`);
      return { error: `gemini ${res.status}: ${detail.slice(0, 200)}` };
    }
    const payload = await res.json();
    const usage = {
      prompt: payload?.usageMetadata?.promptTokenCount ?? 0,
      output: payload?.usageMetadata?.candidatesTokenCount ?? 0,
    };
    const cost = costOf(MODEL, usage.prompt, usage.output);
    await db("marketing_gemini_usage", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify([
        {
          buyer_email: file.inbound ? file.from_email : file.mailbox,
          model: MODEL,
          prompt_tokens: usage.prompt,
          output_tokens: usage.output,
          cost_usd: cost.toFixed(6),
          ok: true,
          error: null,
        },
      ]),
    });

    let parsed: any;
    try {
      parsed = JSON.parse(payload?.candidates?.[0]?.content?.parts?.map((p: any) => p.text).join("") ?? "");
    } catch (cause) {
      return { error: `parse: ${cause}`, cost };
    }

    /* The same guard as the mail extraction, where it can be applied: a quote
       that is not in the document is dropped, and noted. A PDF is read by the
       model directly, so its quotes cannot be checked here and are marked so. */
    if (text) {
      const hay = text.toLowerCase().replace(/\s+/g, " ");
      const before = parsed.quotes?.length ?? 0;
      parsed.quotes = (parsed.quotes ?? []).filter((q: any) =>
        hay.includes(String(q.quote).toLowerCase().replace(/\s+/g, " ").trim()),
      );
      parsed.quotes_checked = true;
      parsed.quotes_rejected = before - parsed.quotes.length;
    } else {
      parsed.quotes_checked = false;
    }
    return { extracted: parsed, cost };
  }
}

/* ---------------------------------------------------------------- run -- */

/* The view repeats a file once per buyer on the thread; one copy each. */
const seen = new Set<string>();
/* The buyers worth paying to read: they wrote to us at least once and no
   one has marked them as not a buyer. */
const genuine = new Set<string>();
if (BUYERS_ONLY) {
  for (let offset = 0; ; offset += 1000) {
    const page = (await db(
      `marketing_buyers?select=id&inbound_count=gt.0&is_buyer=not.is.false` +
        `&order=id&offset=${offset}&limit=1000`,
    )) as { id: string }[];
    if (page.length === 0) break;
    for (const row of page) genuine.add(row.id);
    if (page.length < 1000) break;
  }
  console.log(`${genuine.size.toLocaleString()} genuine buyers`);
  if (genuine.size === 0) process.exit(0);
}

const queue: Pending[] = [];
for (let offset = 0; queue.length < LIMIT; offset += 1000) {
  const page = (await db(
    `marketing_buyer_attachments?select=id,buyer_id,message_id,part_id,filename,mime_type,size,status,storage_path,extracted,mailbox,inbound,from_email,subject,sent_at` +
      `&inline=is.false&or=(status.eq.listed,and(status.eq.stored,extracted.is.null))` +

      `&order=sent_at.desc&offset=${offset}&limit=1000`,
  )) as Pending[];
  if (page.length === 0) break;
  for (const row of page) {
    if (seen.has(row.id)) continue;
    /* Filtered here rather than in the request: a list of several hundred
       buyer ids in the URL overflows the gateway's header limit. */
    if (BUYERS_ONLY && !genuine.has(row.buyer_id)) continue;
    if (BUYERS_ONLY && row.mime_type?.startsWith("image/") && (row.size ?? 0) < MIN_IMAGE) continue;
    seen.add(row.id);
    queue.push(row);
    if (queue.length >= LIMIT) break;
  }
}

console.log(`${queue.length.toLocaleString()} attachment(s) from buyer conversations to process`);
if (DRY) {
  for (const f of queue.slice(0, 40)) console.log(`  ${f.status.padEnd(7)} ${f.filename}  (${f.mime_type}, ${f.size ?? "?"} bytes)`);
  process.exit(0);
}

let stored = 0;
let readCount = 0;
let skipped = 0;
let failed = 0;
let spent = 0;

for (const file of queue) {
  if (!KEEP.test(file.filename)) {
    await patch(file.id, { status: "skipped", error: "not a kind of file kept" });
    skipped++;
    continue;
  }
  /* Outlook names every pasted picture image001.png and marks none of them
     inline, so a signature logo looks like an attachment. Logos and social
     icons are small; product photos and artwork are not. */
  if (IMAGE.test(file.filename) && (file.size ?? 0) < 100_000) {
    await patch(file.id, { status: "skipped", error: "small image — signature or decoration" });
    skipped++;
    continue;
  }

  let bytes: Buffer | null = null;
  try {
    if (file.status === "listed") {
      const [got] = await download(file.mailbox, [{ id: file.message_id, partId: file.part_id }]);
      if (!got || got.error) {
        const tooLarge = got?.error === "too large";
        await patch(file.id, { status: tooLarge ? "too_large" : "failed", error: String(got?.error ?? "no response") });
        tooLarge ? skipped++ : failed++;
        continue;
      }
      bytes = Buffer.from(String(got.data).replace(/-/g, "+").replace(/_/g, "/"), "base64");
      const path = pathFor(file);
      await store(path, bytes, file.mime_type ?? "application/octet-stream");
      await patch(file.id, { status: "stored", storage_path: path, error: null });
      file.storage_path = path;
      stored++;
    }

    if (EXTRACT && READ.test(file.filename)) {
      if (!bytes) {
        const res = await fetch(`${BASE}/storage/v1/object/${BUCKET}/${file.storage_path!.split("/").map(encodeURIComponent).join("/")}`, {
          headers: { apikey: DB_KEY, Authorization: `Bearer ${DB_KEY}` },
        });
        bytes = Buffer.from(await res.arrayBuffer());
      }
      const result = await read(file, bytes);
      spent += result.cost ?? 0;
      if (result.extracted) {
        await patch(file.id, { extracted: result.extracted, extracted_at: new Date().toISOString() });
        readCount++;
      } else {
        await patch(file.id, {
          extracted: { skipped: result.skipped ?? null, error: result.error ?? null },
          extracted_at: new Date().toISOString(),
        });
      }
    }
  } catch (cause) {
    await patch(file.id, { status: "failed", error: String(cause).slice(0, 300) });
    failed++;
  }

  process.stdout.write(
    `\r  stored ${stored} · read ${readCount} · skipped ${skipped} · failed ${failed} · $${spent.toFixed(4)}   `,
  );
}

console.log(`\nDone. Stored ${stored}, read ${readCount}, skipped ${skipped}, failed ${failed}. Cost $${spent.toFixed(4)}.`);
