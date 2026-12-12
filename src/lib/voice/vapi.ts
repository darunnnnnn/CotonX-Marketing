/**
 * Vapi, the calling service: the request we send and the report it sends back.
 *
 * Chosen for price. It charges $0.05 a minute for the platform and passes the
 * transcriber, model, voice and phone line through at cost, which comes to
 * roughly $0.08–0.13 a minute all in. Swapping providers means rewriting this
 * file and nothing else.
 *
 * Pure: the Edge Functions do the network calls.
 */

import type { CallBrief, CallRecipientStatus, CallScript } from "./types.ts";
import { firstMessage, systemPrompt } from "./script.ts";

export const VAPI_CALL_URL = "https://api.vapi.ai/call";

export type VapiSettings = {
  phoneNumberId: string;
  webhookUrl: string;
  webhookSecret: string;
  modelProvider: string;
  model: string;
  voiceProvider: string;
  voiceId: string;
};

export function callRequest(
  campaign: CallBrief & CallScript & { max_minutes: number },
  person: { name?: string | null; company?: string | null; phone: string },
  settings: VapiSettings,
  metadata: Record<string, string>,
) {
  return {
    phoneNumberId: settings.phoneNumberId,
    customer: {
      number: person.phone,
      ...(person.name ? { name: person.name.slice(0, 40) } : {}),
    },
    assistant: {
      firstMessage: firstMessage(campaign, person.name),
      firstMessageMode: "assistant-speaks-first",
      model: {
        provider: settings.modelProvider,
        model: settings.model,
        temperature: 0.4,
        messages: [{ role: "system", content: systemPrompt(campaign, person) }],
        tools: [{ type: "endCall" }],
      },
      voice: { provider: settings.voiceProvider, voiceId: settings.voiceId },
      transcriber: {
        provider: "deepgram",
        model: "nova-3",
        language: campaign.language === "en" ? "multi" : campaign.language,
      },
      maxDurationSeconds: campaign.max_minutes * 60,
      voicemailDetection: { provider: "vapi" },
      /* Empty: a machine's voicemail is not worth paying for. */
      voicemailMessage: "",
      serverMessages: ["end-of-call-report"],
      server: {
        url: settings.webhookUrl,
        headers: { "x-voice-secret": settings.webhookSecret },
      },
      metadata,
    },
  };
}

export type CallReport = {
  callId: string;
  recipientId: string | null;
  status: CallRecipientStatus;
  endedReason: string;
  transcript: string;
  summary: string | null;
  recordingUrl: string | null;
  durationSeconds: number | null;
  costUsd: number | null;
  startedAt: string | null;
  endedAt: string | null;
};

export function statusFor(endedReason: string, transcript: string): CallRecipientStatus {
  if (endedReason === "customer-did-not-answer" || endedReason === "customer-busy") return "no_answer";
  if (endedReason === "voicemail") return "voicemail";
  if (/error|failed|unallocated/i.test(endedReason)) return "failed";
  /* "Spoke" means the other person said something, not merely that a line opened. */
  return /^\s*User:/im.test(transcript) ? "completed" : "no_answer";
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const str = (value: unknown) => (typeof value === "string" && value ? value : null);
const num = (value: unknown) => (typeof value === "number" ? value : null);

/**
 * Reads both shapes of the same thing: the webhook's message, and the call
 * object returned by GET /call/{id}, used when a webhook never arrived.
 */
export function readReport(payload: unknown): CallReport | null {
  const body = obj(payload);
  const message = body.message ? obj(body.message) : body;
  const call = message.call ? obj(message.call) : message;
  const callId = str(call.id);
  const endedReason = str(message.endedReason) ?? str(call.endedReason);
  if (!callId || !endedReason) return null;

  const artifact = obj(message.artifact ?? call.artifact);
  const analysis = obj(message.analysis ?? call.analysis);
  const metadata = obj(
    call.metadata ?? obj(message.assistant).metadata ?? obj(call.assistant).metadata,
  );

  const transcript = str(artifact.transcript) ?? str(message.transcript) ?? "";
  const startedAt = str(message.startedAt) ?? str(call.startedAt);
  const endedAt = str(message.endedAt) ?? str(call.endedAt);
  const seconds =
    startedAt && endedAt ? Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000) : null;

  return {
    callId,
    recipientId: str(metadata.recipientId),
    status: statusFor(endedReason, transcript),
    endedReason,
    transcript,
    summary: str(analysis.summary),
    recordingUrl: str(artifact.recordingUrl),
    durationSeconds: num(message.durationSeconds) ?? seconds,
    costUsd: num(message.cost) ?? num(call.cost),
    startedAt,
    endedAt,
  };
}
