import { describe, expect, it } from "vitest";
import { buildCallAudience, parseManualNumbers } from "./audience";
import { isCallingHour, nextCallingTime } from "./countries";
import { toDialNumber } from "./phone";
import { firstMessage, templateScript } from "./script";
import { callRequest, readReport } from "./vapi";
import type { CallBrief } from "./types";

const brief: CallBrief = {
  purpose: "our new organic cotton towels",
  facts: "GOTS certified.",
  goal: "agree to receive a sample",
  questions: "What quantity do you buy?",
  agent_name: "Maya",
  company_name: "Cotonex",
  language: "en",
};

describe("toDialNumber", () => {
  it("reads the formats found in signatures", () => {
    expect(toDialNumber("+45 12 34 56 78")?.phone).toBe("+4512345678");
    expect(toDialNumber("Tel: +49 (0) 30 1234567 / Mob: +49 170 1")?.phone).toBe("+49301234567");
    expect(toDialNumber("0044 20 7946 0958")?.phone).toBe("+442079460958");
    expect(toDialNumber("020 7946 0958", "GB")?.phone).toBe("+442079460958");
    expect(toDialNumber("06 1234 5678", "IT")?.phone).toBe("+390612345678");
    expect(toDialNumber("(212) 555-0123", "US")?.phone).toBe("+12125550123");
    expect(toDialNumber("98765 43210", "IN")).toEqual({ phone: "+919876543210", countryCode: "IN" });
  });

  it("refuses rather than guesses", () => {
    expect(toDialNumber("020 7946 0958")).toBeNull();
    expect(toDialNumber("12345")).toBeNull();
    expect(toDialNumber("call me")).toBeNull();
  });
});

describe("calling hours", () => {
  it("waits for a working morning where the phone is", () => {
    /* Saturday 12 Dec 2026 */
    const saturday = new Date("2026-12-12T12:00:00Z");
    expect(isCallingHour("DE", saturday)).toBe(false);
    expect(nextCallingTime("DE", saturday)?.toISOString()).toBe("2026-12-14T09:00:00.000Z");
  });

  it("never calls a country it has no clock for", () => {
    expect(nextCallingTime("XX", new Date())).toBeNull();
  });
});

describe("buildCallAudience", () => {
  it("leaves out opt-outs, cold contacts and repeats", () => {
    const base = { buyerId: "b", name: "A", company: null, countryCode: "DK", warm: true, optedOut: false };
    const { targets, excluded } = buildCallAudience(
      [
        { ...base, rawPhone: "+45 12 34 56 78" },
        { ...base, rawPhone: "12345678" },
        { ...base, rawPhone: "+45 22 22 22 22", optedOut: true },
        { ...base, rawPhone: "+45 33 33 33 33", warm: false },
        { ...base, rawPhone: "+45 44 44 44 44" },
        { ...base, rawPhone: null },
      ],
      new Set(["+4544444444"]),
    );
    expect(targets.map((t) => t.phone)).toEqual(["+4512345678"]);
    expect(excluded).toEqual({ no_number: 1, unreadable_number: 0, opted_out: 2, not_warm: 1, duplicate: 1 });
  });

  it("reads typed lists", () => {
    const [named, bare] = parseManualNumbers("Aylin Demir, +90 532 123 45 67\n+4512345678");
    expect([named.name, named.rawPhone]).toEqual(["Aylin Demir", "+90 532 123 45 67"]);
    expect([bare.name, bare.rawPhone]).toEqual([null, "+4512345678"]);
  });
});

describe("script and provider request", () => {
  const campaign = { ...brief, ...templateScript(brief), max_minutes: 4 };

  it("always says it is an AI", () => {
    expect(firstMessage(campaign, "Aylin Demir")).toMatch(/^Hi Aylin, this is Maya, an AI assistant calling from Cotonex\./);
  });

  it("builds the call", () => {
    const body = callRequest(
      campaign,
      { name: "Aylin", phone: "+4512345678" },
      {
        phoneNumberId: "pn",
        webhookUrl: "https://x/hook",
        webhookSecret: "s",
        modelProvider: "google",
        model: "m",
        voiceProvider: "vapi",
        voiceId: "v",
      },
      { recipientId: "r1" },
    );
    expect(body.customer.number).toBe("+4512345678");
    expect(body.assistant.maxDurationSeconds).toBe(240);
    expect(body.assistant.model.messages[0].content).toContain("GOTS certified.");
  });

  it("reads the end-of-call report", () => {
    const report = readReport({
      message: {
        type: "end-of-call-report",
        endedReason: "customer-ended-call",
        call: { id: "c1", metadata: { recipientId: "r1" } },
        startedAt: "2026-12-11T10:00:00Z",
        endedAt: "2026-12-11T10:01:30Z",
        cost: 0.14,
        artifact: { transcript: "AI: Hi\nUser: Yes, send a sample." },
      },
    });
    expect(report).toMatchObject({ callId: "c1", recipientId: "r1", status: "completed", durationSeconds: 90 });
    expect(readReport({ message: { endedReason: "customer-busy", call: { id: "c2" } } })?.status).toBe("no_answer");
  });
});
