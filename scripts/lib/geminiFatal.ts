/**
 * Stop everything when the model stops being available.
 *
 * A wrong key, a revoked key, an unpaid bill or an exhausted quota is not a
 * bad file: it will fail for every file that follows. Carrying on would mark
 * thousands of good attachments as failed and leave no trace of why, so the
 * whole run ends here, loudly, with the reason on screen. The work already
 * done is kept, and a rerun picks up exactly where this stopped.
 */

/** Words Google uses when the key or the credit, not the request, is wrong. */
const SPENT =
  /RESOURCE_EXHAUSTED|PERMISSION_DENIED|UNAUTHENTICATED|API key not valid|API key expired|api key is invalid|quota|billing|free tier|exceeded your current/i;

export function stopIfSpent(status: number, body: string, where: string): void {
  const spent =
    status === 401 ||
    status === 403 ||
    status === 429 ||
    (status === 400 && SPENT.test(body));
  if (!spent && !SPENT.test(body)) return;

  const why =
    status === 429 || /RESOURCE_EXHAUSTED|quota|exceeded your current/i.test(body)
      ? "The Gemini quota or credit is used up."
      : status === 401 || status === 403 || /API key|UNAUTHENTICATED|PERMISSION_DENIED/i.test(body)
        ? "The Gemini API key is not being accepted."
        : /billing/i.test(body)
          ? "Gemini billing is not active on this key."
          : "Gemini refused the request for a reason that will not fix itself.";

  const line = "=".repeat(68);
  console.error(`\n${line}`);
  console.error("STOPPED — reading attachments cannot continue.");
  console.error(why);
  console.error(`Gemini replied ${status} during ${where}.`);
  console.error(`Its message: ${body.slice(0, 400)}`);
  console.error("");
  console.error("Nothing already read has been lost, and no file has been");
  console.error("marked failed because of this. Fix the key or the billing at");
  console.error("https://aistudio.google.com/apikey and run the same command");
  console.error("again — it carries on from here.");
  console.error(`${line}\n`);
  process.exit(2);
}
