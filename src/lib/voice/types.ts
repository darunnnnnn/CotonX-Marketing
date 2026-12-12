/* The shapes of a calling campaign. Field names match the database columns, so
   a row read by the screen and a row read by the worker are the same thing. */

export type CallCampaignStatus = "draft" | "running" | "paused" | "completed";

export type CallRecipientStatus =
  | "queued"
  | "calling"
  | "completed"
  | "no_answer"
  | "voicemail"
  | "failed"
  | "skipped";

export type CallOutcome =
  | "interested"
  | "callback"
  | "not_interested"
  | "do_not_call"
  | "unclear";

/** What the person says they want, before any script exists. */
export type CallBrief = {
  /** "We are calling people about ..." */
  purpose: string;
  /** Facts the agent may state. It is told to state nothing else. */
  facts: string;
  /** What a good call ends with. */
  goal: string;
  /** Questions to get answers to, one per line. */
  questions: string;
  agent_name: string;
  company_name: string;
  language: string;
};

export type CallScript = {
  /** Why we are calling, said right after the fixed introduction. */
  opening_line: string;
  /** How the agent should handle the conversation. */
  instructions: string;
};

export type CallCampaign = CallBrief &
  CallScript & {
    id: string;
    name: string;
    status: CallCampaignStatus;
    max_minutes: number;
    concurrency: number;
    max_attempts: number;
    simulated: boolean;
    /** Why the worker paused it, if it did. */
    last_error: string | null;
    created_at: string;
    started_at: string | null;
    completed_at: string | null;
  };

export type CallRecipient = {
  id: string;
  campaign_id: string;
  buyer_id: string | null;
  name: string | null;
  company: string | null;
  phone: string;
  country_code: string;
  status: CallRecipientStatus;
  skip_reason: string | null;
  attempts: number;
  call_after: string | null;
  provider_call_id: string | null;
  ended_reason: string | null;
  outcome: CallOutcome | null;
  summary: string | null;
  transcript: string | null;
  recording_url: string | null;
  duration_seconds: number | null;
  cost_usd: number | null;
  started_at: string | null;
  ended_at: string | null;
};

export const OUTCOME_LABELS: Record<CallOutcome, string> = {
  interested: "Interested",
  callback: "Wants a callback",
  not_interested: "Not interested",
  do_not_call: "Asked not to be called",
  unclear: "Unclear",
};

export const RECIPIENT_LABELS: Record<CallRecipientStatus, string> = {
  queued: "Waiting",
  calling: "On the call",
  completed: "Spoke",
  no_answer: "No answer",
  voicemail: "Voicemail",
  failed: "Failed",
  skipped: "Skipped",
};

export const CALL_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "de", label: "German" },
  { code: "fr", label: "French" },
  { code: "es", label: "Spanish" },
  { code: "it", label: "Italian" },
  { code: "nl", label: "Dutch" },
  { code: "pt", label: "Portuguese" },
  { code: "hi", label: "Hindi" },
];
