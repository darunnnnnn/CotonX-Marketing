/**
 * The contract between the requirement and the model.
 *
 * Every field here is a line in the COTONEX extraction document, and the
 * order follows it: person, company, location, interests, communication,
 * lead source, marketing permission (section 3), then samples, quotations,
 * orders and next action (section 4).
 *
 * Two rules from the document shape the schema itself rather than the prompt:
 *
 *   "Do not invent, assume or fill missing details from guesswork."
 *      -> every field is optional, and a missing field is an expected answer
 *         rather than a failure. Nothing has a default.
 *
 *   "Preserve source references so any record can be verified."
 *      -> every value travels with the quote it came from. The quote is also
 *         what makes the answer checkable: a quote that is not in the thread
 *         is a fabrication, and the caller drops it before it is stored.
 */

/** A value the model found, with the words that prove it. */
export type Claim = {
  value: string;
  /** Verbatim from the correspondence. Checked, not trusted. */
  quote: string;
};

export const BUYER_STAGES = [
  "new_enquiry",
  "active",
  "awaiting_buyer_reply",
  "sample_requested",
  "sample_sent",
  "sample_feedback",
  "quotation",
  "order_received",
  "repeat_buyer",
  "past_buyer",
  "dormant",
  "not_interested",
  "future_follow_up",
  "trade_fair_lead",
  "potential_verify",
] as const;

export const LEAD_SOURCES = [
  "email",
  "website_enquiry",
  "system_forwarded_enquiry",
  "trade_fair",
  "referral",
  "outbound",
  "unknown",
] as const;

/* The schema handed to Gemini. Written out rather than generated so that the
   wording the model reads is the wording a person can check against the PDF. */
export const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    /* ---- section 3: person ---- */
    full_name: claim("The buyer's own full name, from their signature. Never a colleague's, never a name from a quoted or forwarded header."),
    designation: claim("Their job title exactly as they write it, e.g. Purchase Manager, Head of Sourcing."),
    department: claim("Their department or buying role if stated: Purchasing, Sourcing, Merchandising, Design."),
    phone: claim("Their phone number including country code."),
    whatsapp: claim("A WhatsApp number ONLY where the text says WhatsApp. Never assume a phone number is also WhatsApp."),
    other_emails: claims("Any OTHER email address belonging to THIS SAME person - an address they ask you to copy, a second address they sign with, or one they say is theirs. Never a colleague's address, never ours."),

    /* ---- section 3: company ---- */
    company_name: claim("The buyer's company. Include it even when it carries no Ltd/GmbH/BV suffix."),
    brand: claim("A brand or label they represent, where it differs from the company name."),
    website: claim("Their company website. Not a social profile."),
    company_type: claim("One of: brand, importer, retailer, wholesaler, buying house, sourcing agent, distributor, chain store. Only when the text makes it clear."),

    /* ---- section 3: location ---- */
    country: claim("The country the buyer is based in. Evidence only - a port, a VAT prefix, an address, a currency, a stated city. Never guess from a personal name or the language they write in."),
    city: claim("Their city."),
    address: claim("Their full business address."),

    /* ---- section 3: interests ---- */
    product_categories: claims("Product categories they discussed: bed linen, towels, bathrobes, kitchen textiles, table linen."),
    products: claims("Specific products named: bath towel, duvet cover, fitted sheet, waffle robe."),
    materials: claims("Fabric or material requirements: 100% cotton, organic cotton, linen, bamboo, microfibre."),
    gsm: claims("GSM or weight requirements, as written: '500 GSM', '400-450 gsm'."),
    sizes: claims("Sizes required: '70x140 cm', 'king size', '50x90'."),
    colours: claims("Colours named: white, anthracite, Pantone 19-4052."),
    prints: claims("Prints, designs or patterns: jacquard, stripe, waffle, embroidery, digital print."),
    other_specs: claims("Any other requirement: thread count, yarn count, packing, labelling, certification needs."),
    certifications: claims("Certifications asked for: OEKO-TEX, GOTS, BSCI, Sedex, GRS."),

    /* ---- section 2: status ---- */
    stage: {
      type: "string",
      enum: BUYER_STAGES,
      description:
        "The buyer's CURRENT position. Use potential_verify when the mail does not prove any other. " +
        "awaiting_buyer_reply means we wrote last and they did not answer - state that, never infer they lost interest.",
    },
    stage_reason: { type: "string", description: "One sentence, citing what in the thread decides it." },
    stage_tags: {
      type: "array",
      items: { type: "string", enum: BUYER_STAGES },
      description:
        "EVERY stage this relationship has ever passed through, oldest first. History is kept, never overwritten: " +
        "a buyer who sampled in 2023 and ordered in 2024 carries both.",
    },

    /* ---- section 3: communication ---- */
    summary: { type: "string", description: "Two or three sentences on what this correspondence was about and where it ended." },

    /* ---- section 3: lead source and permission ---- */
    lead_source: { type: "string", enum: LEAD_SOURCES, description: "Only when stated or clearly evidenced. Otherwise unknown." },
    lead_source_quote: { type: "string", description: "The words that evidence the lead source." },
    opted_out: { type: "boolean", description: "True only where they explicitly ask to unsubscribe, stop emails, or not be contacted." },
    opt_out_quote: { type: "string", description: "Their exact words asking to stop." },

    /* ---- section 4: activity ---- */
    samples: {
      type: "array",
      description: "One entry per sample discussed.",
      items: {
        type: "object",
        properties: {
          product: { type: "string" },
          requested_date: { type: "string", description: "YYYY-MM-DD" },
          sent_date: { type: "string", description: "YYYY-MM-DD" },
          courier: { type: "string" },
          tracking: { type: "string" },
          status: { type: "string", description: "requested, in progress, sent, feedback pending, approved, rework or rejected" },
          feedback: { type: "string" },
          pending_changes: { type: "string" },
          quote: { type: "string" },
        },
      },
    },
    quotations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          reference: { type: "string" },
          requested_date: { type: "string" },
          sent_date: { type: "string" },
          product: { type: "string" },
          quantity: { type: "string" },
          moq: { type: "string" },
          price: { type: "string" },
          currency: { type: "string" },
          valid_until: { type: "string" },
          negotiation_notes: { type: "string" },
          quote: { type: "string" },
        },
      },
    },
    orders: {
      type: "array",
      description: "Confirmed orders only. An estimate or an enquiry is not an order.",
      items: {
        type: "object",
        properties: {
          po_number: { type: "string" },
          order_date: { type: "string" },
          product: { type: "string" },
          quantity: { type: "string" },
          value: { type: "string" },
          currency: { type: "string" },
          status: { type: "string", description: "Order or shipment status where the mail says." },
          confirmed: { type: "boolean" },
          quote: { type: "string" },
        },
      },
    },

    /* ---- section 4: next action ---- */
    next_action: { type: "string", description: "What is actually pending." },
    next_action_owner: { type: "string", enum: ["cotonex", "buyer", "nobody"] },
    follow_up_date: { type: "string", description: "YYYY-MM-DD, and ONLY where a date was agreed in writing. Never computed from silence." },
    merchandiser: { type: "string", description: "The COTONEX person handling this buyer, where the mail names one." },

    /* ---- section 5: the buyer inside a forwarded enquiry ---- */
    forwarded_buyer: {
      type: "object",
      description:
        "Fill this ONLY when the sender is an automated website or portal notification carrying a real buyer's enquiry. " +
        "The requirement is explicit that such a lead must not be discarded: capture the original buyer, not the system sender.",
      properties: {
        name: { type: "string" },
        email: { type: "string" },
        phone: { type: "string" },
        company: { type: "string" },
        country: { type: "string" },
        message: { type: "string" },
      },
    },

    /* ---- the gate ---- */
    is_buyer: {
      type: "boolean",
      description:
        "False ONLY for someone who cannot be sold home textiles: a yarn/fabric/trim supplier selling TO us, a freight " +
        "forwarder, bank, auditor, software vendor, recruiter or job seeker. A sourcing agent, buying house or trading " +
        "company acting for a buyer IS a buyer. When unsure, answer true and set stage to potential_verify - " +
        "the requirement would rather hold a doubtful contact than lose a real one.",
    },
    not_buyer_reason: { type: "string", description: "Why not, in a few words, when is_buyer is false." },
  },
  required: ["is_buyer", "stage", "summary"],
} as const;

