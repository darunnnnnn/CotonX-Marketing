/**
 * The vocabulary of the buying process, as distinct from the vocabulary that
 * says "this is a buyer".
 *
 * `lexicon.ts` answers one question — is this correspondent worth a campaign —
 * and scores words for it. This file answers a different one: *where in the
 * relationship are we*, and *what did we actually discuss*. The requirement
 * asks for fifteen lifecycle stages, sample and quotation and order trackers,
 * and the product detail underneath them, and none of that is a score.
 *
 * Kept separate so the scoring lexicon stays tuned for scoring. A word can
 * appear in both with different weight and different meaning: "sample" is
 * worth two points there and is a stage transition here.
 *
 * Every phrase is matched case-insensitively on word boundaries. Where a
 * stage can be claimed by either side of the correspondence, the direction
 * matters and is checked by the caller, not here — "we sent the sample" and
 * "please send a sample" are the same noun and opposite facts.
 */

/** A phrase, and what it means when the buyer wrote it or we did. */
export type Phrase = {
  term: string;
  /** Shown as the evidence for whatever this phrase decided. */
  note?: string;
};

const phrases = (...terms: string[]): Phrase[] => terms.map((term) => ({ term }));

/* --------------------------------------------------------------- samples -- */

/** The buyer asking for a sample. Inbound. */
export const SAMPLE_REQUEST: Phrase[] = [
  ...phrases(
    /* The article is where a phrase list quietly fails: people write "send a
       sample" far more often than "send sample", and a list that only has
       the second finds neither. Both forms, for every verb that matters. */
    "send us a sample",
    "send me a sample",
    "send a sample",
    "send sample",
    "send samples",
    "send us samples",
    "sample request",
    "request a sample",
    "requesting samples",
    "could you send a sample",
    "could you send sample",
    "can you send a sample",
    "can you send sample",
    "please send a sample",
    "please send sample",
    "please send samples",
    "provide a sample",
    "receive a sample",
    "sample required",
    "need samples",
    "we need a sample",
    "would like to receive samples",
    "like to see samples",
    "sample order",
    "sampling",
    "develop a sample",
    "sample development",
    "counter sample",
    "lab dip",
    "strike off",
    "strike-off",
    "proto sample",
    "salesman sample",
    "swatch",
    "swatches",
    "muster senden",
    "bemusterung",
    "echantillon",
    "échantillon",
    "muestra",
    "campione",
  ),
];

/** Us dispatching one. Outbound. */
export const SAMPLE_SENT: Phrase[] = [
  ...phrases(
    "sample has been sent",
    "samples have been sent",
    "sample dispatched",
    "samples dispatched",
    "we have dispatched",
    "sample is on the way",
    "sample courier",
    "courier details",
    "tracking number",
    "awb",
    "air waybill",
    "shipped the sample",
    "sample shipped",
    "sample sent today",
    "handed over to dhl",
    "picked up by fedex",
  ),
];

/** The buyer reacting to one. Inbound. */
export const SAMPLE_FEEDBACK: Phrase[] = [
  ...phrases(
    "received the sample",
    "received your sample",
    "sample received",
    "we have checked the sample",
    "sample feedback",
    "sample is approved",
    "sample approved",
    "approve the sample",
    "sample rejected",
    "not approved",
    "quality is not",
    "please rework",
    "needs rework",
    "revised sample",
    "change the colour",
    "change the color",
    "too thin",
    "too heavy",
    "shade is",
    "hand feel",
  ),
];

/* ------------------------------------------------------------ quotations -- */

export const QUOTATION_TERMS: Phrase[] = [
  ...phrases(
    "quotation",
    "quote",
    "quoted price",
    "best price",
    "price list",
    "pricelist",
    "rfq",
    "request for quotation",
    "proforma",
    "pro forma",
    "pi number",
    "unit price",
    "fob price",
    "cif price",
    "target price",
    "price offer",
    "cost sheet",
    "costing",
    "moq",
    "minimum order quantity",
    "angebot",
    "offerte",
    "devis",
    "presupuesto",
    "preventivo",
  ),
];

/** Haggling. Tells a quotation apart from a live negotiation. */
export const NEGOTIATION_TERMS: Phrase[] = [
  ...phrases(
    "too expensive",
    "reduce the price",
    "better price",
    "price is high",
    "revise the price",
    "discount",
    "last price",
    "final price",
    "match the price",
    "competitive price",
  ),
];

/* ---------------------------------------------------------------- orders -- */

export const ORDER_TERMS: Phrase[] = [
  ...phrases(
    "purchase order",
    "please find our po",
    "po attached",
    "order confirmation",
    "confirm the order",
    "we confirm the order",
    "place the order",
    "placing an order",
    "order placed",
    "order confirmed",
    "proceed with the order",
    "go ahead with production",
    "bulk order",
    "bulk production",
    "shipment schedule",
    "bill of lading",
    "letter of credit",
    "bestellung",
    "commande",
    "pedido",
    "ordine",
  ),
];

