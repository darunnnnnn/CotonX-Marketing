/**
 * The send worker.
 *
 * Sending moved out of the browser for two reasons that are not going to
 * change: a provider API key cannot be handed to a browser, and a send of
 * thirty thousand messages cannot depend on a tab staying open for the hours
 * it takes. So this is where it happens.
 *
 * It is a worker, not a job. One invocation claims a batch of due recipients,
 * sends to them at the provider's pace until its time budget runs out, writes
 * every outcome, and returns how much is left. pg_cron calls it again a minute
 * later. Nothing holds state between invocations, so a timeout, a deploy or a
 * provider outage costs one batch and not a broadcast.
 *
 * What it will not do:
 *
 *   - It will not mail someone twice. Claiming is a `for update skip locked`
 *     update in the database, so two workers running at once take different
 *     rows rather than racing for the same ones.
 *
 *   - It will not mail someone who has since opted out. The audience was
 *     frozen when the broadcast was built, possibly days ago; suppression and
 *     do-not-contact are re-checked for every batch at the moment of sending,
 *     and anyone who has left is skipped with a reason rather than mailed.
 *
 *   - It will not pretend. With no provider configured, every row is recorded
 *     exactly as it would be and the broadcast is flagged as a simulation, so
 *     no screen reports a delivery that did not happen.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { availability, chooseProvider } from "../_shared/providers.ts";
import type { ProviderChoice, ServerProvider } from "../_shared/providers.ts";
import { composeMessage } from "../../../src/lib/sending/compose.ts";

/* How long one invocation works before handing the rest back to the
   scheduler. Edge Functions are cut off at 150 seconds; stopping well short
   of that means the final batch's outcomes are always written. */
const TIME_BUDGET_MS = 110_000;

/* Claimed in small bites so that a worker killed mid-batch leaves at most
   this many rows claimed, to be released by the next run. */
const CLAIM_CHUNK = 25;

const MAX_ATTEMPTS = 3;

type BroadcastRow = {
  id: string;
  name: string;
  subject: string;
  preheader: string | null;
  body: string;
  from_name: string | null;
  from_email: string | null;
  reply_to: string | null;
  status: string;
  provider: ProviderChoice;
  sending_mailbox: string | null;
  track_opens: boolean;
  track_clicks: boolean;
  simulated: boolean;
  started_at: string | null;
  design: unknown;
};

type RecipientRow = {
  id: string;
  contact_id: string;
  email: string;
  contact_name: string | null;
  company_name: string | null;
  country_code: string | null;
  attempts: number;
};

type ContactRow = {
  id: string;
  name: string | null;
  email: string;
  designation: string | null;
  role_category: string | null;
  company_id: string | null;
  do_not_contact: boolean;
};

type CompanyRow = { id: string; name: string; country: string | null };

/* What the mailbox scan recorded about an address. Only the columns the
   merge fields and the opt-out check actually read. */
type SenderRow = Record<string, unknown> & { email: string; opted_out: boolean | null };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const env = (name: string) => Deno.env.get(name) ?? undefined;

/* The buyers moved to the ERP project, where the mailbox scan writes them.
   The broadcast tables stayed here. So the worker reads from both: the
   recipient rows and suppressions from this project, and the buyer — name,
   company, merge data and, above all, the opt-out flag — from that one.
   Created once per cold start, and only if both secrets are set. */
let marketingClient: SupabaseClient | null | undefined;
function marketingDb(): SupabaseClient | null {
  if (marketingClient !== undefined) return marketingClient;
  const url = env("MARKETING_SUPABASE_URL");
  const key = env("MARKETING_SERVICE_ROLE_KEY");
  marketingClient = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
  return marketingClient;
}

