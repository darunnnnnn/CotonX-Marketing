import { describe, expect, it } from "vitest";
import {
  analyseTrade,
  isSharedAddress,
  parseForwardedEnquiry,
  STAGE_LABELS,
  STAGE_ORDER,
} from "./trade.ts";
import type { TradeMessage } from "./trade.ts";

/* A fixed clock, so "dormant" means the same thing in a year's time. */
const NOW = new Date("2026-12-04T00:00:00Z");

/** Days before NOW, as an ISO string. */
const ago = (days: number) =>
  new Date(NOW.getTime() - days * 86_400_000).toISOString();

const message = (over: Partial<TradeMessage> & { inbound: boolean }): TradeMessage => ({
  subject: "Enquiry",
  body: "",
  date: ago(10),
  ...over,
});

const analyse = (messages: TradeMessage[], email = "hans@textilhaus.de") =>
  analyseTrade(messages, { email, now: NOW });

describe("stage derivation", () => {
  it("covers all fifteen categories of the requirement", () => {
    expect(STAGE_ORDER).toHaveLength(15);
    for (const stage of STAGE_ORDER) expect(STAGE_LABELS[stage]).toBeTruthy();
  });

  it("calls a single recent enquiry a new enquiry", () => {
    const profile = analyse([
      message({ inbound: true, subject: "Towel enquiry", body: "Do you make bath towels?", date: ago(5) }),
    ]);
    expect(profile.stage).toBe("new_enquiry");
  });

  it("calls a back-and-forth active", () => {
    const profile = analyse([
      message({ inbound: true, body: "Do you make bath towels?", date: ago(20) }),
      message({ inbound: false, body: "Yes, here is our range.", date: ago(18) }),
      message({ inbound: true, body: "Thanks, what weights?", date: ago(3) }),
    ]);
    expect(profile.stage).toBe("active");
  });

  it("says we are waiting when ours was the last message", () => {
    const profile = analyse([
      message({ inbound: true, body: "Please share your catalogue.", date: ago(40) }),
      message({ inbound: false, body: "Attached.", date: ago(38) }),
    ]);
    expect(profile.stage).toBe("awaiting_buyer_reply");
    expect(profile.nextAction.owner).toBe("buyer");
  });

  it("records a buyer we wrote to who has never replied", () => {
    const profile = analyse([
      message({ inbound: false, body: "Introducing Cotonex.", date: ago(30) }),
    ]);
    expect(profile.stage).toBe("awaiting_buyer_reply");
    expect(profile.inboundCount).toBe(0);
    expect(profile.leadSource).toBe("outbound");
  });

  it("moves to sample requested, then sample sent, then feedback", () => {
    const requested = analyse([
      message({ inbound: true, body: "Could you send a sample of your waffle towel?", date: ago(20) }),
    ]);
    expect(requested.stage).toBe("sample_requested");

    const sent = analyse([
      message({ inbound: true, body: "Could you send a sample?", date: ago(20) }),
      message({ inbound: false, body: "The sample has been sent by DHL, tracking number 1234567890.", date: ago(15) }),
    ]);
    expect(sent.stage).toBe("sample_sent");
    expect(sent.samples.some((sample) => sample.courier === "DHL")).toBe(true);
    expect(sent.samples.some((sample) => sample.tracking === "1234567890")).toBe(true);

    const feedback = analyse([
      message({ inbound: true, body: "Could you send a sample?", date: ago(30) }),
      message({ inbound: false, body: "The sample has been sent.", date: ago(25) }),
      message({ inbound: true, body: "We received the sample. Please rework the border.", date: ago(5) }),
    ]);
    expect(feedback.stage).toBe("sample_feedback");
    expect(feedback.samples.some((sample) => sample.status === "rework")).toBe(true);
  });

  it("does not read our own outbound 'please send a sample' as their request", () => {
    const profile = analyse([
      message({ inbound: false, body: "Please send us a sample of your artwork.", date: ago(10) }),
    ]);
    expect(profile.samples).toHaveLength(0);
    expect(profile.stage).toBe("awaiting_buyer_reply");
  });

  it("finds a quotation with its price, quantity and MOQ", () => {
    const profile = analyse([
      message({
        inbound: false,
        subject: "Quotation COT-2291",
        body: "Our quotation ref COT-2291: USD 2.45 per piece, 5000 pcs, MOQ 3000 pcs.",
        date: ago(12),
      }),
    ]);
    expect(profile.stage).toBe("quotation");
    const [quotation] = profile.quotations;
    expect(quotation.direction).toBe("sent");
    expect(quotation.currency).toBe("USD");
    expect(quotation.price).toContain("2.45");
    expect(quotation.quantity).toContain("5000");
    expect(quotation.moq).toContain("3000");
    expect(quotation.reference).toBe("COT-2291");
  });

  it("marks a negotiation as one", () => {
    const profile = analyse([
      message({ inbound: false, subject: "Quotation", body: "USD 2.45 per piece.", date: ago(20) }),
      message({ inbound: true, body: "Your price is high, please give us a better price.", date: ago(18) }),
    ]);
    expect(profile.quotations.some((quotation) => quotation.negotiated)).toBe(true);
  });

  it("separates a confirmed order from talk about one", () => {
    const talk = analyse([
      message({ inbound: true, body: "If the price works we may place the order next month.", date: ago(10) }),
    ]);
    expect(talk.orders[0]?.confirmed).toBe(false);
    expect(talk.stage).not.toBe("order_received");

    const real = analyse([
      message({
        inbound: true,
        subject: "Purchase order PO-88421",
        body: "Please find our PO attached. Purchase order no PO-88421 for 12000 pcs.",
        date: ago(30),
      }),
    ]);
    expect(real.stage).toBe("order_received");
    expect(real.orders[0].confirmed).toBe(true);
    expect(real.orders[0].poNumber).toBe("PO-88421");
  });

  it("calls two confirmed orders a repeat buyer", () => {
    const profile = analyse([
      message({ inbound: true, subject: "PO 1001", body: "Order confirmation, purchase order no 1001.", date: ago(300) }),
      message({ inbound: true, subject: "PO 1002", body: "Order confirmation, purchase order no 1002.", date: ago(60) }),
    ]);
    expect(profile.stage).toBe("repeat_buyer");
    expect(profile.tags).toContain("repeat_buyer");
  });

  it("calls an old order with long silence a past buyer", () => {
    const profile = analyse([
      message({ inbound: true, subject: "PO 900", body: "Order confirmation, purchase order no 900.", date: ago(1200) }),
    ]);
    expect(profile.stage).toBe("past_buyer");
  });

  it("calls two years of silence dormant", () => {
    const profile = analyse([
      message({ inbound: true, body: "Do you make bath towels?", date: ago(900) }),
      message({ inbound: false, body: "Yes we do.", date: ago(890) }),
    ]);
    expect(profile.stage).toBe("dormant");
  });

  it("honours a clear refusal, and only from the buyer", () => {
    const profile = analyse([
      message({ inbound: false, body: "Following up on our offer.", date: ago(40) }),
      message({ inbound: true, body: "We have chosen another supplier. Not interested.", date: ago(30) }),
    ]);
    expect(profile.stage).toBe("not_interested");
    expect(profile.nextAction.owner).toBe("nobody");

    const ourWords = analyse([
      message({ inbound: false, body: "We understand you are not interested at the moment.", date: ago(30) }),
    ]);
    expect(ourWords.stage).not.toBe("not_interested");
  });

  it("keeps a next-season request as a future follow-up", () => {
    const profile = analyse([
      message({ inbound: true, body: "Please contact us next season when the new collection is ready.", date: ago(120) }),
    ]);
    expect(profile.stage).toBe("future_follow_up");
    expect(profile.nextAction.owner).toBe("cotonex");
  });

  it("keeps history as tags even when the current stage has moved on", () => {
    const profile = analyse([
      message({ inbound: true, body: "Please send a sample.", date: ago(400) }),
      message({ inbound: false, body: "Sample dispatched.", date: ago(395) }),
      message({ inbound: false, subject: "Quotation", body: "USD 3.10 per piece.", date: ago(380) }),
      message({ inbound: true, subject: "PO 7788", body: "Order confirmation, purchase order no 7788.", date: ago(40) }),
    ]);
    expect(profile.stage).toBe("order_received");
    expect(profile.tags).toContain("sample_requested");
    expect(profile.tags).toContain("sample_sent");
    expect(profile.tags).toContain("quotation");
    expect(profile.tags).toContain("order_received");
  });
});

