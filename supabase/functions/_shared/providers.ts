/**
 * The two ways a message actually leaves the building.
 *
 * Both sit behind one interface, so the send worker contains no provider
 * conditionals beyond choosing which one to construct. Picking between them
 * is a decision about the audience, not about the code:
 *
 *   Gmail   impersonates a real cotonex.com mailbox through the service
 *           account's domain-wide delegation. Best for people who already
 *           know us -- the message comes from the address they have always
 *           replied to, and the reply lands back in that mailbox. Workspace
 *           caps bulk sending near 2,000 recipients a day, and complaints
 *           count against cotonex.com itself, the same domain the live
 *           customer mail uses.
 *
 *   Resend  sends through a verified sending subdomain over an HTTP API. Best
 *           for volume and for anyone who has not heard from us recently: a
 *           complaint damages the subdomain's reputation, not the domain the
 *           business runs on, and delivery, open, click and bounce events come
 *           back as webhooks.
 *
 * Neither is configured by default, and when neither is, nothing is sent and
 * the broadcast is marked as a simulation.
 */

import { getAccessToken, GMAIL_SEND, loadServiceAccount } from "./google-auth.ts";
import type { ServiceAccount } from "./google-auth.ts";
import { base64Url, buildMimeMessage } from "../../../src/lib/sending/mime.ts";

export type ServerSendRequest = {
  to: string;
  toName?: string;
  from: string;
  fromName?: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
};

export type ServerSendResult =
  | { ok: true; id: string }
  | { ok: false; error: string; retryable: boolean };

export interface ServerProvider {
  readonly id: "resend" | "gmail" | "simulated";
  readonly label: string;
  /**
   * How many messages a second this provider will accept without complaining.
   * The worker paces itself to this rather than discovering the limit by
   * being rate-limited, because a 429 wastes the attempt and, on some
   * providers, counts against the quota anyway.
   */
  readonly ratePerSecond: number;
  send(request: ServerSendRequest): Promise<ServerSendResult>;
}

/** HTTP statuses worth trying again: the fault is transient or theirs. */
const retryableStatus = (status: number) =>
  status === 408 || status === 429 || status >= 500;

/* --------------------------------------------------------------- Resend -- */

export function resendProvider(apiKey: string): ServerProvider {
  return {
    id: "resend",
    label: "Resend",
    /* The documented default is two requests a second. */
    ratePerSecond: 2,

    async send(request: ServerSendRequest): Promise<ServerSendResult> {
      try {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: request.fromName ? `${request.fromName} <${request.from}>` : request.from,
            to: [request.to],
            subject: request.subject,
            html: request.html,
            text: request.text,
            reply_to: request.replyTo,
            headers: request.headers,
          }),
        });

        const payload = (await response.json().catch(() => ({}))) as {
          id?: string;
          message?: string;
          name?: string;
        };

        if (!response.ok || !payload.id) {
          return {
            ok: false,
            error: payload.message ?? payload.name ?? `Resend returned ${response.status}`,
            retryable: retryableStatus(response.status),
          };
        }

        return { ok: true, id: payload.id };
      } catch (problem: unknown) {
        /* A thrown fetch is a network fault, which is always worth retrying. */
        return {
          ok: false,
          error: problem instanceof Error ? problem.message : String(problem),
          retryable: true,
        };
      }
    },
  };
}

/* ---------------------------------------------------------------- Gmail -- */

/**
 * @param mailbox the cotonex.com address to send as. The service account must
 *                be granted the send scope for the domain in the Admin
 *                console, or every call fails with a message saying so.
 */