Deno.serve(async (request: Request) => {
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const url = env("SUPABASE_URL");

  if (!url || !serviceKey) {
    return json({ error: "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set." }, 500);
  }

  const providerEnv = {
    resendApiKey: env("RESEND_API_KEY"),
    serviceAccountKey: env("GOOGLE_SERVICE_ACCOUNT_KEY"),
  };

  /* A GET is the Channels screen asking what is configured. It deliberately
     reports only whether a secret is present, never its value. */
  if (request.method === "GET") {
    return json({
      available: availability(providerEnv),
      trackingBase: trackingBase(url),
    });
  }

  if (request.method !== "POST") {
    return json({ error: "Use POST to send, GET to read provider status." }, 405);
  }

  let body: { broadcastId?: string; batch?: number; test?: { to?: string } };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "Expected a JSON body with a broadcastId." }, 400);
  }

  if (!body.broadcastId) {
    return json({ error: "broadcastId is required." }, 400);
  }

  const db = createClient(url, serviceKey, { auth: { persistSession: false } });

  /* A test send. One message, to one address the person typed, with example
     merge values — and no recipient rows, no status changes, no events. A
     test that moved the broadcast's state would be a test that cannot be run
     twice, and nobody would trust it. */
  if (body.test?.to) {
    try {
      return json(await sendTest(db, body.broadcastId, body.test.to, providerEnv));
    } catch (problem: unknown) {
      return json({ error: problem instanceof Error ? problem.message : String(problem) }, 400);
    }
  }

  try {
    const result = await runSend(db, body.broadcastId, providerEnv, trackingBase(url));
    return json(result);
  } catch (problem: unknown) {
    const message = problem instanceof Error ? problem.message : String(problem);

    /* A configuration fault stops the whole broadcast rather than failing
       thirty thousand rows one at a time with the same message. Pausing
       rather than cancelling: once the secret is set, resuming is one click
       and nothing has been lost. */
    await db
      .from("broadcasts")
      .update({ status: "paused" })
      .eq("id", body.broadcastId)
      .eq("status", "sending");

    return json({ error: message, broadcastPaused: true }, 500);
  }
});

/* Only the columns a test needs. Typing the query as the full BroadcastRow
   while selecting a subset would describe fields that are not there. */
type TestRow = Pick<
  BroadcastRow,
  | "id"
  | "name"
  | "subject"
  | "preheader"
  | "body"
  | "from_name"
  | "from_email"
  | "reply_to"
  | "provider"
  | "sending_mailbox"
  | "design"
>;

/**
 * Sends one copy of the broadcast to a single address.
 *
 * Merge fields resolve to their examples rather than to a real buyer: the
 * point of a test is to check the design, and pulling a live contact into it
 * would put one buyer's name and order history into a message that then sits
 * in a shared team inbox.
 *
 * Tracking is deliberately off. A test must not add opens and clicks to the
 * campaign's figures, and the unsubscribe link in a test message must not be
 * able to remove a real recipient — with no recipient id there is nothing
 * for it to remove.
 */
async function sendTest(
  db: SupabaseClient,
  broadcastId: string,
  to: string,
  providerEnv: { resendApiKey?: string; serviceAccountKey?: string },
) {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
    throw new Error(`"${to}" is not an email address.`);
  }

  const { data: broadcast, error } = await db
    .from("broadcasts")
    .select(
      "id, name, subject, preheader, body, from_name, from_email, reply_to, provider, " +
        "sending_mailbox, design",
    )
    .eq("id", broadcastId)
    .maybeSingle<TestRow>();

  if (error) throw new Error(error.message);
  if (!broadcast) throw new Error("That broadcast no longer exists.");

  const fromAddress =
    broadcast.provider === "gmail"
      ? (broadcast.sending_mailbox ?? broadcast.from_email ?? "")
      : (broadcast.from_email ?? "");

  if (!fromAddress) throw new Error("Set the address this is sent from first.");

  const provider = chooseProvider(broadcast.provider, fromAddress, providerEnv);
  if (provider.id === "simulated") {
    throw new Error(
      "No sending provider is configured, so a test cannot actually be delivered. " +
        "Set RESEND_API_KEY or GOOGLE_SERVICE_ACCOUNT_KEY first.",
    );
  }

  const outgoing = composeMessage({
    broadcast: {
      subject: `[Test] ${broadcast.subject}`,
      body: broadcast.body,
      preheader: broadcast.preheader ?? undefined,
      fromName: broadcast.from_name ?? undefined,
      fromEmail: fromAddress,
      replyTo: broadcast.reply_to ?? undefined,
      design: broadcast.design,
    },
    contact: { name: "Aylin Demir", email: to, designation: "Head of Sourcing" },
    company: { name: "Demir Tekstil", country: "Turkey", countryCode: "TR" },
    senderName: broadcast.from_name ?? "Cotonex",
    senderAddress: fromAddress,
    senderLocation: env("BROADCAST_SENDER_LOCATION"),
  });

  const outcome = await provider.send({
    to,
    from: fromAddress,
    fromName: broadcast.from_name ?? undefined,
    replyTo: broadcast.reply_to ?? undefined,
    subject: outgoing.subject,
    text: outgoing.text,
    html: outgoing.html,
    headers: outgoing.headers,
  });

  if (!outcome.ok) throw new Error(outcome.error);
  return { test: true, to, provider: provider.id };
}

