// @ts-nocheck - Deno Edge Function, deployed to the ERP project (nsdycdozdnjdtvlgwrei)
//
// Reads one mailbox's Gmail history on behalf of buyer discovery.
//
// WHY THIS LIVES IN THE ERP AND NOT IN MARKETING COTONX
//
// The mailbox grants already exist: email_integrations holds one refresh
// token per user, encrypted with TOKEN_ENCRYPTION_KEY. That key is a secret
// of this project's function runtime and exists nowhere else, so a token
// copied out of the table is unreadable anywhere but here. Running the read
// here spends the access people have already given instead of asking eight
// employees to authorise a second app.

// WHAT IT DOES NOT DO

// It writes nothing. Not to this database, not to Gmail. It reads
// email_integrations, reads Gmail read-only, and returns JSON to its caller,
// which stores the results in the separate Marketing CotonX project. Keeping
// the write out of here is deliberate: a scan that cannot write cannot
// damage the ERP, whatever is wrong with it.
//
// It is also self-contained by choice. _shared/gmail.ts does most of this
// already, but importing it would couple a marketing scan to a file the ERP
// team changes for their own reasons. Forty lines of duplication is cheaper
// than that coupling.
//
// SHAPE OF THE WORK
//
// Five years of one mailbox is tens of thousands of messages, and a function
// invocation lasts a couple of minutes. So the caller drives a loop and this
// returns a cursor:
//
//   mode "headers"  list + metadata only (From/To/Cc/Date/Subject).
//                   Cheap, and enough to find every distinct sender and
//                   whether the conversation went both ways.
//   mode "bodies"   full text for an explicit list of message ids, trimmed.
//                   Asked for one message per sender, not per message, so
//                   signatures cost thousands of calls rather than millions.
//
// Both stop at a wall-clock budget and hand back where they got to.

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";

/* This project's Gmail quota is SHARED with the ERP's own ingestion — the
   webhook, process-email, renew-watches, all of it, on project number
   909101971722. A discovery scan is never worth delaying the mail the
   business actually runs on, so the defaults here are deliberately timid and
   both are overridable per request. Tuning them from the caller means
   finding the right pace costs a retry, not a redeploy. */
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_PACE_MS = 120;

/* Supabase kills a function at 150s of no response. The budget has to be the
   deadline for every retry and every worker, not just a check between pages:
   six backoffs of up to 32s inside one page will sail past 150s while the
   loop thinks it has plenty of time, and the whole invocation is then lost
   with nothing to show. 95s leaves room to serialise a large answer. */
const BUDGET_MS = 95_000;

/* A page of 500 at a cautious pace is most of a budget on its own, and a
   page interrupted mid-way is wasted work — its ids are not in the answer
   and its cursor has moved on. Smaller pages land whole. */
const PAGE_SIZE = 200;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/* ------------------------------------------------------------ secrets -- */

/** AES-GCM, "ivHex:cipherHex" — the format email-auth-exchange wrote. */
async function decryptToken(encrypted: string, keyString: string): Promise<string> {
  const [ivHex, cipherHex] = encrypted.split(":");
  const hex = (s: string) => new Uint8Array(s.match(/.{1,2}/g)!.map((b) => parseInt(b, 16)));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(keyString.padEnd(32, "0").slice(0, 32)),
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: hex(ivHex) },
    key,
    hex(cipherHex),
  );
  return new TextDecoder().decode(plain);
}

/**
 * A live access token for one mailbox, or the reason there isn't one.
 *
 * The reason is returned rather than logged because the caller is a script on
 * someone's laptop: "that mailbox was switched off" and "Google revoked the
 * grant" need different people to do different things, and a bare null sends
 * them to read function logs they cannot see.
 */
