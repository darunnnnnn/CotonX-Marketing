import { describe, expect, it } from "vitest";
import {
  MERGE_FIELDS,
  MERGE_FIELDS_BY_GROUP,
  fieldCoverage,
  resolveFields,
  scanTags,
} from "./mergeFields";
import type { MergeIntelligence, MergeSource } from "./mergeFields";
import { renderMessage } from "./broadcast";

const contact = (over: Partial<MergeSource["contact"]> = {}) => ({
  name: "Aylin Demir",
  email: "aylin@demirtekstil.com",
  designation: "Head of Sourcing",
  roleCategory: "sourcing",
  rolePriority: "high" as const,
  phone: "+90 212 555 0100",
  linkedin: "linkedin.com/in/aylindemir",
  preferredLanguage: "English",
  ...over,
});

const company = () => ({
  name: "Demir Tekstil",
  country: "Turkey",
  countryCode: "TR",
  city: "Istanbul",
  website: "demirtekstil.com",
  domain: "demirtekstil.com",
  industry: "Home textiles",
  employeeCount: 120,
});

const intelligence = (over: MergeIntelligence = {}): MergeIntelligence => ({
  stage: "quotation",
  stageTags: ["new_enquiry", "sample_sent", "quotation"],
  productInterests: ["kitchen textiles", "bath linen"],
  materials: ["organic cotton"],
  certifications: ["GOTS", "OEKO-TEX"],
  whatsapp: "+90 532 555 0100",
  city: "Istanbul",
  address: "Merkez Mah. 14",
  companyType: "Importer",
  lastSubject: "Re: Sample request — kitchen towels",
  lastReplyAt: "2026-10-28T09:00:00.000Z",
  lastMessageAt: "2026-11-02T09:00:00.000Z",
  firstContactAt: "2024-03-14T09:00:00.000Z",
  threadCount: 7,
  mails: 24,
  samples: [{ product: "Waffle kitchen towel", status: "Delivered" }],
  quotations: [{ product: "Bath towel 500 GSM", reference: "QT-2026-114" }],
  orders: [{ product: "Kitchen towel set", poNumber: "PO-88412" }],
  nextAction: { owner: "cotonex", what: "Send revised quotation" },
  leadSource: "trade_fair",
  ...over,
});

const now = new Date("2026-12-05T00:00:00.000Z");

describe("the field catalogue", () => {
  it("has no duplicate tags", () => {
    const tags = MERGE_FIELDS.map((item) => item.tag);
    expect(new Set(tags).size).toBe(tags.length);
  });

  it("puts every field in exactly one group", () => {
    const grouped = MERGE_FIELDS_BY_GROUP.flatMap((entry) => entry.fields);
    expect(grouped).toHaveLength(MERGE_FIELDS.length);
  });

  it("reaches the buyer intelligence the scan records, not just the contact row", () => {
    const values = resolveFields({
      contact: contact(),
      company: company(),
      intelligence: intelligence(),
      now,
    });

    expect(values.stage).toBe("Quotation / Price / MOQ discussion");
    expect(values.product_interests).toBe("kitchen textiles and bath linen");
    expect(values.certifications).toBe("GOTS and OEKO-TEX");
    expect(values.last_sample_product).toBe("Waffle kitchen towel");
    expect(values.last_quotation_reference).toBe("QT-2026-114");
    expect(values.last_order_reference).toBe("PO-88412");
    expect(values.next_action).toBe("Send revised quotation");
    expect(values.lead_source).toBe("Trade fair / meeting");
    expect(values.whatsapp).toBe("+90 532 555 0100");
    expect(values.business_address).toBe("Merkez Mah. 14");
    expect(values.thread_count).toBe("7");
  });

  it("counts the days since the buyer last wrote", () => {
    const values = resolveFields({
      contact: contact(),
      company: company(),
      intelligence: intelligence(),
      now,
    });

    expect(values.days_since_reply).toBe("37");
    expect(values.days_since_contact).toBe("32");
  });

  it("never emits an empty greeting", () => {
    const values = resolveFields({ contact: contact({ name: undefined }), now });

    expect(values.first_name).toBe("there");
    expect(values.contact_name).toBe("there");
    expect(values.company_name).toBe("your team");
    expect(values.country).toBe("your market");
  });

  it("falls back rather than inventing, for a contact the scan never saw", () => {
    const values = resolveFields({ contact: contact(), company: company(), now });

    expect(values.stage).toBe("");
    expect(values.last_order_reference).toBe("");
    expect(values.product_interests).toBe("home textiles");
    /* What the contact row does hold still comes through. */
    expect(values.designation).toBe("Head of Sourcing");
    expect(values.city).toBe("Istanbul");
  });

  it("reads the most recent activity row, not the first", () => {
    const values = resolveFields({
      contact: contact(),
      intelligence: {
        orders: [{ poNumber: "PO-1" }, { poNumber: "PO-2" }],
      },
      now,
    });

    expect(values.last_order_reference).toBe("PO-2");
    expect(values.order_count).toBe("2");
  });

  it("survives an activity row of the wrong shape", () => {
    const values = resolveFields({
      contact: contact(),
      intelligence: { samples: ["nonsense", null, 7] as unknown[] },
      now,
    });

    expect(values.last_sample_product).toBe("");
    expect(values.sample_count).toBe("3");
  });
});