/** Says this is a confirmed order rather than talk about one. */
export const ORDER_CONFIRMED: Phrase[] = [
  ...phrases(
    "purchase order",
    "order confirmation",
    "we confirm the order",
    "order confirmed",
    "po attached",
    "please find our po",
    "proceed with the order",
    "letter of credit",
    "bill of lading",
  ),
];

/* ------------------------------------------------------------- the exits -- */

/** The buyer saying no. Inbound only — our own "unfortunately" is not this. */
export const NOT_INTERESTED: Phrase[] = [
  ...phrases(
    "not interested",
    "no longer interested",
    "we have decided not to",
    "decided to go with another",
    "chosen another supplier",
    "selected another supplier",
    "going with a different supplier",
    "project is cancelled",
    "project has been cancelled",
    "we are cancelling",
    "do not proceed",
    "will not proceed",
    "not proceeding",
    "no requirement at the moment",
    "no requirement currently",
    "we already have a supplier",
    "kein interesse",
    "pas intéressé",
    "no estamos interesados",
  ),
];

/** The buyer asking us to come back later. Inbound. */
export const FUTURE_FOLLOW_UP: Phrase[] = [
  ...phrases(
    "next season",
    "contact us next",
    "get back to us in",
    "reconnect in",
    "follow up in",
    "check back",
    "revert after",
    "after the new year",
    "next collection",
    "new collection",
    "for the coming season",
    "budget next year",
    "planning for next",
    "later in the year",
    "in a few months",
  ),
];

/** An explicit marketing opt-out. Must be honoured, not scored. */
export const UNSUBSCRIBE_REQUEST: Phrase[] = [
  ...phrases(
    "unsubscribe",
    "remove me from your list",
    "remove us from your mailing",
    "stop sending me",
    "stop emailing",
    "do not contact us",
    "do not contact me",
    "do not email us again",
    "take me off",
    "opt out",
    "opt-out",
    "no further emails",
    "stop these emails",
    "abmelden",
    "désinscrire",
    "darse de baja",
  ),
];

/* ----------------------------------------------------------- lead source -- */

/** A website or portal form that forwarded a real person's enquiry. */
export const FORWARDED_ENQUIRY: Phrase[] = [
  ...phrases(
    "new enquiry from website",
    "new inquiry from website",
    "contact form submission",
    "new contact form",
    "form submission",
    "website enquiry",
    "website inquiry",
    "new message from your website",
    "a new enquiry has been received",
    "someone has filled",
    "lead from",
    "new lead",
    "buyer enquiry received",
    "indiamart",
    "tradeindia",
    "alibaba",
    "exportersindia",
    "go4worldbusiness",
    "europages",
    "kompass",
  ),
];

export const TRADE_FAIR: Phrase[] = [
  ...phrases(
    "heimtextil",
    "ambiente",
    "maison objet",
    "maison&objet",
    "index dubai",
    "intertextile",
    "texworld",
    "premiere vision",
    "première vision",
    "home textiles sourcing",
    "the hotel show",
    "trade fair",
    "trade show",
    "at the fair",
    "met you at",
    "we met at",
    "visited your stand",
    "your booth",
    "our booth",
    "stand number",
    "hall ",
  ),
];

export const REFERRAL: Phrase[] = [
  ...phrases(
    "referred by",
    "recommended by",
    "was referred to",
    "your name was given",
    "on the recommendation of",
    "a colleague suggested",
    "introduced us",
    "introduction to",
    "cc'ing",
    "putting you in touch",
  ),
];

/* ---------------------------------------------------------- company type -- */

/** What kind of business the counterparty is, where they say so. */
export const COMPANY_TYPES: { type: string; terms: string[] }[] = [
  {
    type: "Buying house",
    terms: ["buying house", "buying office", "buying agent", "we buy on behalf"],
  },
  {
    type: "Sourcing agent",
    terms: ["sourcing agent", "sourcing office", "sourcing company", "on behalf of our client", "our principal"],
  },
  {
    type: "Importer",
    terms: ["importer", "import company", "we import", "importeur", "importador"],
  },
  {
    type: "Wholesaler",
    terms: ["wholesaler", "wholesale", "distributor", "distribution company", "grossist", "grossiste", "mayorista"],
  },
  {
    type: "Retailer",
    terms: ["retailer", "retail chain", "our stores", "store chain", "department store", "e-commerce store", "webshop", "online shop"],
  },
  {
    type: "Brand",
    terms: ["our brand", "brand owner", "private label", "own label", "our label", "licensed brand"],
  },
  {
    type: "Hotel / contract",
    terms: ["hotel group", "hospitality", "contract textiles", "for our hotels", "resort"],
  },
];

/* ------------------------------------------------------------- interests -- */

