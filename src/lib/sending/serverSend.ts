/**
 * Handing a send to the server.
 *
 * The browser's job in a real send is small and ends quickly: save the
 * broadcast, freeze the recipient list, mark it as sending, and tell the
 * worker there is work. After that the tab can be closed. pg_cron pokes the
 * worker every minute until the last recipient is done, so progress does not
 * depend on anyone watching.
 *
 * This is a deliberate change of shape from the in-browser loop that came
 * before it, which could not survive a closed tab and could not be given an
 * API key. The old loop still exists for the seed-data mode, where there is no
 * server to hand anything to — see sendBroadcast in broadcastSender.ts.
 */

import { supabase } from "../supabase";
import type { Broadcast, Id, SendProvider } from "../domain/types";

export type ProviderAvailability = {
  /** A Resend API key is present in the Edge Function secrets. */
  resend: boolean;
  /** The Google service account key is present, so Gmail sending can be tried. */
  gmail: boolean;
};

export type SendingStatus = {
  available: ProviderAvailability;
  /** Where the open, click and unsubscribe endpoints live. */
  trackingBase: string;
};

export type SendTick = {
  sent: number;
  failed: number;
  skipped: number;
  remaining: number;
  simulated: boolean;
  provider: string;
  skippedReason?: string;
};

/**
 * What the server will let us send with.
 *
 * Asked of the server rather than inferred from anything in the browser,
 * because the keys live in the Edge Function's secrets and that is the only
 * place that knows. Returns both false if the function is not deployed yet,
 * which is the honest answer in that case.
 */
export async function readSendingStatus(): Promise<SendingStatus> {
  const { data, error } = await supabase.functions.invoke<SendingStatus>("broadcast-send", {
    method: "GET",
  });

  if (error || !data) {
    return { available: { resend: false, gmail: false }, trackingBase: "" };
  }
  return data;
}

/**
 * Starts, or resumes, the sending of one broadcast.
 *
 * Safe to call again at any time. The worker claims only rows nobody else
 * holds, so a second call while the first is still running sends the next
 * batch rather than repeating the last one.
 */
export async function runSendNow(broadcastId: Id, batch = 50): Promise<SendTick> {
  const { data, error } = await supabase.functions.invoke<
    SendTick & { error?: string; skipped?: string }
  >("broadcast-send", {
    body: { broadcastId, batch },
  });

  if (error) {
    /* functions.invoke hides the response body behind a generic message, and
       the body is where the useful half of the explanation lives. */
    const detail = await detailOf(error);
    throw new Error(detail ?? error.message);
  }

  if (!data) throw new Error("The send worker returned nothing.");
  if (typeof data.skipped === "string") {
    return {
      sent: 0,
      failed: 0,
      skipped: 0,
      remaining: 0,
      simulated: false,
      provider: "",
      skippedReason: data.skipped,
    };
  }

  return data;
}

/**
 * Sends one copy of a broadcast to a single address.
 *
 * Returns the problem as a string rather than throwing: the caller is a
 * button in the designer, and every outcome it can report is something the
 * person can read and act on — a missing from address, no provider
 * configured, a provider that refused the address. None of those is
 * exceptional enough to unwind the editor.
 */
export async function sendTestEmail(broadcastId: Id, to: string): Promise<string | undefined> {
  try {
    const { data, error } = await supabase.functions.invoke<{ error?: string; test?: boolean }>(
      "broadcast-send",
      { body: { broadcastId, test: { to } } },
    );

    if (error) {
      const detail = await detailOf(error);
      return detail ?? error.message;
    }
    if (data?.error) return data.error;
    if (!data?.test) return "The worker did not confirm the test was sent.";
    return undefined;
  } catch (problem: unknown) {
    return problem instanceof Error ? problem.message : String(problem);
  }
}

export type SchedulerStatus = {
  /** The project URL and service key are in Vault, so the dispatcher can run. */
  secretsSet: boolean;
  /** The every-minute cron entry exists. */
  cronScheduled: boolean;
  schedule?: string;
};

/**
 * Whether unattended sending is wired up.
 *
 * Both answers live in places a signed-in user cannot read — Vault and
 * cron.job — so the database answers the question through a function instead
 * of exposing either. Without this, the Channels screen could only guess, and
 * a scheduled broadcast that will never go out would look fine.
 */
export async function readSchedulerStatus(): Promise<SchedulerStatus> {
  /* Cast for the same reason broadcastRepository declares its row types by
     hand: database.types.ts is generated from a running local database, and
     this function landed before anyone had one, so the generated type does
     not know it exists yet. Regenerating with `npm run db:types` makes the
     cast unnecessary and nothing else has to change. */
  const client = supabase as unknown as {
    rpc(name: string): PromiseLike<{ data: unknown; error: { message: string } | null }>;
  };

  const { data, error } = await client.rpc("broadcast_sending_ready");

  if (error || !data) return { secretsSet: false, cronScheduled: false };

  const row = (Array.isArray(data) ? data[0] : data) as
    | { secrets_set: boolean; cron_scheduled: boolean; cron_schedule: string | null }
    | undefined;

  return {
    secretsSet: row?.secrets_set ?? false,
    cronScheduled: row?.cron_scheduled ?? false,
    schedule: row?.cron_schedule ?? undefined,
  };
}

async function detailOf(error: unknown): Promise<string | undefined> {
  const context = (error as { context?: Response }).context;
  if (!context || typeof context.json !== "function") return undefined;
  try {
    const body = (await context.json()) as { error?: string };
    return body.error;
  } catch {
    return undefined;
  }
}

/**
 * Whether this broadcast is in a state the server can act on, and what is
 * missing if it is not.
 *
 * Checked in the browser so the person composing is told before they press
 * send, not by a failure afterwards. The worker enforces the same rules
 * independently — this is courtesy, not security.
 */
export function providerProblems(
  broadcast: Pick<Broadcast, "provider" | "sendingMailbox" | "fromEmail">,
  available: ProviderAvailability,
): string[] {
  const problems: string[] = [];
  const provider: SendProvider | undefined = broadcast.provider;

  if (!provider) {
    problems.push("Choose how this goes out: through Resend, or from one of our mailboxes.");
    return problems;
  }

  if (provider === "resend" && !available.resend) {
    problems.push(
      "Resend is selected but no API key is configured on the server, so nothing would be sent.",
    );
  }

  if (provider === "gmail") {
    const mailbox = broadcast.sendingMailbox ?? broadcast.fromEmail;
    if (!mailbox) {
      problems.push("Say which mailbox this is sent from.");
    } else if (!/@cotonex\.com$/i.test(mailbox)) {
      /* The delegation grant covers one domain. An address outside it fails
         at Google with an error that reads like a permissions bug. */
      problems.push(
        `${mailbox} is not a cotonex.com address. Gmail sending impersonates one of our own ` +
          "mailboxes, so the from address has to be one of them.",
      );
    }
    if (!available.gmail) {
      problems.push(
        "Gmail is selected but the Google service account key is not configured on the server.",
      );
    }
  }

  return problems;
}