describe("marketing permission", () => {
  it("flags an opt-out written by the buyer", () => {
    const profile = analyse([
      message({ inbound: true, body: "Please remove me from your list.", date: ago(10) }),
    ]);
    expect(profile.optedOut).toBe(true);
    expect(profile.optOutEvidence?.date).toBeTruthy();
    expect(profile.summary).toContain("ASKED NOT TO BE CONTACTED");
  });

  it("does not read the unsubscribe footer of our own mail as their request", () => {
    const profile = analyse([
      message({ inbound: false, body: "Our new collection. To unsubscribe click here.", date: ago(10) }),
    ]);
    expect(profile.optedOut).toBe(false);
  });
});

describe("lead source", () => {
  it("recognises a trade fair", () => {
    const profile = analyse([
      message({ inbound: true, body: "We met at Heimtextil, hall 11, and visited your stand.", date: ago(20) }),
    ]);
    expect(profile.leadSource).toBe("trade_fair");
    expect(profile.tags).toContain("trade_fair_lead");
  });

  it("recognises a referral", () => {
    const profile = analyse([
      message({ inbound: true, body: "You were recommended by Klaus at Weberei.", date: ago(20) }),
    ]);
    expect(profile.leadSource).toBe("referral");
  });

  it("recognises a system-forwarded enquiry and recovers the real buyer", () => {
    const profile = analyseTrade(
      [
        message({
          inbound: true,
          subject: "New enquiry from website",
          body: [
            "New enquiry from website",
            "Name: Maria Rossi",
            "Email: maria@casabella.it",
            "Phone: +39 02 1234567",
            "Company: Casa Bella Srl",
            "Country: Italy",
            "Message: We need 5000 bath towels, 500 gsm.",
          ].join("\n"),
          date: ago(14),
        }),
      ],
      { email: "noreply@cotonex.com", now: NOW },
    );

    expect(profile.leadSource).toBe("system_forwarded_enquiry");
    expect(profile.forwarded?.name).toBe("Maria Rossi");
    expect(profile.forwarded?.email).toBe("maria@casabella.it");
    expect(profile.forwarded?.company).toBe("Casa Bella Srl");
    expect(profile.forwarded?.phone).toBe("+39 02 1234567");
  });
});

