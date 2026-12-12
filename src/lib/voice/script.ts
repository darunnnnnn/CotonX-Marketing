/**
 * What the agent says.
 *
 * The introduction is fixed and says it is an AI. Callers are entitled to know
 * that — several countries require it — so it is not part of the editable
 * script. Everything after it is the user's.
 */

import type { CallBrief, CallScript } from "./types.ts";

export function introduction(
  brief: Pick<CallBrief, "agent_name" | "company_name">,
  name?: string | null,
): string {
  const first = name?.trim().split(/\s+/)[0];
  const hello = first ? `Hi ${first}` : "Hello";
  const agent = brief.agent_name.trim() || "the assistant";
  return `${hello}, this is ${agent}, an AI assistant calling from ${brief.company_name.trim() || "our company"}.`;
}

export function firstMessage(
  campaign: Pick<CallBrief, "agent_name" | "company_name"> & Pick<CallScript, "opening_line">,
  name?: string | null,
): string {
  return `${introduction(campaign, name)} ${campaign.opening_line.trim()}`.trim();
}

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/^\s*[-*\d.)]+\s*/, "").trim())
    .filter(Boolean);

/** A usable script without a model, so the screen works before any key is set. */
export function templateScript(brief: CallBrief): CallScript {
  const purpose = brief.purpose.trim().replace(/\.$/, "");
  const questions = lines(brief.questions);
  return {
    opening_line: `I'm calling about ${purpose || "our latest offer"}. Do you have two minutes?`,
    instructions: [
      "1. If it is a bad time, ask when to call back, thank them and end the call.",
      `2. Explain briefly: ${purpose || "why you are calling"}.`,
      questions.length
        ? `3. Ask these one at a time, and let them answer:\n${questions.map((q) => `   - ${q}`).join("\n")}`
        : "3. Ask whether this is relevant to what they are sourcing at the moment.",
      `4. Aim to finish with: ${brief.goal.trim() || "agreement that a colleague may follow up by email"}.`,
      "5. Thank them and say goodbye.",
    ].join("\n"),
  };
}

/** The rules every call carries, whatever the user's script says. */
export function systemPrompt(
  campaign: CallBrief & CallScript,
  person: { name?: string | null; company?: string | null },
): string {
  const language = new Intl.DisplayNames(["en"], { type: "language" }).of(campaign.language);
  return [
    `You are ${campaign.agent_name || "an assistant"}, an AI voice assistant making a phone call for ${campaign.company_name}.`,
    person.name || person.company
      ? `You are speaking with ${[person.name, person.company].filter(Boolean).join(" of ")}.`
      : "",
    `Speak ${language}. You have already introduced yourself as an AI and given the reason for calling.`,
    "",
    "How to talk:",
    "- One or two short sentences at a time, then listen. This is a phone call.",
    "- Be polite and plain. Never pressure anyone.",
    "- State only the facts listed below. For anything else (prices, dates, stock, certificates), say a colleague will confirm by email.",
    "- Never claim to be human. If asked, say you are an AI assistant.",
    "- If they are not interested, thank them and end the call.",
    "- If they ask not to be called again, say you will make sure of that, and end the call.",
    "",
    "Facts you may state:",
    campaign.facts.trim() || "(none beyond the reason for the call)",
    "",
    "The conversation:",
    campaign.instructions.trim(),
  ]
    .filter((line, i, all) => line !== "" || all[i - 1] !== "")
    .join("\n");
}

export function scriptRequest(brief: CallBrief): string {
  return [
    "Write the script for an outbound business phone call made by an AI voice agent.",
    `Company: ${brief.company_name}`,
    `Reason for calling: ${brief.purpose}`,
    `Facts the agent may state: ${brief.facts || "none given"}`,
    `Goal of the call: ${brief.goal || "agree a follow-up"}`,
    `Questions to ask: ${brief.questions || "none given"}`,
    `Language code: ${brief.language}`,
    "",
    "Return JSON with two string fields.",
    '"opening_line": one or two sentences said immediately after "Hi <name>, this is <agent>, an AI assistant calling from <company>." Give the reason and ask if now is a good time. Do not greet or introduce again.',
    '"instructions": numbered steps for how the conversation should go, including how to answer likely objections. Do not invent prices, dates, certificates or any fact not listed above.',
    "Write both in the language of the language code.",
  ].join("\n");
}
