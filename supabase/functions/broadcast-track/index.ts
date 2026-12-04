/**
 * Opens, clicks and unsubscribes.
 *
 * The only part of this system a buyer's mail client ever talks to, so it is
 * public by necessity: no JWT, because a tracking pixel cannot carry one.
 * What protects it is that a recipient id is a version-4 UUID — 122 bits of
 * randomness — and that every route can do exactly one harmless thing to one
 * recipient row. There is nothing here to read: no address, no name, no list.
 *
 *   GET  /open/<recipient>.gif      a transparent pixel; counts one open
 *   GET  /click/<recipient>?u=...   records the click, then redirects
 *   GET  /unsubscribe/<recipient>   the confirmation page
 *   POST /unsubscribe/<recipient>   actually unsubscribes
 *
 * Why unsubscribing needs both a GET and a POST: corporate mail scanners and
 * link previewers fetch every URL in a message before anyone reads it. If a
 * GET removed someone from the list, a security appliance would unsubscribe
 * the whole company the moment the message arrived. So a GET only shows a
 * page with a button, and the POST behind that button does the work — which
 * is also exactly what the List-Unsubscribe-Post one-click standard
 * specifies, so Gmail's and Outlook's own unsubscribe buttons work too.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import { isSafeLinkTarget } from "../../../src/lib/sending/message.ts";

/* A 1x1 transparent GIF. Smaller than a PNG of the same thing and understood
   by every mail client ever written. */
const PIXEL = Uint8Array.from(
  atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"),
  (char) => char.charCodeAt(0),
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* Never cached: a cached pixel counts one open for a message read ten times,
   and a cached redirect stops the second click being recorded at all. */
const noStore = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
};

const pixelResponse = () =>
  new Response(PIXEL, {
    status: 200,
    headers: { ...noStore, "Content-Type": "image/gif", "Content-Length": String(PIXEL.length) },
  });

const page = (title: string, body: string, status = 200) =>
  new Response(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />` +
      `<meta name="viewport" content="width=device-width,initial-scale=1" />` +
      `<title>${title}</title><style>` +
      `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;` +
      `background:#faf9f7;color:#1a1a18;font:15px/1.6 -apple-system,BlinkMacSystemFont,` +
      `'Segoe UI',Helvetica,Arial,sans-serif;padding:24px}` +
      `main{max-width:30rem;background:#fff;border:1px solid #e3e3e0;border-radius:12px;` +
      `padding:32px}h1{margin:0 0 12px;font-size:19px;font-weight:600}` +
      `p{margin:0 0 16px;color:#44443f}button{font:inherit;font-weight:500;cursor:pointer;` +
      `background:#1a1a18;color:#fff;border:0;border-radius:8px;padding:11px 18px}` +
      `button:hover{background:#333}small{color:#6b6b66}` +
      `</style></head><body><main>${body}</main></body></html>`,
    { status, headers: { ...noStore, "Content-Type": "text/html; charset=utf-8" } },
  );

Deno.serve(async (request: Request) => {
  const url = new URL(request.url);

  /* The function name is part of the path when invoked through the gateway,
     so it is dropped before matching routes. */
  const segments = url.pathname.split("/").filter(Boolean);
  const start = segments.indexOf("broadcast-track");
  const route = start === -1 ? segments : segments.slice(start + 1);
  const [action, rawId] = route;
  const recipientId = (rawId ?? "").replace(/\.gif$/i, "");

  const projectUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!projectUrl || !serviceKey) {
    /* A broken deployment must not break the message. A pixel that fails to
       load shows as a missing image in some clients; an error page in an
       iframe-sized img tag shows as a broken one. */
    return action === "open" ? pixelResponse() : page("Unavailable", "<h1>Temporarily unavailable</h1>", 503);
  }

  if (!UUID.test(recipientId)) {
    return action === "open"
      ? pixelResponse()
      : page("Not found", "<h1>That link is not valid</h1><p>Check the address and try again.</p>", 404);
  }

  const db = createClient(projectUrl, serviceKey, { auth: { persistSession: false } });

  if (action === "open" && request.method === "GET") {
    /* Failure is swallowed on purpose, with a try rather than a .catch: a
       Supabase query builder is a thenable, not a promise, and has no catch
       method to call. An open is a nice-to-have statistic, and there is no
       version of this where a database hiccup should stop a buyer's email
       from rendering. */
    try {
      await db.rpc("record_broadcast_open", { p_recipient: recipientId });
    } catch {
      /* Nothing to do and nobody to tell: the pixel still has to be served. */
    }
    return pixelResponse();
  }

  if (action === "click" && request.method === "GET") {
    const target = url.searchParams.get("u") ?? "";

    /* Refusing anything but http and https is what stops this endpoint being
       an open redirect: without it, a cotonex-looking URL in a sent message
       could launch javascript: or data: in the reader's browser. */
    if (!isSafeLinkTarget(target)) {
      return page("Not found", "<h1>That link is not valid</h1>", 400);
    }

    const { data: recipient } = await db
      .from("broadcast_recipients")
      .select("id, broadcast_id")
      .eq("id", recipientId)
      .maybeSingle<{ id: string; broadcast_id: string }>();

    if (recipient) {
      try {
        /* The row drives the counters through apply_broadcast_click, so
           clicks are counted in exactly one place. */
        await db.from("broadcast_clicks").insert({
          broadcast_id: recipient.broadcast_id,
          recipient_id: recipient.id,
          url: target,
        });
      } catch {
        /* Recording the click is secondary. Sending the reader where they
           asked to go is not, so the redirect happens either way. */
      }
    }

    /* 302 rather than 301: a permanent redirect would be cached by the
       browser and the next click never reach us. */
    return new Response(null, { status: 302, headers: { ...noStore, Location: target } });
  }

  if (action === "unsubscribe") {
    if (request.method === "POST") {
      const { data: done, error } = await db.rpc("unsubscribe_broadcast_recipient", {
        p_recipient: recipientId,
      });

      if (error) {
        return page(
          "Unsubscribe",
          "<h1>Something went wrong</h1><p>We could not record that just now. " +
            "Please reply to the message and we will remove you by hand.</p>",
          500,
        );
      }

      return page(
        "Unsubscribed",
        `<h1>You have been unsubscribed</h1><p>${
          done === false
            ? "You were already off the list, so nothing has changed."
            : "We will not send you any more marketing email."
        }</p><p><small>This takes effect immediately and applies to every future " +
        "campaign, not just this one. If you are mid-conversation with someone here, " +
        "replying to them still works.</small></p>`,
      );
    }

    if (request.method === "GET") {
      return page(
        "Unsubscribe",
        `<h1>Stop receiving these emails?</h1>` +
          `<p>Confirm below and we will not send you any more marketing email.</p>` +
          `<form method="post"><button type="submit">Unsubscribe me</button></form>` +
          `<p style="margin-top:16px"><small>You are asked to confirm because mail ` +
          `scanners follow links automatically, and we would rather not remove you ` +
          `because of a machine.</small></p>`,
      );
    }
  }

  return page("Not found", "<h1>Not found</h1>", 404);
});
