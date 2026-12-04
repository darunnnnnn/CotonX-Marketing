/**
 * Runs scan-gmail.ts until the mailbox is actually finished.
 *
 * The scan itself already waits out a network outage for about two hours, but
 * a five-year mailbox is a job long enough that something outside its control
 * will eventually end it anyway - the laptop sleeps, Windows reboots for an
 * update, the link dies for longer than that. Each of those used to mean
 * someone had to notice and type the command again, which is the manual work
 * this whole pipeline exists to remove.
 *
 * Every page read is already on disk, so re-running costs nothing but the
 * seconds it takes to reload the cache. This just keeps re-running.
 *
 *   node scripts/scan-until-done.mjs reyvanth@cotonex.com --store --include-inactive
 */

import { spawn } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";

const args = process.argv.slice(2);
const mailbox = args.find((arg) => !arg.startsWith("--"));

if (!mailbox) {
  console.error("Usage: scan-until-done.mjs <mailbox@cotonex.com> [scan flags...]");
  process.exit(1);
}

const cachePath = `.scan-cache/${mailbox.replace(/[^a-z0-9]/gi, "_")}.json`;

/* Read off disk rather than tracked in here, so the supervisor's idea of
   "finished" is the scan's own and cannot drift from it. */
const state = () => {
  if (!existsSync(cachePath)) return { heads: 0, done: false };
  try {
    const cache = JSON.parse(readFileSync(cachePath, "utf8"));
    return { heads: cache.heads?.length ?? 0, done: cache.done === true };
  } catch {
    /* A half-written cache during a save. Not finished, try again. */
    return { heads: 0, done: false };
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const runScan = () =>
  new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", "scripts/scan-gmail.ts", ...args],
      { stdio: "inherit" },
    );
    child.on("exit", (code) => resolve(code ?? 1));
  });

let attempt = 0;

for (;;) {
  const before = state();

  if (before.done) {
    console.log(`\n[supervisor] ${mailbox} is complete: ${before.heads.toLocaleString()} messages.`);
    break;
  }

  attempt += 1;
  console.log(
    `\n[supervisor] run ${attempt} - starting at ${before.heads.toLocaleString()} messages cached.`,
  );

  const code = await runScan();
  const after = state();

  if (after.done) {
    console.log(`\n[supervisor] finished after ${attempt} run(s): ${after.heads.toLocaleString()} messages.`);
    break;
  }

  /* A crash that read nothing is different from one that read ten thousand
     messages and then lost the link. The first means something is actually
     wrong - a revoked token, a deleted function - and retrying it in a tight
     loop would spin forever while looking busy. */
  const progressed = after.heads > before.heads;
  if (!progressed) {
    console.error(
      `\n[supervisor] run ${attempt} exited (${code}) without reading anything new. ` +
        `Stopping rather than spinning - the last lines above say why.`,
    );
    process.exit(code || 1);
  }

  const wait = 60_000;
  console.log(
    `\n[supervisor] run ${attempt} exited (${code}) after reading ` +
      `${(after.heads - before.heads).toLocaleString()} new messages. ` +
      `Waiting ${wait / 1000}s and carrying on.`,
  );
  await sleep(wait);
}