const trackingBase = (projectUrl: string) =>
  env("BROADCAST_TRACK_BASE") ?? `${projectUrl.replace(/\/$/, "")}/functions/v1/broadcast-track`;

async function runSend(
  db: SupabaseClient,
  broadcastId: string,
  providerEnv: { resendApiKey?: string; serviceAccountKey?: string },
  tracking: string,
) {
  const { data: broadcast, error } = await db
    .from("broadcasts")
    .select(
      "id, name, subject, preheader, body, from_name, from_email, reply_to, status, " +
        "provider, sending_mailbox, track_opens, track_clicks, simulated, started_at, design",
    )
    .eq("id", broadcastId)
    .maybeSingle<BroadcastRow>();

  if (error) throw new Error(`Could not read the broadcast: ${error.message}`);
  if (!broadcast) throw new Error(`No broadcast with id ${broadcastId}.`);

  /* Only a broadcast someone has started is work. A draft, a paused one and a
     cancelled one are all states where the right number of messages to send
     is zero, and silently sending a paused broadcast would be the worst bug
     this system could have. */
  if (broadcast.status !== "sending") {
    return { skipped: `Broadcast is ${broadcast.status}, not sending.`, sent: 0, failed: 0 };
  }

  /* The From address is not a free-text field for a Gmail send: Google sends
     as the mailbox being impersonated whatever the header says, so the two
     are made to agree here rather than letting the report claim an address
     the message never went out from. Either column may carry it — the
     composer writes both, older rows have only one — and whichever it is
     becomes both the address and the mailbox to impersonate. */
  const fromAddress =
    broadcast.provider === "gmail"
      ? (broadcast.sending_mailbox ?? broadcast.from_email ?? "")
      : (broadcast.from_email ?? "");

  if (!fromAddress) {
    throw new Error("This broadcast has no from address, so nothing can be sent.");
  }

  const provider = chooseProvider(broadcast.provider, fromAddress, providerEnv);
  const simulated = provider.id === "simulated";

  if (broadcast.simulated !== simulated || !broadcast.started_at) {
    await db
      .from("broadcasts")
      .update({
        simulated,
        started_at: broadcast.started_at ?? new Date().toISOString(),
      })
      .eq("id", broadcast.id);
  }

  const deadline = Date.now() + TIME_BUDGET_MS;
  const minimumGap = 1000 / provider.ratePerSecond;

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let nextSlot = Date.now();

  while (Date.now() < deadline) {
    const { data: claimed, error: claimError } = await db.rpc("claim_broadcast_recipients", {
      p_broadcast: broadcast.id,
      p_limit: CLAIM_CHUNK,
      p_max_attempts: MAX_ATTEMPTS,
    });

    if (claimError) throw new Error(`Could not claim recipients: ${claimError.message}`);

    const batch = (claimed ?? []) as RecipientRow[];
    if (batch.length === 0) break;

    const context = await loadContext(db, batch);

    for (const recipient of batch) {
      if (Date.now() >= deadline) {
        /* Out of time with rows still claimed. Handing them back now means
           the next invocation sends them immediately instead of waiting for
           the claim to go stale. */
        await db
          .from("broadcast_recipients")
          .update({ claimed_at: null, attempts: recipient.attempts - 1 })
          .eq("id", recipient.id)
          .eq("status", "pending");
        continue;
      }

      const contact = context.contacts.get(recipient.contact_id);
      const company = contact?.company_id
        ? context.companies.get(contact.company_id)
        : undefined;

      /* Re-checked here, not trusted from when the audience was built. Between
         then and now someone may have replied, unsubscribed or been marked
         do-not-contact, and the frozen recipient list does not know. */
      const known = context.intelligence.get(recipient.email.toLowerCase());
      const stop = optOutReason(recipient, contact, context.suppressed, known);
      if (stop) {
        await db
          .from("broadcast_recipients")
          .update({ status: "skipped", skip_reason: stop, claimed_at: null })
          .eq("id", recipient.id);
        skipped += 1;
        continue;
      }

      /* One composer for both send routes. A designed broadcast renders its
         blocks here; a plain one renders the letter layout. Either way the
         footer, the unsubscribe link and the pixel come from the same place
         the in-browser path uses. */
      const outgoing = composeMessage({
        broadcast: {
          subject: broadcast.subject,
          body: broadcast.body,
          preheader: broadcast.preheader ?? undefined,
          fromName: broadcast.from_name ?? undefined,
          fromEmail: fromAddress,
          replyTo: broadcast.reply_to ?? undefined,
          design: broadcast.design,
        },
        contact: {
          name: contact?.name ?? recipient.contact_name ?? undefined,
          email: recipient.email,
          designation: contact?.designation ?? undefined,
          roleCategory: contact?.role_category ?? undefined,
        },
        company: {
          name: company?.name ?? recipient.company_name ?? "",
          country: company?.country ?? "",
          countryCode: recipient.country_code ?? undefined,
        },
        intelligence: toIntelligence(known),
        senderName: broadcast.from_name ?? "Cotonex",
        senderAddress: fromAddress,
        senderLocation: env("BROADCAST_SENDER_LOCATION"),
        tracking: {
          baseUrl: tracking,
          recipientId: recipient.id,
          trackOpens: broadcast.track_opens,
          trackClicks: broadcast.track_clicks,
        },
      });

      /* Paced rather than throttled after the fact: a 429 wastes the attempt
         and on some providers counts against the quota regardless. */
      const wait = nextSlot - Date.now();
      if (wait > 0) await sleep(wait);
      nextSlot = Date.now() + minimumGap;

      const outcome = await provider.send({
        to: recipient.email,
        toName: contact?.name ?? recipient.contact_name ?? undefined,
        from: fromAddress,
        fromName: broadcast.from_name ?? undefined,
        replyTo: broadcast.reply_to ?? undefined,
        subject: outgoing.subject,
        text: outgoing.text,
        html: outgoing.html,
        headers: outgoing.headers,
      });

      if (outcome.ok) {
        const at = new Date().toISOString();
        await db
          .from("broadcast_recipients")
          .update({
            status: "sent",
            sent_at: at,
            provider_message_id: outcome.id,
            claimed_at: null,
            error: null,
          })
          .eq("id", recipient.id);

        /* The contact has to move too, or tomorrow's "not contacted in 30
           days" audience would include everyone mailed today. For a buyer
           from the new database these match no row and change nothing;
           their last-contact date comes from the next mailbox scan, which
           sees this message in the Sent folder. */
        await db
          .from("contacts")
          .update({ last_touch_at: at })
          .eq("id", recipient.contact_id);

        await db
          .from("contacts")
          .update({ status: "introduction_sent" })
          .eq("id", recipient.contact_id)
          .eq("status", "never_contacted");

        await db.from("outreach_events").insert({
          contact_id: recipient.contact_id,
          channel: "email",
          type: "sent",
          at,
          detail: `Broadcast: ${broadcast.name}`,
        });

        sent += 1;
      } else if (outcome.retryable && recipient.attempts < MAX_ATTEMPTS) {
        /* Left pending with the claim released, so the next invocation picks
           it up. The attempt has been counted, so this cannot loop forever. */
        await db
          .from("broadcast_recipients")
          .update({ claimed_at: null, error: outcome.error })
          .eq("id", recipient.id);
      } else {
        await db
          .from("broadcast_recipients")
          .update({ status: "failed", error: outcome.error, claimed_at: null })
          .eq("id", recipient.id);
        failed += 1;
      }
    }
  }

  const { count: remaining } = await db
    .from("broadcast_recipients")
    .select("id", { count: "exact", head: true })
    .eq("broadcast_id", broadcast.id)
    .eq("status", "pending")
    .lt("attempts", MAX_ATTEMPTS);

  const left = remaining ?? 0;

  if (left === 0) {
    await db
      .from("broadcasts")
      .update({ status: "sent", completed_at: new Date().toISOString() })
      .eq("id", broadcast.id)
      .eq("status", "sending");
  }

  return { sent, failed, skipped, remaining: left, simulated, provider: provider.label };
}