describe("scanning a message for tags", () => {
  it("separates fields that resolve from ones that never will", () => {
    const found = scanTags("Hi {{first_name}}", "About {{top_interest}} and {{frist_name}}");

    expect(found.known.sort()).toEqual(["first_name", "top_interest"]);
    expect(found.unknown).toEqual(["frist_name"]);
  });
});

describe("coverage across an audience", () => {
  it("says how many recipients a field can actually be filled for", () => {
    const sources: MergeSource[] = [
      { contact: contact(), intelligence: intelligence(), now },
      { contact: contact({ email: "b@x.com" }), intelligence: {}, now },
      { contact: contact({ email: "c@x.com" }), now },
    ];

    const [entry] = fieldCoverage(["last_sample_product"], sources);

    expect(entry).toMatchObject({ filled: 1, total: 3, label: "Last sample" });
  });
});

describe("rendering a message", () => {
  it("fills intelligence fields in the subject, body and preheader", () => {
    const message = renderMessage(
      {
        subject: "{{company_name}} — following up on {{last_quotation_reference}}",
        body: "Hi {{first_name}},\n\nYou asked about {{top_interest}} in {{certifications}}.",
        preheader: "Last spoke {{last_reply_date}}",
        fromName: "Cotonex Sourcing",
        fromEmail: "sales@cotonex.com",
      },
      contact(),
      company(),
      intelligence(),
      now,
    );

    expect(message.subject).toBe("Demir Tekstil — following up on QT-2026-114");
    expect(message.body).toContain("Hi Aylin,");
    expect(message.body).toContain("kitchen textiles in GOTS and OEKO-TEX");
    expect(message.preheader).toBe("Last spoke 28 October 2026");
  });

  it("leaves an unknown tag exactly as written rather than blanking it", () => {
    const message = renderMessage(
      { subject: "{{frist_name}}", body: "x", preheader: undefined },
      contact(),
      company(),
      undefined,
      now,
    );

    expect(message.subject).toBe("{{frist_name}}");
  });

  it("still renders for a contact with no company and no intelligence", () => {
    const message = renderMessage(
      { subject: "Hello {{company_name}}", body: "Hi {{first_name}} in {{country}}" },
      contact({ name: undefined }),
      undefined,
      undefined,
      now,
    );

    expect(message.subject).toBe("Hello your team");
    expect(message.body).toBe("Hi there in your market");
  });
});
