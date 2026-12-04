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
import { renderMessage } from "../../../src/lib/campaign/broadcast.ts";
import { buildOutgoing } from "../../../src/lib/sending/message.ts";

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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const env = (name: string) => Deno.env.get(name) ?? undefined;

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

  let body: { broadcastId?: string; batch?: number };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "Expected a JSON body with a broadcastId." }, 400);
  }

  if (!body.broadcastId) {
    return json({ error: "broadcastId is required." }, 400);
  }

  const db = createClient(url, serviceKey, { auth: { persistSession: false } });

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
        "provider, sending_mailbox, track_opens, track_clicks, simulated, started_at",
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
      const stop = optOutReason(recipient, contact, context.suppressed);
      if (stop) {
        await db
          .from("broadcast_recipients")
          .update({ status: "skipped", skip_reason: stop, claimed_at: null })
          .eq("id", recipient.id);
        skipped += 1;
        continue;
      }

      const rendered = renderMessage(
        { subject: broadcast.subject, body: broadcast.body, preheader: broadcast.preheader ?? undefined },
        {
          name: contact?.name ?? recipient.contact_name ?? undefined,
          email: recipient.email,
          designation: contact?.designation ?? undefined,
          roleCategory: contact?.role_category ?? undefined,
        },
        {
          name: company?.name ?? recipient.company_name ?? "",
          country: company?.country ?? "",
        },
      );

      const outgoing = buildOutgoing({
        subject: rendered.subject,
        body: rendered.body,
        preheader: rendered.preheader,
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
           days" audience would include everyone mailed today. */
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

  return { contacts, companies, suppressed };
}

/* PostgREST's in-filter is comma-separated, so a value containing a comma has
   to be quoted. Email addresses should not contain one; a malformed row in
   the database must not become a broken filter that matches nothing. */
const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;

function optOutReason(
  recipient: RecipientRow,
  contact: ContactRow | undefined,
  suppressed: Set<string>,
): string | null {
  if (!contact) return "The contact record no longer exists";
  if (contact.do_not_contact) return "Marked do-not-contact since the audience was built";

  const email = recipient.email.toLowerCase();
  const domain = email.split("@")[1] ?? "";
  if (suppressed.has(email)) return "Unsubscribed or bounced since the audience was built";
  if (domain && suppressed.has(domain)) return "Their whole domain is suppressed";

  return null;
}
