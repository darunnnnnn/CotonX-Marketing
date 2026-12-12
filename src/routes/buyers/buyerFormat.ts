/* Formatting and session helpers shared by the buyer list and buyer page.
   Kept apart from the components in buyerUi.tsx so React's fast refresh can
   hot-swap those without reloading the page. */

import { useEffect, useState } from "react";
import { marketing } from "../../lib/marketing/client";
import type { BuyerStage } from "../../lib/ingestion/trade";

/* The stage drives the colour, so a buyer with an order reads differently
   from a lead nobody has answered, at a glance down the column. */
export const STAGE_TONE: Record<BuyerStage, "green" | "amber" | "blue" | "teal" | "violet" | "rose" | "neutral"> = {
  new_enquiry: "blue",
  active: "teal",
  awaiting_buyer_reply: "amber",
  sample_requested: "violet",
  sample_sent: "violet",
  sample_feedback: "amber",
  quotation: "violet",
  order_received: "green",
  repeat_buyer: "green",
  past_buyer: "neutral",
  dormant: "neutral",
  not_interested: "rose",
  future_follow_up: "blue",
  trade_fair_lead: "blue",
  potential_verify: "amber",
};

export const date = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—";

export const text = (value: string | null | undefined) => (value && value.trim() ? value : "—");

/** Two letters for the avatar: initials of a name, or the start of an address. */
export const initials = (name: string | null | undefined, email: string) => {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return email.slice(0, 2).toUpperCase();
};

/** Whether this browser holds a session on the buyer database. undefined while asking. */
export function useMarketingSession() {
  const [session, setSession] = useState<boolean>();
  useEffect(() => {
    marketing.auth.getSession().then(({ data }) => setSession(Boolean(data.session)));
    const { data } = marketing.auth.onAuthStateChange((_event, next) => setSession(Boolean(next)));
    return () => data.subscription.unsubscribe();
  }, []);
  return [session, setSession] as const;
}

