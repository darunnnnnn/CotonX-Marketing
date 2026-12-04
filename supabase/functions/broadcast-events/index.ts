/**
 * What Resend tells us afterwards.
 *
 * Deliveries, bounces and spam complaints are facts only the provider knows,
 * and they are the facts that matter most: a bounce rate climbing past a few
 * percent is how a sending domain gets itself blocked, and a complaint is a
 * person who has to be taken off the list whatever the footer link says.
 *
 * Opens and clicks are deliberately *not* taken from here, even though Resend
 * can report them. They are measured by our own pixel and redirect instead,
 * so that the numbers mean the same thing whichever provider a broadcast went
 * out through — and so that enabling Resend's own tracking cannot silently
 * double every count. Leave link and open tracking switched off in the Resend
 * dashboard.
 *
 * This endpoint is public because a webhook cannot carry a JWT. What stands in
 * for authentication is the Svix signature Resend puts on every request, which
 * is verified below before the body is so much as parsed as an event. Without
 * a configured signing secret, nothing is accepted at all: an unauthenticated
 * webhook that writes to the database would let anyone mark any address as
 * bounced, which would quietly delete people from every future audience.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/* Resend's events, mapped to the three things we record. Anything absent from
   this table is acknowledged and ignored rather than guessed at. */
const EVENTS: Record<string, "delivered" | "bounced" | "complained"> = {
  "email.delivered": "delivered",
  "email.bounced": "bounced",
  "email.complained": "complained",
};

type ResendEvent = {
  type?: string;
  created_at?: string;
  data?: { email_id?: string };
};

/**
 * Verifies a Svix signature, which is what Resend signs its webhooks with.
 *
 * The signed content is `id.timestamp.body`, HMAC-SHA256 with the secret that
 * follows the `whsec_` prefix, base64. A request may carry several signatures
 * during a secret rotation, so any one matching is enough.
 *
 * The timestamp is checked as well as the signature. Without that, a valid
 * request captured once could be replayed forever.
 */
async function signatureValid(
  secret: string,
  headers: Headers,
  body: string,
): Promise<{ ok: true } | { ok: false; why: string }> {
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signatures = headers.get("svix-signature");

  if (!id || !timestamp || !signatures) {
    return { ok: false, why: "The request carries no Svix signature headers." };
  }

  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > 300) {
    return { ok: false, why: "The signature timestamp is too old or not a number." };
  }

  const raw = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const keyBytes = Uint8Array.from(atob(raw), (char) => char.charCodeAt(0));

  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );

  let binary = "";
  for (const byte of new Uint8Array(mac)) binary += String.fromCharCode(byte);
  const expected = btoa(binary);

  /* Each entry is `v1,<base64>`; only v1 exists today. */
  const offered = signatures
    .split(" ")
    .map((entry) => entry.split(",", 2))
    .filter(([version]) => version === "v1")
    .map(([, value]) => value);

  return offered.some((candidate) => timingSafeEqual(candidate, expected))
    ? { ok: true }
    : { ok: false, why: "No offered signature matched." };
}

/* Compared in constant time so that a wrong signature cannot be refined one
   character at a time by measuring how long the rejection took. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") {
    return json({ error: "Webhooks are POSTed." }, 405);
  }

  const secret = Deno.env.get("RESEND_WEBHOOK_SECRET");
  const projectUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!secret) {
    return json(
      {
        error:
          "RESEND_WEBHOOK_SECRET is not set, so webhooks cannot be authenticated and none " +
          "are accepted. Set it to the signing secret shown when the webhook was created.",
      },
      503,
    );
  }

  if (!projectUrl || !serviceKey) {
    return json({ error: "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set." }, 500);
  }

  /* Read as text, not JSON: the signature covers the exact bytes, and
     re-serialising a parsed object would not reproduce them. */
  const body = await request.text();

  const verified = await signatureValid(secret, request.headers, body);
  if (!verified.ok) {
    return json({ error: `Rejected: ${verified.why}` }, 401);
  }

  let event: ResendEvent;
  try {
    event = JSON.parse(body) as ResendEvent;
  } catch {
    return json({ error: "Body is not JSON." }, 400);
  }

  const kind = EVENTS[event.type ?? ""];
  const messageId = event.data?.email_id;

  /* Acknowledged, not rejected. A 4xx makes the provider retry an event we
     have decided not to act on, and keep retrying for days. */
  if (!kind || !messageId) {
    return json({ ignored: event.type ?? "unknown" });
  }

  const db = createClient(projectUrl, serviceKey, { auth: { persistSession: false } });

  const { data: applied, error } = await db.rpc("record_broadcast_delivery", {
    p_message_id: messageId,
    p_event: kind,
    p_at: event.created_at ?? new Date().toISOString(),
  });

  if (error) {
    /* A real failure on our side: a 500 asks the provider to send it again,
       which is what we want for a fact we do not yet have. */
    return json({ error: error.message }, 500);
  }

  /* An unknown message id is normal: providers replay events, including for
     sends whose broadcast has since been deleted. */
  return json({ applied: applied === true, event: kind });
});