describe("parseForwardedEnquiry", () => {
  it("returns nothing when there is no person in the notification", () => {
    expect(parseForwardedEnquiry("Your weekly report is ready.")).toBeUndefined();
  });

  it("never returns the notifier's own address as the buyer", () => {
    const found = parseForwardedEnquiry(
      "Name: Ada Lovelace\nEmail: noreply@portal.com",
      "noreply@portal.com",
    );
    expect(found?.name).toBe("Ada Lovelace");
    expect(found?.email).toBeUndefined();
  });
});

describe("shared addresses", () => {
  it("knows a company address from a person's", () => {
    expect(isSharedAddress("info@casabella.it")).toBe(true);
    expect(isSharedAddress("purchasing@retail.co.uk")).toBe(true);
    expect(isSharedAddress("in.fo@x.com")).toBe(true);
    expect(isSharedAddress("hans.mueller@textilhaus.de")).toBe(false);
    expect(isSharedAddress("infographic@studio.com")).toBe(false);
  });
});

describe("product interests", () => {
  it("reads categories, materials, certifications and specifications", () => {
    const profile = analyse([
      message({
        inbound: true,
        body: "We want organic cotton bath towels, 500 gsm, 70x140 cm, GOTS certified, and some bed linen.",
        date: ago(10),
      }),
    ]);
    expect(profile.productInterests).toContain("Bath towels");
    expect(profile.productInterests).toContain("Bed linen");
    expect(profile.materials).toContain("organic cotton");
    expect(profile.certifications).toContain("gots");
    expect(profile.specifications.some((spec) => spec.startsWith("GSM"))).toBe(true);
    expect(profile.specifications.some((spec) => spec.startsWith("Size"))).toBe(true);
  });
});

describe("communication record", () => {
  it("groups replies into one thread and keeps the dates apart", () => {
    const profile = analyse([
      message({ inbound: true, subject: "Towels", body: "Enquiry", date: ago(50) }),
      message({ inbound: false, subject: "Re: Towels", body: "Reply", date: ago(49) }),
      message({ inbound: true, subject: "RE: Towels", body: "Thanks", date: ago(48) }),
      message({ inbound: true, subject: "Bed linen", body: "Separate", date: ago(10) }),
    ]);

    expect(profile.threadCount).toBe(2);
    expect(profile.messageCount).toBe(4);
    expect(profile.inboundCount).toBe(3);
    expect(profile.firstContactAt).toBe(ago(50));
    expect(profile.lastMessageAt).toBe(ago(10));
    expect(profile.lastReplyAt).toBe(ago(10));
    expect(profile.lastSubject).toBe("Bed linen");
  });

  it("separates the last message from the last buyer reply", () => {
    const profile = analyse([
      message({ inbound: true, subject: "Towels", body: "Enquiry", date: ago(50) }),
      message({ inbound: false, subject: "Re: Towels", body: "Our reply", date: ago(5) }),
    ]);
    expect(profile.lastMessageAt).toBe(ago(5));
    expect(profile.lastReplyAt).toBe(ago(50));
  });
});

describe("no guessing", () => {
  it("leaves every unknown field undefined rather than inventing one", () => {
    const profile = analyse([message({ inbound: true, subject: "Hello", body: "Hi", date: ago(5) })]);
    expect(profile.companyType).toBeUndefined();
    expect(profile.productInterests).toEqual([]);
    expect(profile.samples).toEqual([]);
    expect(profile.quotations).toEqual([]);
    expect(profile.orders).toEqual([]);
    expect(profile.nextAction.dueAt).toBeUndefined();
  });

  it("handles an empty correspondence without throwing", () => {
    const profile = analyse([]);
    expect(profile.stage).toBe("potential_verify");
    expect(profile.messageCount).toBe(0);
    expect(profile.threadCount).toBe(0);
  });
});
