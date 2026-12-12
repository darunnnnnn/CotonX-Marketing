/**
 * The browser's side of calling: campaigns in this app's project, buyers from
 * the marketing project, and the voice-calls function for anything that rings
 * a phone or uses a key.
 */

import { FunctionsHttpError } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "../supabase";
import { explainBuyerReadError, marketing } from "../marketing/client";
import { nextCallingTime } from "./countries";
import type { CallCandidate, CallTarget } from "./audience";
import type { CallBrief, CallCampaign, CallRecipient, CallScript } from "./types";

/* The call tables are newer than the generated database types. */
const db = supabase as unknown as SupabaseClient;

const PAGE = 1000;

async function pages<T>(
  read: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await read(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

export const tablesMissing = (message: string) =>
  /call_(campaigns|recipients|do_not_call)/.test(message) &&
  /does not exist|schema cache/i.test(message);

/* ------------------------------------------------------------- campaigns -- */

export const listCampaigns = () =>
  pages<CallCampaign>((from, to) =>
    db.from("call_campaigns").select("*").order("created_at", { ascending: false }).range(from, to),
  );

export async function getCampaign(id: string): Promise<CallCampaign | null> {
  const { data, error } = await db.from("call_campaigns").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data as CallCampaign | null;
}

/* Without the transcripts, which are long and only read one at a time. */
const RECIPIENT_COLUMNS =
  "id, campaign_id, buyer_id, name, company, phone, country_code, status, skip_reason, attempts, call_after, ended_reason, outcome, summary, duration_seconds, cost_usd, started_at, ended_at";

export const listRecipients = (campaignId: string) =>
  pages<CallRecipient>((from, to) =>
    db
      .from("call_recipients")
      .select(RECIPIENT_COLUMNS)
      .eq("campaign_id", campaignId)
      .order("created_at")
      .order("id")
      .range(from, to),
  );

/** Every call in every campaign, for the dashboard. */
export const listAllRecipients = () =>
  pages<CallRecipient>((from, to) =>
    db.from("call_recipients").select(RECIPIENT_COLUMNS).order("created_at").order("id").range(from, to),
  );

export async function recipientDetail(id: string) {
  const { data, error } = await db
    .from("call_recipients")
    .select("transcript, recording_url")
    .eq("id", id)
    .single();
  if (error) throw new Error(error.message);
  return data as { transcript: string | null; recording_url: string | null };
}

export async function doNotCallList(): Promise<Set<string>> {
  const rows = await pages<{ phone: string }>((from, to) =>
    db.from("call_do_not_call").select("phone").order("phone").range(from, to),
  );
  return new Set(rows.map((row) => row.phone));
}

export type CampaignInput = CallBrief &
  CallScript & { name: string; max_minutes: number; concurrency: number; max_attempts: number };

/** Saves the campaign and its list, then starts it. */
export async function startCampaign(input: CampaignInput, targets: CallTarget[]): Promise<string> {
  const { data, error } = await db.from("call_campaigns").insert(input).select("id").single();
  if (error) throw new Error(error.message);
  const id = (data as { id: string }).id;

  const now = new Date();
  const rows = targets.map((target) => ({
    ...target,
    campaign_id: id,
    call_after: nextCallingTime(target.country_code, now)?.toISOString() ?? null,
  }));

  /* The campaign stays a draft until its whole list is in, so a failure half
     way cannot leave part of a list being rung. */
  for (let from = 0; from < rows.length; from += 500) {
    const { error: failed } = await db.from("call_recipients").insert(rows.slice(from, from + 500));
    if (failed) {
      await db.from("call_campaigns").delete().eq("id", id);
      throw new Error(failed.message);
    }
  }

  /* The list is saved from here on. An error now must not look like "nothing
     happened", or Start gets pressed again and everyone is rung twice. The
     campaign page shows what is wrong, and the scheduler retries. */
  await setStatus(id, "running").catch((problem) => console.warn(problem));
  return id;
}

export async function setStatus(id: string, status: "running" | "paused"): Promise<void> {
  const { error } = await db
    .from("call_campaigns")
    .update({ status, ...(status === "running" ? { last_error: null } : {}) })
    .eq("id", id);
  if (error) throw new Error(error.message);
  if (status === "running") {
    await db.from("call_campaigns").update({ started_at: new Date().toISOString() }).eq("id", id).is("started_at", null);
    await invoke({ action: "dispatch", campaignId: id });
  }
}

export async function deleteCampaign(id: string): Promise<void> {
  const { error } = await db.from("call_campaigns").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

/* -------------------------------------------------------------- function -- */

async function invoke<T>(body?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("voice-calls", {
    method: body ? "POST" : "GET",
    body,
  });
  if (error) {
    if (error instanceof FunctionsHttpError) {
      const detail = await (error.context as Response).json().catch(() => null);
      if (detail?.error) throw new Error(detail.error);
    }
    throw new Error("The voice-calls function could not be reached. Has it been deployed?");
  }
  return data as T;
}

export const callingStatus = () => invoke<{ missing: string[]; scriptModel: boolean }>();

export const draftScript = (brief: CallBrief) =>
  invoke<CallScript & { source: "ai" | "template" }>({ action: "script", brief });

export const testCall = (campaign: CampaignInput, phone: string, name: string) =>
  invoke<{ called: string }>({ action: "test", campaign, phone, name });

/* ---------------------------------------------------------------- buyers -- */

type BuyerPhoneRow = {
  id: string;
  full_name: string | null;
  phone: string;
  inbound_count: number | null;
  opted_out: boolean | null;
  marketing_companies: { name: string | null; domain: string; country_code: string | null } | null;
};

export async function buyersWithPhones(): Promise<CallCandidate[]> {
  const rows = await pages<BuyerPhoneRow>((from, to) =>
    marketing
      .from("marketing_buyers")
      .select("id, full_name, phone, inbound_count, opted_out, marketing_companies(name, domain, country_code)")
      .not("phone", "is", null)
      .gt("inbound_count", 0)
      .not("is_buyer", "is", false)
      .order("last_email_at", { ascending: false, nullsFirst: false })
      .order("id")
      .range(from, to),
  ).catch((problem: Error) => {
    throw new Error(explainBuyerReadError(problem.message));
  });
  return rows.map((row) => ({
    buyerId: row.id,
    name: row.full_name,
    company: row.marketing_companies?.name ?? row.marketing_companies?.domain ?? null,
    rawPhone: row.phone,
    countryCode: row.marketing_companies?.country_code ?? null,
    warm: (row.inbound_count ?? 0) > 0,
    optedOut: row.opted_out === true,
  }));
}