function claim(description: string) {
  return {
    type: "object",
    description,
    properties: {
      value: { type: "string" },
      quote: { type: "string", description: "The exact words from the correspondence that carry this value." },
    },
  };
}

function claims(description: string) {
  return {
    type: "array",
    description,
    items: {
      type: "object",
      properties: {
        value: { type: "string" },
        quote: { type: "string" },
      },
    },
  };
}

export const SYSTEM_PROMPT = `You extract buyer records from the email history of COTONEX, a home-textile exporter in India selling bed linen, towels, bathrobes and kitchen textiles.

You are given one correspondent's entire correspondence with COTONEX. Messages are marked BUYER (they wrote it) or COTONEX (we wrote it). Direction decides meaning: "please send a sample" from BUYER is a request; from COTONEX it is an offer. Never read one as the other.

THREE RULES, FROM THE REQUIREMENT DOCUMENT:

1. NEVER GUESS. Fill a field only from words actually present. Omit the field entirely when the correspondence does not say. A missing field is correct; an invented one corrupts the database.

2. EVERY VALUE CARRIES ITS PROOF. For each field, give the verbatim quote it came from - copied exactly, not paraphrased. A value whose quote cannot be found in the text will be discarded.

3. KEEP HISTORY. stage is where they are now. stage_tags is every stage they have ever been through, oldest first. Never drop an earlier stage because a later one happened.

ON IDENTITY: take the name, title and company from THIS correspondent's own signature. Mail often contains forwarded headers, quoted replies and other people's signatures - a name that appears after "From:" or inside a quoted block is not this person. If their own name is not written anywhere, omit it.

ON BEING A BUYER: answer is_buyer false only for someone who cannot be sold to. If you are unsure, answer true with stage potential_verify. Missing a real buyer is the one outcome this task must avoid; an extra doubtful contact is acceptable.

Return JSON only, matching the schema.`;