/**
 * Everything the batch needs, in three queries rather than three per message.
 *
 * The suppression list is fetched for these addresses only. Pulling the whole
 * table would work today and stop working at the point where it matters.
 */
async function loadContext(db: SupabaseClient, batch: RecipientRow[]) {
  const contactIds = [...new Set(batch.map((row) => row.contact_id))];
  const emails = [...new Set(batch.map((row) => row.email.toLowerCase()))];
  const domains = [...new Set(emails.map((address) => address.split("@")[1]).filter(Boolean))];

  const { data: contactRows } = await db
    .from("contacts")
    .select("id, name, email, designation, role_category, company_id, do_not_contact")
    .in("id", contactIds);

  const contacts = new Map<string, ContactRow>(
    ((contactRows ?? []) as ContactRow[]).map((row) => [row.id, row]),
  );

  const companyIds = [
    ...new Set(
      [...contacts.values()].map((row) => row.company_id).filter((id): id is string => Boolean(id)),
    ),
  ];

  const { data: companyRows } = companyIds.length
    ? await db.from("companies").select("id, name, country").in("id", companyIds)
    : { data: [] as CompanyRow[] };

  const companies = new Map<string, CompanyRow>(
    ((companyRows ?? []) as CompanyRow[]).map((row) => [row.id, row]),
  );

  /* The scan's view of these buyers: the opt-out flag, and everything the
     merge fields personalise from. Without it the worker would send the
     fallback text for every field outside the contact row, and — worse —
     would mail a buyer who has asked in writing to be left alone. */
  const { data: senderRows } = await db
    .from("discovered_senders")
    .select(
      "email, opted_out, stage, stage_tags, product_interests, materials, certifications, " +
        "specifications, samples, quotations, orders, next_action, lead_source, website, city, " +
        "address, whatsapp, company_type, other_emails, last_subject, summary, " +
        "first_contact_at, last_message_at, last_reply_at, thread_count, mails, enquiries",
    )
    .in("email", emails);

  const intelligence = new Map<string, SenderRow>(
    ((senderRows ?? []) as SenderRow[]).map((row) => [String(row.email).toLowerCase(), row]),
  );

  await mergeMarketingBuyers(contactIds, emails, contacts, companies, intelligence);

  const { data: suppressionRows } = await db
    .from("suppressions")
    .select("value, scope")
    .or(
      [
        emails.length ? `value.in.(${emails.map(quote).join(",")})` : null,
        domains.length ? `value.in.(${domains.map(quote).join(",")})` : null,
      ]
        .filter(Boolean)
        .join(","),
    );

  const suppressed = new Set(
    ((suppressionRows ?? []) as { value: string; scope: string }[]).map((row) =>
      row.value.toLowerCase(),
    ),
  );

  return { contacts, companies, suppressed, intelligence };
}

