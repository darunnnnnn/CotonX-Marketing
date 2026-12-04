import { describe, expect, it } from "vitest";
import {
  clearManualSelection,
  describeFilter,
  resolveAudience,
  toggleContact,
} from "./audience";
import { EMPTY_AUDIENCE } from "../domain/types";
import type { AudienceFilter, Company, Contact, Suppression } from "../domain/types";

const company = (over: Partial<Company> = {}): Company => ({
  id: "co-1",
  name: "Demir Tekstil",
  countryCode: "TR",
  country: "Turkey",
  industry: "Apparel",
  verified: true,
  sources: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

const contact = (over: Partial<Contact> = {}): Contact => ({
  id: "c-1",
  companyId: "co-1",
  email: "aylin@demirtekstil.com",
  rolePriority: "high",
  preferredLanguage: "en",
  status: "never_contacted",
  sequencePosition: {},
  verified: true,
  sources: [],
  doNotContact: false,
  callConsent: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

const filter = (over: Partial<AudienceFilter> = {}): AudienceFilter => ({
  ...EMPTY_AUDIENCE,
  ...over,
});

describe("resolveAudience", () => {
  it("includes a verified, contactable buyer in the selected region", () => {
    const audience = resolveAudience(filter({ countryCodes: ["TR"] }), [contact()], [company()]);

    expect(audience.recipients).toHaveLength(1);
    expect(audience.matched).toBe(1);
    expect(audience.byCountry).toEqual([{ code: "TR", name: "Turkey", count: 1 }]);
  });

  it("leaves out contacts in other regions entirely", () => {
    const audience = resolveAudience(filter({ countryCodes: ["IT"] }), [contact()], [company()]);

    expect(audience.rows).toHaveLength(0);
    expect(audience.matched).toBe(0);
  });

  /* The reply-stop rule is the one guardrail that must never be defeatable
     from the UI, so it is asserted at the audience level too. */
  it("blocks a buyer the sales team is already talking to, and says why", () => {
    const audience = resolveAudience(
      filter(),
      [contact({ status: "buyer_replied" })],
      [company()],
    );

    expect(audience.rows).toHaveLength(1);
    expect(audience.rows[0].blocked).toBe("human_owned");
    expect(audience.rows[0].selected).toBe(false);
    expect(audience.recipients).toHaveLength(0);
    expect(audience.blockedTally.human_owned).toBe(1);
  });

  it("blocks a suppressed address", () => {
    const suppressions: Suppression[] = [
      {
        id: "s-1",
        value: "AYLIN@demirtekstil.com",
        scope: "email",
        reason: "unsubscribe",
        at: "2026-02-01T00:00:00.000Z",
      },
    ];

    const audience = resolveAudience(filter(), [contact()], [company()], suppressions);

    expect(audience.rows[0].blocked).toBe("suppressed");
  });

  it("blocks every address on a suppressed domain", () => {
    const suppressions: Suppression[] = [
      {
        id: "s-1",
        value: "demirtekstil.com",
        scope: "domain",
        reason: "complaint",
        at: "2026-02-01T00:00:00.000Z",
      },
    ];

    const audience = resolveAudience(
      filter(),
      [contact({ id: "c-2", email: "sourcing@demirtekstil.com" })],
      [company()],
      suppressions,
    );

    expect(audience.rows[0].blocked).toBe("suppressed");
  });

  it("blocks do-not-contact and unverified contacts", () => {
    const audience = resolveAudience(
      filter({ verifiedOnly: false }),
      [
        contact({ id: "c-1", doNotContact: true }),
        contact({ id: "c-2", email: "b@x.com", verified: false }),
      ],
      [company()],
    );

    expect(audience.rows.find((row) => row.contact.id === "c-1")?.blocked).toBe("do_not_contact");
    expect(audience.rows.find((row) => row.contact.id === "c-2")?.blocked).toBe("unverified");
    expect(audience.recipients).toHaveLength(0);
  });

  it("shows an unapproved contact as held back rather than hiding them", () => {
    /* The default filter must not drop unapproved contacts before the block
       is reached. A database built from mailbox history arrives with nobody
       approved, and filtering them out would show "0 will receive this" with
       no reason given and no way to act on it — which is both unhelpful and
       the exact state that makes someone stop trusting the count. */
    const audience = resolveAudience(
      { ...EMPTY_AUDIENCE },
      [contact({ id: "c-9", email: "new@demirtekstil.com", verified: false })],
      [company()],
    );

    expect(audience.rows).toHaveLength(1);
    expect(audience.rows[0].blocked).toBe("unverified");
    expect(audience.blockedTally.unverified).toBe(1);
    /* Visible, but still not mailable: the block is what prevents the send. */
    expect(audience.recipients).toHaveLength(0);
  });

  it("filters on buying role, industry and quiet period", () => {
    const now = Date.parse("2026-11-12T00:00:00.000Z");
    const contacts = [
      contact({ id: "c-1", rolePriority: "high", lastTouchAt: "2026-11-10T00:00:00.000Z" }),
      contact({ id: "c-2", email: "b@x.com", rolePriority: "low" }),
      contact({ id: "c-3", email: "c@x.com", rolePriority: "high" }),
    ];

    const audience = resolveAudience(
      filter({ buyingRolesOnly: true, industries: ["Apparel"], notContactedInDays: 30 }),
      contacts,
      [company()],
      [],
      now,
    );

    /* c-2 is the wrong role; c-1 was contacted two days ago. Only c-3, who has
       never been contacted, is both a buying role and overdue. */
    expect(audience.recipients.map((row) => row.contact.id)).toEqual(["c-3"]);
  });

  it("treats a contact who has never been touched as overdue", () => {
    const audience = resolveAudience(
      filter({ notContactedInDays: 90 }),
      [contact({ lastTouchAt: undefined })],
      [company()],
    );

    expect(audience.recipients).toHaveLength(1);
  });

  it("honours a hand-picked contact the filter would have missed", () => {
    const audience = resolveAudience(
      filter({ countryCodes: ["IT"], includeIds: ["c-1"] }),
      [contact()],
      [company()],
    );

    expect(audience.recipients.map((row) => row.contact.id)).toEqual(["c-1"]);
  });

  it("honours a hand-removed contact over everything else", () => {
    const audience = resolveAudience(
      filter({ countryCodes: ["TR"], includeIds: ["c-1"], excludeIds: ["c-1"] }),
      [contact()],
      [company()],
    );

    expect(audience.recipients).toHaveLength(0);
    expect(audience.rows[0].selected).toBe(false);
  });
});

describe("toggleContact", () => {
  it("moves a contact between the included and excluded sets rather than both", () => {
    const off = toggleContact(filter(), "c-1", false);
    expect(off.excludeIds).toEqual(["c-1"]);
    expect(off.includeIds).toEqual([]);

    const on = toggleContact(off, "c-1", true);
    expect(on.includeIds).toEqual(["c-1"]);
    expect(on.excludeIds).toEqual([]);
  });

  it("clears both sets when the manual selection is reset", () => {
    const touched = toggleContact(filter(), "c-1", false);
    const reset = clearManualSelection(touched);

    expect(reset.includeIds).toEqual([]);
    expect(reset.excludeIds).toEqual([]);
  });
});

describe("describeFilter", () => {
  it("summarises an empty filter as every country", () => {
    expect(describeFilter(filter())).toContain("All countries");
  });

  it("collapses a long country list to a count", () => {
    const text = describeFilter(filter({ countryCodes: ["TR", "IT", "ES", "PT", "DE"] }));
    expect(text).toContain("5 countries");
  });

  it("mentions hand-removed contacts", () => {
    expect(describeFilter(filter({ excludeIds: ["c-1", "c-2"] }))).toContain("2 removed by hand");
  });
});