/** Product categories Cotonex sells. Matched to fill "buyer interests". */
export const PRODUCT_CATEGORIES: { label: string; terms: string[] }[] = [
  { label: "Bath towels", terms: ["bath towel", "bath towels", "hand towel", "face towel", "beach towel", "towel set", "handtuch", "serviette"] },
  { label: "Bathrobes", terms: ["bathrobe", "bath robe", "robes", "kimono robe", "bademantel", "peignoir"] },
  { label: "Bed linen", terms: ["bed linen", "bed sheet", "bedsheet", "bedsheets", "fitted sheet", "flat sheet", "pillow case", "pillowcase", "duvet cover", "quilt cover", "bettwäsche", "housse de couette"] },
  { label: "Bedspreads & quilts", terms: ["bedspread", "quilt", "comforter", "coverlet", "duvet", "bettdecke"] },
  { label: "Kitchen textiles", terms: ["kitchen towel", "tea towel", "apron", "oven glove", "pot holder", "geschirrtuch"] },
  { label: "Table linen", terms: ["table cloth", "tablecloth", "table linen", "napkin", "placemat", "table runner", "tischdecke"] },
  { label: "Bath mats & rugs", terms: ["bath mat", "bathmat", "bath rug", "door mat", "doormat", "rug", "carpet"] },
  { label: "Cushions & throws", terms: ["cushion", "cushion cover", "throw", "plaid", "blanket", "kissen", "coussin"] },
  { label: "Curtains", terms: ["curtain", "curtains", "drapery", "vorhang", "rideau"] },
  { label: "Baby & kids textiles", terms: ["baby towel", "hooded towel", "baby blanket", "swaddle", "muslin", "kids bedding"] },
  { label: "Fabric / greige", terms: ["greige", "grey fabric", "woven fabric", "knitted fabric", "terry fabric", "poplin", "percale", "sateen", "satin", "flannel", "waffle", "jacquard", "velour"] },
];

/** Fibres and treatments, recorded alongside the category. */
export const MATERIALS: string[] = [
  "organic cotton",
  "bci cotton",
  "egyptian cotton",
  "supima",
  "pima cotton",
  "recycled cotton",
  "recycled polyester",
  "cotton",
  "polyester",
  "poly cotton",
  "polycotton",
  "linen",
  "bamboo",
  "modal",
  "tencel",
  "lyocell",
  "viscose",
  "hemp",
  "microfibre",
  "microfiber",
];

export const CERTIFICATIONS: string[] = [
  "oeko-tex",
  "oekotex",
  "gots",
  "grs",
  "bsci",
  "sedex",
  "smeta",
  "wrap",
  "iso 9001",
  "fair trade",
  "fairtrade",
  "better cotton",
  "reach",
];

/* ---------------------------------------------- shared company addresses -- */

/**
 * Local parts that belong to a company rather than a person.
 *
 * The requirement is explicit: `info@` is a shared contact and must not be
 * attributed to a named person without evidence. This is the list that
 * decides, and it is used to flag, never to drop — a shared address is
 * frequently the only way into a company.
 */
export const SHARED_LOCAL_PARTS: string[] = [
  "info",
  "information",
  "sales",
  "sale",
  "contact",
  "contacts",
  "enquiry",
  "enquiries",
  "inquiry",
  "inquiries",
  "office",
  "admin",
  "administration",
  "purchase",
  "purchasing",
  "procurement",
  "buying",
  "export",
  "exports",
  "import",
  "imports",
  "order",
  "orders",
  "mail",
  "email",
  "general",
  "hello",
  "hallo",
  "team",
  "support",
  "service",
  "customerservice",
  "kontakt",
  "einkauf",
  "vertrieb",
  "bureau",
  "commercial",
  "ventas",
  "compras",
  "comercial",
  "acquisti",
  "verkoop",
  "inkoop",
];

/* ------------------------------------------------------------- matching -- */

/** Word-boundary, case-insensitive, Unicode-aware. Built once per term. */
export function phraseRegex(term: string): RegExp {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  /* A term may legitimately end in a space ("hall "), so the trailing
     boundary is optional when the term already supplies one. */
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:[^\\p{L}\\p{N}]|$)`, "iu");
}

type Matcher = { term: string; note?: string; pattern: RegExp };

const compiled = new WeakMap<object, Matcher[]>();

/** Compiles a phrase list once and caches it against the array identity. */
export function matchers(list: Phrase[]): Matcher[] {
  const cached = compiled.get(list);
  if (cached) return cached;
  const built = list.map((entry) => ({ ...entry, pattern: phraseRegex(entry.term) }));
  compiled.set(list, built);
  return built;
}

/** The first phrase from `list` that appears in `text`, or undefined. */
export function firstMatch(text: string, list: Phrase[]): string | undefined {
  for (const matcher of matchers(list)) {
    if (matcher.pattern.test(text)) return matcher.term;
  }
  return undefined;
}

/** Every phrase from `list` that appears in `text`. */
export function allMatches(text: string, list: Phrase[]): string[] {
  return matchers(list)
    .filter((matcher) => matcher.pattern.test(text))
    .map((matcher) => matcher.term);
}

/** Plain-string version, for the lists that are not annotated. */
export function matchesAny(text: string, terms: string[]): string[] {
  return terms.filter((term) => phraseRegex(term).test(text));
}