/**
 * Recipients chosen from the new buyer database carry a marketing_buyers id
 * as their contact_id, which the old contacts table has never heard of.
 * Without this, every one of them was skipped as "the contact record no
 * longer exists" — nothing would ever send.
 *
 * The opt-out flag is the reason this has to be read at send time rather
 * than trusted from when the audience was built: a buyer who wrote "please
 * remove me" yesterday must not be mailed today. It is copied onto both the
 * contact (do_not_contact) and the intelligence row (opted_out), so either
 * check in optOutReason stops the send.
 *
 * If the buyer database is not configured, nothing is added, and those
 * recipients are skipped as before: failing closed, never open.
 */
async function mergeMarketingBuyers(
  contactIds: string[],
  emails: string[],
  contacts: Map<string, ContactRow>,
  companies: Map<string, CompanyRow>,
  intelligence: Map<string, SenderRow>,
) {
  const mdb = marketingDb();
  if (!mdb) return;

  const missing = contactIds.filter((id) => !contacts.has(id));
  const filters = [
    missing.length ? `id.in.(${missing.map(quote).join(",")})` : null,
    emails.length ? `email.in.(${emails.map(quote).join(",")})` : null,
  ].filter(Boolean);
  if (filters.length === 0) return;

  const { data, error } = await mdb
    .from("marketing_buyers")
    .select(
      "id, email, full_name, designation, company_id, opted_out, stage, stage_tags, products, " +
        "product_categories, materials, certifications, other_specs, next_action, source, whatsapp, " +
        "other_emails, last_subject, summary, first_contact_at, last_email_at, last_reply_at, " +
        "thread_count, message_count, inbound_count, " +
        "marketing_companies(id, name, country, city, address, website, company_type)",
    )
    .or(filters.join(","));

  /* A read failure here must stop the batch, not let it send blind: the
     opt-out flag is in these rows. */
  if (error) throw new Error(`Could not read the buyer database: ${error.message}`);

  for (const row of (data ?? []) as Record<string, any>[]) {
    const company = row.marketing_companies as Record<string, any> | null;
    if (company?.id && !companies.has(company.id)) {
      companies.set(company.id, { id: company.id, name: company.name ?? "", country: company.country ?? null });
    }

    if (!contacts.has(row.id)) {
      contacts.set(row.id, {
        id: row.id,
        name: row.full_name ?? null,
        email: row.email,
        designation: row.designation ?? null,
        role_category: null,
        company_id: company?.id ?? null,
        do_not_contact: row.opted_out === true,
      });
    }

    const email = String(row.email).toLowerCase();
    const prior = intelligence.get(email);
    intelligence.set(email, {
      ...(prior ?? {}),
      email,
      /* Either source saying "stop" is enough. */
      opted_out: row.opted_out === true || prior?.opted_out === true,
      stage: row.stage,
      stage_tags: row.stage_tags,
      product_interests: [...(row.product_categories ?? []), ...(row.products ?? [])],
      materials: row.materials,
      certifications: row.certifications,
      specifications: row.other_specs,
      next_action: row.next_action,
      lead_source: row.source,
      website: company?.website,
      city: company?.city,
      address: company?.address,
      whatsapp: row.whatsapp,
      company_type: company?.company_type,
      other_emails: row.other_emails,
      last_subject: row.last_subject,
      summary: row.summary,
      first_contact_at: row.first_contact_at,
      last_message_at: row.last_email_at,
      last_reply_at: row.last_reply_at,
      thread_count: row.thread_count,
      mails: row.message_count,
      enquiries: row.inbound_count,
    });
  }
}

