/**
 * The model, asked only what the rules could not settle.
 *
 * The deterministic layers dispose of most mail for nothing. What survives is
 * genuinely ambiguous: a generic .com with no signature, a correspondent whose
 * country is nowhere in the text, an agent who might be buying or might be
 * selling. Those are worth paying for; the rest are not.
 *
 * The answer comes back in the same shape as a rule's answer — a verdict plus
 * the evidence for it — so a model's opinion is readable beside a rule's and
 * carries no more authority on the screen than it has earned.
 */

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

/** The cheapest current-generation model; 2.5-flash-lite is closed to new keys. */
export const DEFAULT_MODEL = "gemini-3.1-flash-lite";

export type GeminiVerdict = {
  verdict: "buyer" | "review" | "not_buyer";
  /** ISO-3166 alpha-2, or undefined when the thread genuinely does not say. */
  countryCode?: string;
  countryConfidence?: "high" | "medium" | "low";
  /** Short quotes from the thread. Shown to the reader as the justification. */
  reasons: string[];
  /** Set when the call failed, so a failure is visible rather than silent. */
  error?: string;
};

export type GeminiInput = {
  email: string;
  /** Their messages only — ours would describe us, not them. */
  subjects: string[];
  body: string;
};

const SYSTEM = `You classify B2B email correspondents for a home-textile exporter in India that sells bed linen, towels and bathrobes.

Decide two things about the CORRESPONDENT (not the exporter):

1. verdict
   "buyer"     - a company that buys or could buy home textiles: importer, wholesaler, retailer, brand, buying house, sourcing agent acting for a buyer.
   "not_buyer" - anyone who cannot be sold to: a supplier of yarn/fabric/trims, a freight forwarder, customs agent, bank, auditor, software vendor, recruiter, government body, helpdesk or ticketing robot (zendesk, freshdesk), or an automated system address.
   "review"    - genuinely unclear from this thread.

2. country - where the CORRESPONDENT is based, as an ISO-3166 alpha-2 code.
   Use evidence such as a port of discharge, a VAT prefix, a currency, an address, a public holiday, a stated city. Do NOT guess from a personal name or a language alone.
   Omit the field entirely when the thread does not support a country.

Return JSON only:
{"verdict":"buyer|review|not_buyer","country_code":"XX","country_confidence":"high|medium|low","reasons":["short quote or fact","..."]}

Each reason must be something actually present in the thread, at most 8 words. Give 1-4 reasons. Omit country_code and country_confidence if unknown.`;

const ALLOWED = new Set(["buyer", "review", "not_buyer"]);

/**
 * One classification. Network and parse failures are returned rather than
 * thrown: a scan over thousands of threads must not stop because one call
 * timed out, and a row that failed should say so.
 */
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Whether a failed call is worth repeating.
 *
 * 429 is a rate limit and 5xx is Gemini having a moment; both succeed on a
 * second ask. A 400 or a 403 is the request or the key being wrong, and
 * repeating it just burns the quota slower.
 */
const RETRYABLE = (status: number) => status === 429 || status >= 500;

export async function classifyWithGemini(
  input: GeminiInput,
  apiKey: string,
  model: string = DEFAULT_MODEL,
  retries = 5,
): Promise<GeminiVerdict> {
  /* Enough of the thread to judge, bounded so one long correspondent cannot
     cost twenty times what a normal one does. */
  const prompt = [
    `Correspondent: ${input.email}`,
    `Subjects: ${input.subjects.slice(0, 8).join(" | ").slice(0, 600)}`,
    "",
    "Messages from them:",
    input.body.slice(0, 6000),
  ].join("\n");

  /* Retried here rather than by the caller, because the caller's only
     recourse would be to leave the row unclassified — and a row left
     unclassified is a person someone has to look at by hand, which is the
     one outcome this whole stage exists to prevent. */
  let response: Response;
  for (let attempt = 0; ; attempt++) {
    try {
      response = await fetch(`${ENDPOINT}/${model}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0 },
        }),
      });
    } catch (cause) {
      if (attempt >= retries) {
        return { verdict: "review", reasons: [], error: `network: ${(cause as Error).message}` };
      }
      await sleep(Math.min(2 ** attempt * 1000 + Math.random() * 500, 32_000));
      continue;
    }

    if (response.ok) break;

    if (RETRYABLE(response.status) && attempt < retries) {
      /* Gemini sends a RetryInfo on a 429 when it knows how long to wait.
         Honouring it beats guessing, and guessing low gets us a second 429. */
      const retryAfter = Number(response.headers.get("retry-after")) * 1000;
      const backoff = Math.min(2 ** attempt * 1000 + Math.random() * 500, 32_000);
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : backoff);
      continue;
    }

    const detail = (await response.text()).slice(0, 160);
    return { verdict: "review", reasons: [], error: `http ${response.status}: ${detail}` };
  }

  let parsed: Record<string, unknown>;
  try {
    const payload = await response.json();
    const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== "string") throw new Error("no text in response");
    parsed = JSON.parse(text);
  } catch (cause) {
    return { verdict: "review", reasons: [], error: `parse: ${(cause as Error).message}` };
  }

  const verdict = String(parsed.verdict ?? "");
  const code = String(parsed.country_code ?? "").toUpperCase();

  return {
    /* An unrecognised verdict means review, never a silent "buyer". */
    verdict: ALLOWED.has(verdict) ? (verdict as GeminiVerdict["verdict"]) : "review",
    countryCode: /^[A-Z]{2}$/.test(code) ? code : undefined,
    countryConfidence: ["high", "medium", "low"].includes(String(parsed.country_confidence))
      ? (parsed.country_confidence as GeminiVerdict["countryConfidence"])
      : undefined,
    reasons: Array.isArray(parsed.reasons)
      ? parsed.reasons.map((reason) => String(reason)).slice(0, 4)
      : [],
  };
}

/**
 * Runs a set of classifications with a bounded number in flight. Gemini's
 * free-tier and per-project rate limits are per minute, so a thousand parallel
 * requests would simply return 429s.
 */
export async function classifyMany<T>(
  items: T[],
  toInput: (item: T) => GeminiInput,
  apiKey: string,
  options: {
    concurrency?: number;
    model?: string;
    retries?: number;
    onProgress?: (done: number) => void;
  } = {},
): Promise<Map<T, GeminiVerdict>> {
  const { concurrency = 8, model = DEFAULT_MODEL, onProgress, retries = 5 } = options;
  const results = new Map<T, GeminiVerdict>();

  let cursor = 0;
  let done = 0;

  const worker = async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      const item = items[index];
      results.set(item, await classifyWithGemini(toInput(item), apiKey, model, retries));
      onProgress?.(++done);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}