export function gmailProvider(account: ServiceAccount, mailbox: string): ServerProvider {
  return {
    id: "gmail",
    label: `Gmail (${mailbox})`,
    /* Gmail's per-user send rate is generous but its daily cap is not. Two a
       second keeps well clear of the burst limits that trigger a temporary
       block, which on Gmail lasts hours and cannot be appealed. */
    ratePerSecond: 2,

    async send(request: ServerSendRequest): Promise<ServerSendResult> {
      try {
        const token = await getAccessToken(account, mailbox, GMAIL_SEND);

        const raw = base64Url(
          buildMimeMessage({
            from: request.from,
            fromName: request.fromName,
            to: request.to,
            toName: request.toName,
            replyTo: request.replyTo,
            subject: request.subject,
            text: request.text,
            html: request.html,
            headers: request.headers,
          }),
        );

        const response = await fetch(
          "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ raw }),
          },
        );

        const payload = (await response.json().catch(() => ({}))) as {
          id?: string;
          error?: { message?: string; status?: string };
        };

        if (!response.ok || !payload.id) {
          const detail = payload.error?.message ?? `Gmail returned ${response.status}`;
          /* 403 from Gmail is usually a rate limit rather than a permission
             problem, and the two have to be told apart: one is worth retrying
             in a minute and the other will never succeed. */
          const rateLimited =
            response.status === 403 && /rate|quota|limit/i.test(payload.error?.message ?? "");
          return {
            ok: false,
            error: detail,
            retryable: retryableStatus(response.status) || rateLimited,
          };
        }

        return { ok: true, id: payload.id };
      } catch (problem: unknown) {
        return {
          ok: false,
          error: problem instanceof Error ? problem.message : String(problem),
          /* A delegation failure throws with a long explanatory message and
             will fail identically next time; a network fault will not. */
          retryable: !/delegation|impersonation/i.test(
            problem instanceof Error ? problem.message : "",
          ),
        };
      }
    },
  };
}

/* ------------------------------------------------------------ simulated -- */

/**
 * What runs when no provider is configured.
 *
 * It reports success so that the queue, the per-recipient report and the
 * country breakdown all behave exactly as they will in production, and the
 * broadcast is flagged `simulated` so that not one screen presents those
 * numbers as real deliveries.
 */
export function simulatedProvider(): ServerProvider {
  return {
    id: "simulated",
    label: "Simulated (nothing is sent)",
    /* No network, so the only reason to pace is to keep the progress bar
       legible rather than finishing instantly and looking like a no-op. */
    ratePerSecond: 50,
    send: (request) =>
      Promise.resolve({ ok: true, id: `simulated-${base64Url(request.to).slice(0, 18)}` }),
  };
}

/* --------------------------------------------------------------- choice -- */

export type ProviderChoice = "resend" | "gmail" | null;

export type ProviderEnvironment = {
  resendApiKey?: string;
  serviceAccountKey?: string;
};

export type ProviderAvailability = {
  resend: boolean;
  gmail: boolean;
};

export function availability(env: ProviderEnvironment): ProviderAvailability {
  return {
    resend: Boolean(env.resendApiKey),
    gmail: Boolean(env.serviceAccountKey),
  };
}

/**
 * Builds the provider a broadcast asked for.
 *
 * A broadcast that names a provider which is not configured is not quietly
 * downgraded to a simulation — that would present a failure as a success. It
 * throws, and the send stops with a message naming what is missing.
 */
export function chooseProvider(
  choice: ProviderChoice,
  mailbox: string | null,
  env: ProviderEnvironment,
): ServerProvider {
  if (choice === "resend") {
    if (!env.resendApiKey) {
      throw new Error(
        "This broadcast is set to send through Resend, but RESEND_API_KEY is not set in the " +
          "Edge Function secrets.",
      );
    }
    return resendProvider(env.resendApiKey);
  }

  if (choice === "gmail") {
    if (!mailbox) {
      throw new Error("A Gmail send needs the mailbox it goes out as, and none is set.");
    }
    if (!env.serviceAccountKey) {
      throw new Error(
        "This broadcast is set to send through Gmail, but GOOGLE_SERVICE_ACCOUNT_KEY is not set " +
          "in the Edge Function secrets.",
      );
    }
    return gmailProvider(loadServiceAccount(env.serviceAccountKey), mailbox);
  }

  return simulatedProvider();
}
