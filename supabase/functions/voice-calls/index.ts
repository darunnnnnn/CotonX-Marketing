/**
 * Everything the app asks of the calling pipeline.
 *
 *   GET                        what is configured (names of missing secrets only)
 *   POST {action: "script"}    draft a script from the brief
 *   POST {action: "test"}      ring one number with the script on screen
 *   POST {action: "dispatch"}  ring as many waiting people as there are free
 *                              lines; pg_cron repeats this every minute
 *
 * Calls cost money, so only a signed-in marketing user or the scheduler may
 * use it. The anon key alone is not enough.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { nextCallingTime, isCallingHour } from "../../../src/lib/voice/countries.ts";
import { scriptRequest, templateScript } from "../../../src/lib/voice/script.ts";
import { callRequest, readReport, VAPI_CALL_URL } from "../../../src/lib/voice/vapi.ts";
import { toDialNumber } from "../../../src/lib/voice/phone.ts";
import type { CallBrief, CallCampaign, CallRecipient } from "../../../src/lib/voice/types.ts";
import { env, geminiJson, missingSettings, recordReport, vapiSettings } from "../_shared/voice.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

/** A fault in our setup rather than in one number: stop the whole campaign. */
class SetupError extends Error {}

async function allowed(request: Request): Promise<boolean> {
  const header = request.headers.get("Authorization") ?? "";
  if (header === `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`) return true;
  const asUser = createClient(env("SUPABASE_URL")!, env("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false },
    global: { headers: { Authorization: header } },
  });
  const { data } = await asUser.rpc("can_write");
  return data === true;
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (!(await allowed(request))) return json({ error: "Sign in with a marketing account." }, 401);

  if (request.method === "GET") {
    return json({ missing: missingSettings(), scriptModel: Boolean(env("GEMINI_API_KEY")) });
  }

  const db = createClient(env("SUPABASE_URL")!, env("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const body = await request.json().catch(() => ({}));

  try {
    if (body.action === "script") return json(await draft(body.brief as CallBrief));
    if (body.action === "test") return json(await testCall(body.campaign as CallCampaign, body.phone, body.name));
    if (body.action === "dispatch") return json(await dispatch(db, body.campaignId));
    return json({ error: "Unknown action." }, 400);
  } catch (problem) {
    const message = problem instanceof Error ? problem.message : String(problem);
    if (problem instanceof SetupError && body.campaignId && body.action === "dispatch") {
      await db
        .from("call_campaigns")
        .update({ status: "paused", last_error: message })
        .eq("id", body.campaignId);
    }
    return json({ error: message }, 400);
  }
});

async function draft(brief: CallBrief) {
  if (!brief?.purpose?.trim()) throw new Error("Say what the calls are about first.");
  const answer = await geminiJson(scriptRequest(brief));
  const opening = answer?.opening_line;
  const steps = answer?.instructions;
  if (typeof opening === "string" && (typeof steps === "string" || Array.isArray(steps))) {
    return {
      opening_line: opening,
      instructions: Array.isArray(steps) ? steps.join("\n") : steps,
      source: "ai",
    };
  }
  return { ...templateScript(brief), source: "template" };
}

async function campaignById(db: SupabaseClient, id: string): Promise<CallCampaign> {
  const { data, error } = await db.from("call_campaigns").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("That campaign no longer exists.");
  return data as CallCampaign;
}

async function placeCall(body: unknown, apiKey: string) {
  const response = await fetch(VAPI_CALL_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) return { ok: false as const, status: response.status, error: text.slice(0, 400) };
  return { ok: true as const, id: JSON.parse(text).id as string };
}

async function testCall(campaign: CallCampaign, rawPhone: string, name?: string) {
  const missing = missingSettings();
  if (missing.length) throw new Error(`Calling is not set up yet. Missing: ${missing.join(", ")}.`);
  const number = toDialNumber(rawPhone ?? "");
  if (!number) throw new Error("Give the number with its country code, e.g. +91 98765 43210.");

  if (!campaign?.opening_line?.trim()) throw new Error("There is no script to test yet.");
  const settings = vapiSettings();
  const outcome = await placeCall(
    callRequest(
      { ...campaign, max_minutes: Math.min(campaign.max_minutes || 3, 5) },
      { name, phone: number.phone }, settings,
      { test: "true" },
    ),
    settings.apiKey,
  );
  if (!outcome.ok) throw new Error(`The calling service refused (${outcome.status}): ${outcome.error}`);
  return { called: number.phone, callId: outcome.id };
}

/* The buyers live in the ERP project. Their opt-out is checked at the moment
   of dialling, not trusted from when the list was made. */
async function optedOutBuyers(buyerIds: string[]): Promise<Set<string>> {
  if (!buyerIds.length) return new Set();
  const url = env("MARKETING_SUPABASE_URL");
  const key = env("MARKETING_SERVICE_ROLE_KEY");
  if (!url || !key) {
    throw new SetupError(
      "Set MARKETING_SUPABASE_URL and MARKETING_SERVICE_ROLE_KEY so opt-outs can be checked.",
    );
  }
  const marketing = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await marketing
    .from("marketing_buyers")
    .select("id, email, opted_out")
    .in("id", buyerIds);
  if (error) throw new Error(error.message);
  const buyers = (data ?? []) as { id: string; email: string; opted_out: boolean | null }[];
  const suppressed = await marketing
    .from("marketing_suppressions")
    .select("email")
    .in("email", buyers.map((buyer) => buyer.email));
  if (suppressed.error) throw new Error(suppressed.error.message);
  const emails = new Set((suppressed.data ?? []).map((row) => String(row.email).toLowerCase()));
  return new Set(
    buyers
      .filter((buyer) => buyer.opted_out || emails.has(buyer.email.toLowerCase()))
      .map((buyer) => buyer.id),
  );
}

/* A report that never arrived would hold a line for ever. Ask for it. */
async function reconcile(db: SupabaseClient, campaignId: string, apiKey: string) {
  const { data } = await db
    .from("call_recipients")
    .select("provider_call_id")
    .eq("campaign_id", campaignId)
    .eq("status", "calling")
    .not("provider_call_id", "is", null)
    .lt("claimed_at", new Date(Date.now() - 16 * 60_000).toISOString());

  for (const row of data ?? []) {
    const response = await fetch(`${VAPI_CALL_URL}/${row.provider_call_id}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!response.ok) continue;
    const call = await response.json();
    const report = call.status === "ended" ? readReport(call) : null;
    if (report) await recordReport(db, report);
  }
}

async function dispatch(db: SupabaseClient, campaignId: string) {
  const campaign = await campaignById(db, campaignId);
  if (campaign.status !== "running") return { skipped: `Campaign is ${campaign.status}.` };

  const simulated = missingSettings().length > 0;
  /* A campaign that has dialled real people must not finish as a pretence
     because a secret went missing half way. */
  if (simulated && !campaign.simulated) {
    const { count } = await db
      .from("call_recipients")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId)
      .not("provider_call_id", "is", null);
    if (count) throw new SetupError(`Missing: ${missingSettings().join(", ")}.`);
  }
  await db.from("call_campaigns").update({ simulated, last_error: null }).eq("id", campaignId);

  if (simulated) {
    /* Nothing is dialled and nothing is claimed to have happened. */
    const { data, error } = await db
      .from("call_recipients")
      .update({ status: "skipped", skip_reason: "Simulation: no calling service configured" })
      .eq("campaign_id", campaignId)
      .eq("status", "queued")
      .select("id");
    if (error) throw new Error(error.message);
    await finish(db, campaignId);
    return { simulated: true, placed: 0, wouldCall: data?.length ?? 0 };
  }

  const settings = vapiSettings();
  await reconcile(db, campaignId, settings.apiKey);

  const { data: claimed, error } = await db.rpc("claim_call_recipients", { p_campaign: campaignId });
  if (error) throw new Error(error.message);
  const batch = (claimed ?? []) as CallRecipient[];

  const update = async (id: string, values: Record<string, unknown>) => {
    const result = await db.from("call_recipients").update(values).eq("id", id);
    if (result.error) throw new Error(result.error.message);
  };
  /* Back in the queue without having used up an attempt. */
  const release = (row: CallRecipient, callAfter: Date | null) =>
    update(row.id, {
      status: "queued",
      claimed_at: null,
      attempts: row.attempts - 1,
      call_after: callAfter?.toISOString() ?? null,
    });

  let placed = 0;
  let index = 0;
  try {
    const optedOut = await optedOutBuyers(batch.flatMap((row) => row.buyer_id ?? []));
    const blocked = await db
      .from("call_do_not_call")
      .select("phone")
      .in("phone", batch.map((row) => row.phone));
    if (blocked.error) throw new Error(blocked.error.message);
    const doNotCall = new Set((blocked.data ?? []).map((row) => row.phone));

    for (; index < batch.length; index += 1) {
      const row = batch[index];
      if (doNotCall.has(row.phone) || (row.buyer_id && optedOut.has(row.buyer_id))) {
        await update(row.id, { status: "skipped", skip_reason: "Asked not to be contacted" });
        continue;
      }
      if (!isCallingHour(row.country_code, new Date())) {
        await release(row, nextCallingTime(row.country_code, new Date()));
        continue;
      }

      let outcome;
      try {
        outcome = await placeCall(
          callRequest(campaign, row, settings, { recipientId: row.id }),
          settings.apiKey,
        );
      } catch {
        await update(row.id, { status: "failed", ended_reason: "No answer from the calling service; the call may or may not have been placed" });
        continue;
      }

      if (outcome.ok) {
        await update(row.id, { provider_call_id: outcome.id, started_at: new Date().toISOString() });
        placed += 1;
      } else if (outcome.status === 429) {
        await release(row, new Date(Date.now() + 2 * 60_000));
      } else if ([401, 402, 403].includes(outcome.status)) {
        throw new SetupError(`The calling service refused (${outcome.status}): ${outcome.error}`);
      } else {
        await update(row.id, { status: "failed", ended_reason: outcome.error });
      }
    }
  } catch (problem) {
    for (const row of batch.slice(index)) await release(row, null);
    throw problem;
  }

  await finish(db, campaignId);
  return { placed };
}

async function finish(db: SupabaseClient, campaignId: string) {
  const { count } = await db
    .from("call_recipients")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", campaignId)
    .in("status", ["queued", "calling"]);
  if (count === 0) {
    await db
      .from("call_campaigns")
      .update({ status: "completed", completed_at: new Date().toISOString() })
      .eq("id", campaignId)
      .eq("status", "running");
  }
}