/* snake_case row to the camelCase shape the merge catalogue reads. */
function toIntelligence(row: SenderRow | undefined) {
  if (!row) return undefined;
  const list = (value: unknown) => (Array.isArray(value) ? (value as string[]) : undefined);
  const rows = (value: unknown) => (Array.isArray(value) ? (value as unknown[]) : undefined);
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const num = (value: unknown) => (typeof value === "number" ? value : undefined);

  return {
    stage: text(row.stage) as never,
    stageTags: list(row.stage_tags) as never,
    productInterests: list(row.product_interests),
    materials: list(row.materials),
    certifications: list(row.certifications),
    specifications: list(row.specifications),
    samples: rows(row.samples),
    quotations: rows(row.quotations),
    orders: rows(row.orders),
    nextAction: (row.next_action ?? undefined) as never,
    leadSource: text(row.lead_source) as never,
    website: text(row.website),
    city: text(row.city),
    address: text(row.address),
    whatsapp: text(row.whatsapp),
    companyType: text(row.company_type),
    otherEmails: list(row.other_emails),
    lastSubject: text(row.last_subject),
    summary: text(row.summary),
    firstContactAt: text(row.first_contact_at),
    lastMessageAt: text(row.last_message_at),
    lastReplyAt: text(row.last_reply_at),
    threadCount: num(row.thread_count),
    mails: num(row.mails),
    enquiries: num(row.enquiries),
    optedOut: row.opted_out === true,
  };
}

/* PostgREST's in-filter is comma-separated, so a value containing a comma has
   to be quoted. Email addresses should not contain one; a malformed row in
   the database must not become a broken filter that matches nothing. */
const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;

function optOutReason(
  recipient: RecipientRow,
  contact: ContactRow | undefined,
  suppressed: Set<string>,
  known?: SenderRow,
): string | null {
  /* Absolute, and checked before anything else: the migration calls an
     opt-out "absolute" and the campaign code has to mean it. */
  if (known?.opted_out === true) return "Asked us in writing to stop";
  if (!contact) return "The contact record no longer exists";
  if (contact.do_not_contact) return "Marked do-not-contact since the audience was built";

  const email = recipient.email.toLowerCase();
  const domain = email.split("@")[1] ?? "";
  if (suppressed.has(email)) return "Unsubscribed or bounced since the audience was built";
  if (domain && suppressed.has(domain)) return "Their whole domain is suppressed";

  return null;
}