async function accessTokenFor(
  mailbox: string,
  includeInactive = false,
): Promise<{ token?: string; error?: string; inactive?: boolean }> {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const cryptoKey = Deno.env.get("TOKEN_ENCRYPTION_KEY");
  if (!url || !serviceKey) return { error: "Function is missing its Supabase service credentials." };
  if (!cryptoKey) return { error: "TOKEN_ENCRYPTION_KEY is not configured on this project." };

  const res = await fetch(
    `${url}/rest/v1/email_integrations` +
      `?select=refresh_token,is_active` +
      `&email_address=eq.${encodeURIComponent(mailbox)}` +
      /* is_active is the ERP's own switch for whether it should keep syncing a
         mailbox, which is not the same question as whether the grant still
         works. A reading scan may opt in to a switched-off mailbox, because
         "stop ingesting this daily" does not mean "the history is off limits".
         The refresh below is what actually decides: a revoked grant fails
         there, with Google's reason, whatever this column says. */
      (includeInactive ? `` : `&is_active=is.true`) +
      `&order=is_active.desc,updated_at.desc&limit=1`,
    { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } },
  );
  if (!res.ok) return { error: `Could not read email_integrations (${res.status}).` };

  const [row] = await res.json();
  if (!row) {
    return {
      error: includeInactive
        ? `${mailbox} has no connection row at all — nobody has ever connected it.`
        : `${mailbox} is not connected, or its connection is switched off. Pass includeInactive to read a switched-off mailbox.`,
    };
  }
  if (!row.refresh_token) return { error: `${mailbox} has no stored token — it needs reconnecting.` };

  let refresh: string;
  try {
    refresh = await decryptToken(row.refresh_token, cryptoKey);
  } catch {
    return { error: `The stored token for ${mailbox} could not be decrypted. It needs reconnecting.` };
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: Deno.env.get("GMAIL_CLIENT_ID") || "",
      client_secret: Deno.env.get("GMAIL_CLIENT_SECRET") || "",
      refresh_token: refresh,
      grant_type: "refresh_token",
    }),
  });
  const token = await tokenRes.json();
  if (!token.access_token) {
    /* Google's own words. "invalid_grant" means revoked or password-changed,
       and saying so is the difference between a reconnect and an afternoon. */
    return { error: `Google refused to refresh ${mailbox}: ${token.error_description || token.error || tokenRes.status}` };
  }
  return { token: token.access_token, inactive: row.is_active === false };
}

/* -------------------------------------------------------------- gmail -- */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One Gmail call, retrying the failures that are not our fault.
 *
 * Gmail reports "too fast" as 403 rateLimitExceeded at least as often as it
 * does as 429 — the body says PERMISSION_DENIED, which reads like a scope
 * problem and is not one. Treating that 403 as permanent is what turned the
 * first live run into an instant failure, so the reason is read rather than
 * the status guessed at. A genuine permission 403 has a different reason and
 * is still returned immediately.
 *
 * The backoff is long on purpose. The quota is shared with the ERP, so
 * waiting is the polite response to hitting it; retrying hard would take
 * capacity from the ingestion rather than give it back.
 */
async function gmail(
  path: string,
  token: string,
  deadline: number,
  attempt = 0,
): Promise<Response> {
  const res = await fetch(`${GMAIL}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  let rateLimited = res.status === 429;
  if (res.status === 403) {
    /* The body can only be read once, so it is read from a clone and the
       original is still returned intact to the caller. */
    try {
      const reason = (await res.clone().json())?.error?.errors?.[0]?.reason || "";
      rateLimited = reason === "rateLimitExceeded" || reason === "userRateLimitExceeded";
    } catch { /* an unreadable body is not a rate limit */ }
  }

  if (rateLimited || res.status >= 500) {
    const wait = Math.min(2 ** attempt * 1000 + Math.random() * 500, 16_000);
    /* The deadline outranks the retry. Sleeping past it means the runtime
       kills the invocation and every message already fetched is thrown away
       — far worse than returning early with a cursor and letting the caller
       come back. */
    if (attempt < 6 && Date.now() + wait < deadline) {
      await sleep(wait);
      return gmail(path, token, deadline, attempt + 1);
    }
  }
  return res;
}

/**
 * Runs `work` over `items`, a few at a time, spacing out the starts.
 *
 * Concurrency alone does not bound the request rate: four workers against a
 * fast endpoint still fire hundreds a second. The pace is what actually
 * keeps this under the shared quota.
 */
async function pooled<T, R>(
  items: T[],
  concurrency: number,
  paceMs: number,
  deadline: number,
  work: (item: T) => Promise<R>,
): Promise<{ results: R[]; unfinished: T[] }> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let stoppedAt = items.length;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async (_, lane) => {
      /* Staggered starts, so the lanes do not move in lockstep and arrive
         as a burst of `concurrency` every paceMs. */
      await sleep((paceMs / concurrency) * lane);
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        /* Checked per item rather than per page. The items not reached are
           named in the answer so the caller re-asks for exactly those,
           instead of losing the page or redoing it. */
        if (Date.now() > deadline) {
          stoppedAt = Math.min(stoppedAt, index);
          return;
        }
        const began = Date.now();
        out[index] = await work(items[index]);
        const spare = paceMs - (Date.now() - began);
        if (spare > 0) await sleep(spare);
      }
    }),
  );

  return {
    results: out.slice(0, stoppedAt).filter((value) => value !== undefined),
    unfinished: items.slice(stoppedAt),
  };
}

const headerOf = (payload, name: string): string =>
  (payload?.headers || []).find((h) => (h.name || "").toLowerCase() === name.toLowerCase())?.value || "";

/* --------------------------------------------------------------- body -- */

function decodePart(data: string, charset: string): string {
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(data.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  } catch {
    return "";
  }
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    /* Russian and older European mail still arrives in windows-1251 and
       iso-8859-1. An encoding this runtime does not know is better read as
       UTF-8 than not read at all. */
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function charsetOf(part): string {
  const ct = (part?.headers || []).find((h) => (h.name || "").toLowerCase() === "content-type")?.value || "";
  return (/charset\s*=\s*"?([\w-]+)"?/i.exec(ct)?.[1] || "utf-8").toLowerCase();
}

function partOfType(payload, want: string): string {
  const walk = (part): string => {
    if (!part) return "";
    if (part.mimeType === want && part.body?.data) return decodePart(part.body.data, charsetOf(part));
    for (const child of part.parts || []) {
      const found = walk(child);
      if (found) return found;
    }
    return "";
  };
  return walk(payload);
}

function bodyText(payload): string {
  const plain = partOfType(payload, "text/plain");
  if (plain) return plain;
  const html = partOfType(payload, "text/html");
  if (!html) return "";
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;|&rsquo;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Keeps the two ends of a message and drops the middle.
 *
 * The signature — name, title, company, phone, address — is at the bottom,
 * and what the mail is about is at the top. The quoted thread in between is
 * the bulk of the bytes and is a copy of mail we already have. The ERP's own
 * ingestion truncates from the front, which is exactly why 828 contacts in
 * marketing have no name: the signature was cut off.
 */
function trim(text: string, head = 1500, tail = 2500): string {
  if (text.length <= head + tail) return text;
  return `${text.slice(0, head)}\n\n[...]\n\n${text.slice(-tail)}`;
}

/* The full text, for reading rather than for extraction. trim() above is
   right for the model and wrong for a person: the client asked to open the
   original email, and a quotation table in the middle of a long message is
   exactly what trim() removes. Capped so one pathological message cannot
   fill the database. */
const FULL_CAP = 200_000;

/**
 * Every attachment on a message, without downloading any of them.
 *
 * Gmail's attachmentId is not stable between fetches, so the partId is kept
 * too: mode=attachment finds the part again by it. Inline images — the logo
 * in a signature, embedded screenshots — are marked, because they are
 * attachments to Gmail and noise to a merchandiser looking for a PO.
 */
function attachmentsOf(payload) {
  const out = [];
  const walk = (part) => {
    if (!part) return;
    if (part.filename && part.body?.attachmentId) {
      const header = (name) =>
        (part.headers || []).find((h) => (h.name || "").toLowerCase() === name)?.value || "";
      out.push({
        partId: part.partId ?? null,
        filename: part.filename,
        mimeType: part.mimeType || "application/octet-stream",
        size: part.body.size ?? null,
        attachmentId: part.body.attachmentId,
        /* Only an image can be decoration. Some clients give every part a
           Content-ID, real attachments included, so a PDF or spreadsheet is
           never treated as inline whatever its headers say. */
        inline:
          (part.mimeType || "").startsWith("image/") &&
          !/^attachment/i.test(header("content-disposition")) &&
          (/^inline/i.test(header("content-disposition")) || Boolean(header("content-id"))),
      });
    }
    for (const child of part.parts || []) walk(child);
  };
  walk(payload);
  return out;
}

function findPart(payload, partId: string) {
  const walk = (part) => {
    if (!part) return null;
    if (part.partId === partId) return part;
    for (const child of part.parts || []) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  return walk(payload);
}

/* One file is returned per call at most this large. Larger ones are listed
   with their size and left in Gmail, linked from the message. */
const ATTACHMENT_CAP = 15 * 1024 * 1024;

/* --------------------------------------------------------------- main -- */

Deno.serve(async (req) => {
  /* Started before anything else, including the token refresh. Google can
     take seconds to answer that, and a budget that starts counting after it
     is a budget that is already wrong. */
  const started = Date.now();
  const deadline = started + BUDGET_MS;
  const outOfTime = () => Date.now() > deadline;

  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  /* A shared secret rather than a user's JWT: the caller is an unattended
     script, and minting a user token for it would mean giving the script a
     person's login. The secret only unlocks a read that returns no ERP data
     beyond what the mailbox owner can already see in Gmail. */
  const expected = Deno.env.get("MARKETING_SCAN_SECRET");
  if (!expected) return json({ error: "MARKETING_SCAN_SECRET is not configured." }, 500);
  if (req.headers.get("x-scan-secret") !== expected) return json({ error: "Unauthorised" }, 401);

  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }

  const { mailbox, mode = "headers", query = "", pageToken, ids, includeInactive, includeSpamTrash } = body ?? {};
  if (!mailbox) return json({ error: "mailbox is required" }, 400);

  /* Clamped, not trusted: a caller that asks for 200 in flight would hurt
     the ERP's ingestion, and one that asks for 0 would hang. */
  const concurrency = Math.min(16, Math.max(1, Number(body.concurrency) || DEFAULT_CONCURRENCY));
  const paceMs = Math.min(5000, Math.max(0, Number(body.paceMs ?? DEFAULT_PACE_MS)));
  const run = <T, R>(items: T[], work: (item: T) => Promise<R>) =>
    pooled(items, concurrency, paceMs, deadline, work);

  const { token, error, inactive } = await accessTokenFor(mailbox, includeInactive === true);
  if (!token) return json({ error }, 400);

  /* ------------------------------------------------------------ bodies -- */

  if (mode === "bodies") {
    if (!Array.isArray(ids) || ids.length === 0) return json({ error: "ids is required for mode=bodies" }, 400);

    const { results, unfinished } = await run(ids as string[], async (id: string) => {
      const res = await gmail(`/messages/${encodeURIComponent(id)}?format=full`, token, deadline);
      if (!res.ok) return { id, error: res.status };
      const message = await res.json();
      const text = bodyText(message.payload);
      const body = trim(text);
      return {
        id,
        from: headerOf(message.payload, "From"),
        date: message.internalDate ? new Date(Number(message.internalDate)).toISOString() : null,
        subject: headerOf(message.payload, "Subject"),
        body,
        /* Only when trim() cut something, so the common case costs nothing. */
        full: body === text ? null : text.slice(0, FULL_CAP),
        attachments: attachmentsOf(message.payload),
      };
    });

    /* The caller re-asks for whatever is left; saying which ids those are
       beats making it diff two lists. */
    return json({
      mailbox,
      inactive,
      messages: results,
      remaining: unfinished,
      elapsedMs: Date.now() - started,
    });
  }

  /* -------------------------------------------------------- attachment -- */

  /* The bytes of specific attachments, by message and part. Read-only like
     everything here: Gmail's attachments.get changes nothing in the mailbox. */
  if (mode === "attachment") {
    const items = body.items;
    if (!Array.isArray(items) || items.length === 0) {
      return json({ error: "items [{ id, partId }] is required for mode=attachment" }, 400);
    }

    const { results, unfinished } = await run(items as { id: string; partId: string }[], async (item) => {
      const res = await gmail(`/messages/${encodeURIComponent(item.id)}?format=full`, token, deadline);
      if (!res.ok) return { ...item, error: res.status };
      const message = await res.json();
      const part = findPart(message.payload, item.partId);
      if (!part?.body?.attachmentId) return { ...item, error: "part not found" };
      if ((part.body.size ?? 0) > ATTACHMENT_CAP) return { ...item, error: "too large", size: part.body.size };

      const att = await gmail(
        `/messages/${encodeURIComponent(item.id)}/attachments/${encodeURIComponent(part.body.attachmentId)}`,
        token,
        deadline,
      );
      if (!att.ok) return { ...item, error: att.status };
      const data = (await att.json()).data as string;
      return {
        ...item,
        filename: part.filename,
        mimeType: part.mimeType,
        size: part.body.size ?? null,
        /* base64url, exactly as Gmail sends it. */
        data,
      };
    });

    return json({ mailbox, inactive, files: results, remaining: unfinished, elapsedMs: Date.now() - started });
  }

  /* ----------------------------------------------------------- headers -- */

  if (mode !== "headers") return json({ error: `Unknown mode "${mode}"` }, 400);

  const messages: unknown[] = [];
  let cursor = pageToken as string | undefined;
  let pages = 0;

  do {
    /* The token that fetched THIS page, kept because an interrupted page has
       to be re-fetched from its own start, not from the next one. */
    const pageCursor = cursor;

    const params = new URLSearchParams({ maxResults: String(PAGE_SIZE) });
    if (query) params.set("q", query);
    /* Off unless asked: Spam and Trash are an administrator's opt-in
       (requirements §1), read like everything else — nothing is moved or
       restored. Permanently deleted mail is gone and cannot be listed. */
    if (includeSpamTrash === true) params.set("includeSpamTrash", "true");
    if (cursor) params.set("pageToken", cursor);

    const listRes = await gmail(`/messages?${params}`, token, deadline);
    if (!listRes.ok) {
      /* Whatever has already been read is worth returning. Failing the whole
         call would throw away every page before this one and send the caller
         back to the start of a five-year mailbox. */
      const detail = (await listRes.text()).slice(0, 400);
      if (messages.length) {
        return json({
          mailbox, inactive, pages, count: messages.length,
          nextPageToken: pageCursor ?? null,
          stoppedBecause: `Gmail list failed (${listRes.status})`,
          elapsedMs: Date.now() - started,
          messages,
        });
      }
      return json({ error: `Gmail list failed (${listRes.status})`, detail }, 502);
    }
    const list = await listRes.json();
    cursor = list.nextPageToken;
    pages++;

    const { results: batch, unfinished } = await run((list.messages || []) as { id: string }[], async ({ id }) => {
      const res = await gmail(
        `/messages/${id}?format=metadata` +
          `&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc` +
          `&metadataHeaders=Date&metadataHeaders=Subject&metadataHeaders=Reply-To` +
          `&metadataHeaders=List-Unsubscribe&metadataHeaders=Precedence` +
          `&metadataHeaders=Auto-Submitted&metadataHeaders=Return-Path`,
        token,
        deadline,
      );
      if (!res.ok) return null;
      const message = await res.json();
      const p = message.payload;
      return {
        id: message.id,
        threadId: message.threadId,
        /* labelIds carries SENT, which is how the caller tells an outbound
           reply from an inbound enquiry without a second query. */
        labels: message.labelIds || [],
        at: message.internalDate ? new Date(Number(message.internalDate)).toISOString() : null,
        from: headerOf(p, "From"),
        to: headerOf(p, "To"),
        cc: headerOf(p, "Cc"),
        replyTo: headerOf(p, "Reply-To"),
        subject: headerOf(p, "Subject"),
        /* The three headers that mark a sender as a robot. Carried rather
           than judged here, so the rules stay in one place in the caller. */
        unsubscribe: headerOf(p, "List-Unsubscribe") ? true : false,
        precedence: headerOf(p, "Precedence"),
        autoSubmitted: headerOf(p, "Auto-Submitted"),
        returnPath: headerOf(p, "Return-Path"),
        snippet: message.snippet || "",
      };
    });

    for (const row of batch) if (row) messages.push(row);

    /* The page ran out of time part-way. Hand back the token that fetched
       it, so the caller reads this page again rather than skipping the
       messages that were never reached. The caller dedupes by message id,
       so re-reading a page costs quota, not correctness. */
    if (unfinished.length) {
      cursor = pageCursor;
      break;
    }
  } while (cursor && !outOfTime());

  return json({
    mailbox,
    /* Said out loud, so a scan of a switched-off mailbox is never a silent
       one: the caller prints it and the person reading the log knows. */
    inactive,
    pages,
    count: messages.length,
    nextPageToken: cursor ?? null,
    elapsedMs: Date.now() - started,
    messages,
  });
});
