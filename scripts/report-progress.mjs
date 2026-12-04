/**
 * Publishes a running scan's progress so the Mailboxes page can show it.
 *
 * It is a separate process on purpose. The scan is hours into a job whose
 * state lives in memory, and bolting reporting onto it would mean restarting
 * it - so this only reads what the scan already leaves on disk (its cache and
 * its log) and never touches the scan itself.
 *
 *   node scripts/report-progress.mjs ramesh@cotonex.com --log=<supervisor log>
 *        [--target=2021-01-01] [--every=60]
 *
 * Stops by itself once the supervisor reports the scan finished.
 */

import { readFileSync, existsSync, statSync, openSync, readSync, closeSync } from "node:fs";

const MARKETING_REF = "qrxslrfkafrurfnfbkzf";
const TOKEN = readFileSync("secrets/supabase-access-token", "utf8").trim();

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");

const MAILBOX = args.find((a) => !a.startsWith("--"));
const LOG = flag("log");
const TARGET = flag("target") ?? "2021-01-01";
const EVERY_MS = Number(flag("every") ?? 60) * 1000;

if (!MAILBOX) {
  console.error("Usage: report-progress.mjs <mailbox@cotonex.com> --log=<file> [--target=YYYY-MM-DD]");
  process.exit(1);
}

const CACHE = `.scan-cache/${MAILBOX.replace(/[^a-z0-9]/gi, "_")}.json`;

const DAY = 864e5;
const day = (iso) => new Date(iso.slice(0, 10)).getTime();
const lit = (v) => (v === null || v === undefined ? "null" : `'${String(v).replace(/'/g, "''")}'`);
const num = (v) => (v === null || v === undefined || !Number.isFinite(v) ? "null" : String(v));

async function sql(query) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${MARKETING_REF}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
}

/* The last few KB of the log, not all of it - it is carriage-return heavy and
   grows by a line every ninety seconds for the whole run. */
function logTail(bytes = 6000) {
  if (!LOG || !existsSync(LOG)) return "";
  const size = statSync(LOG).size;
  const fd = openSync(LOG, "r");
  try {
    const length = Math.min(bytes, size);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    /* PowerShell can write UTF-16 when redirecting, so strip the NULs rather
       than assume an encoding. */
    return buffer.toString("utf8").replace(/\u0000/g, "");
  } finally {
    closeSync(fd);
  }
}

/* What the scan is doing, from what it last printed. Whichever marker sits
   latest in the tail wins, because they appear in the order the stages run. */
function phaseFromLog(tail) {
  const markers = [
    [/Stored \d+ rows/g, () => ["Finished saving buyers", null]],
    [/stored (\d+)\/(\d+)/g, (m) => ["Saving buyers to the database", `${m[1]} of ${m[2]}`]],
    [/\n\s*settled ([\d,]+) verdicts/g, () => ["Classification finished", null]],
    [
      /(\d[\d,]*)\/(\d[\d,]*)\s+[\d.]+\/s\s+~(\d+)m left/g,
      (m) => ["Classifying unclear senders with Gemini", `${m[1]} of ${m[2]}, about ${m[3]} min left`],
    ],
    [/Asking Gemini about ([\d,]+)/g, (m) => ["Classifying unclear senders with Gemini", `${m[1]} senders to check`]],
    [
      /fetched ([\d,]+)\/([\d,]+)/g,
      (m) => ["Reading names and phone numbers from emails", `${m[1]} of ${m[2]} emails`],
    ],
    [/Bodies to fetch: ([\d,]+)/g, (m) => ["Reading names and phone numbers from emails", `${m[1]} emails to read`]],
    [/Correspondents : ([\d,]+)/g, (m) => ["Grouping messages by person", `${m[1]} people found`]],
  ];

  let best = null;
  for (const [pattern, describe] of markers) {
    let match;
    let last = null;
    while ((match = pattern.exec(tail))) last = match;
    if (last && (!best || last.index > best.at)) best = { at: last.index, value: describe(last) };
  }
  /* null, not a default, because the caller uses "did any stage announce
     itself" to tell sorting apart from still reading. */
  return best?.value ?? null;
}

const samples = []; // {t, n}: how fast messages are arriving, measured here
let startedAt = null;
let lastGrowth = Date.now();
let lastCount = 0;

async function tick() {
  const tail = logTail();
  const finished = /\[supervisor\][^\n]*(finished after|is complete)/.test(tail);

  let cache;
  try {
    cache = JSON.parse(readFileSync(CACHE, "utf8"));
  } catch {
    /* Caught mid-write. The next tick will read it whole. */
    return { finished: false };
  }

  const heads = cache.heads ?? [];
  /* Dates before the target are ignored, and the "oldest" is not the single
     oldest. The scan asks Gmail for mail after the target, yet one message in
     a real mailbox carried a Date header of 2009 - the sender's clock, or a
     forgery - and taking the minimum made the page announce 99.9% done with
     a third of the mailbox still to read. A message's date is whatever its
     sender wrote, so the frontier is read a fraction of a percent in, which
     a handful of bad dates cannot move and which is under a day's mail. */
  const dates = heads
    .map((h) => h.at)
    .filter((at) => at && at.slice(0, 10) >= TARGET)
    .sort();
  if (!dates.length) return { finished: false };

  const n = heads.length;
  const oldest = dates[Math.min(dates.length - 1, Math.floor(dates.length * 0.0005))].slice(0, 10);
  const newest = dates[dates.length - 1].slice(0, 10);
  const span = day(newest) - day(TARGET);
  const covered = day(newest) - day(oldest);
  const percent = cache.done || finished ? 100 : Math.min(99.9, Math.max(0, (100 * covered) / span));

  const now = Date.now();
  if (n > lastCount) {
    lastCount = n;
    lastGrowth = now;
  }
  startedAt ??= new Date(now).toISOString();

  samples.push({ t: now, n });
  while (samples.length > 1 && now - samples[0].t > 40 * 60_000) samples.shift();

  /* A rate needs a few minutes of arrivals to mean anything - the scan only
     delivers a batch every ninety seconds, so a shorter window is mostly
     noise. Until then it is left blank rather than invented. */
  let rate = null;
  const first = samples[0];
  if (now - first.t >= 180_000 && n > first.n) rate = (n - first.n) / ((now - first.t) / 1000);

  /* How many messages are still to come. Older mail is assumed to be about as
     dense as the stretch just behind the frontier, which is the nearest thing
     to evidence there is. It is a forecast and the page says so. */
  const windowEnd = day(oldest) + 180 * DAY;
  const recent = dates.filter((d) => day(d) < windowEnd).length;
  const density = recent / Math.max(1, Math.min(180, covered));
  const daysLeft = Math.max(0, (day(oldest) - day(TARGET)) / DAY);
  const remaining = cache.done ? 0 : Math.round(daysLeft * density);
  const eta = rate && !cache.done ? Math.round(remaining / rate) : null;

  let status = "collecting";
  let phase = "Reading every email, newest to oldest";
  let note = null;

  /* The later stages can run on a part-collected mailbox, by pausing the
     reading and sorting what is already in hand. So "which stage is this" is
     answered by what the log says is happening, not by whether the reading
     ever finished - judging it by cache.done alone reported a paused scan as
     still reading, with a percentage that could not move. */
  const announced = phaseFromLog(tail);

  if (announced) {
    status = "processing";
    [phase, note] = announced;
    if (!cache.done) {
      note ??= null;
      const paused = `Collecting is paused at ${percent.toFixed(0)}%. Sorting the ${n.toLocaleString()} emails already collected.`;
      note = note ? `${note} — ${paused}` : paused;
    }
  } else if (cache.done || finished) {
    status = "processing";
    phase = "Sorting what was found";
  }

  if (finished) {
    status = "complete";
    phase = "Scan complete";
  }

  /* Alive or not is judged by whether messages are still arriving, and the
     reason is taken from the log so an outage reads as an outage. */
  const quietMin = (now - lastGrowth) / 60_000;
  if (status === "collecting" && quietMin >= 12) {
    status = "stalled";
    note = /No connection/.test(tail)
      ? "Waiting for the internet connection to come back. It carries on by itself."
      : "No new messages for a while. Check the scan is still running.";
  }

  await sql(`
    insert into mailbox_scans
      (mailbox, status, phase, messages_read, oldest_reached, newest_date, target_date,
       percent, rate_per_sec, eta_seconds, estimated_total, note, started_at, updated_at)
    values
      (${lit(MAILBOX.toLowerCase())}, ${lit(status)}, ${lit(phase)}, ${n}, ${lit(oldest)},
       ${lit(newest)}, ${lit(TARGET)}, ${percent.toFixed(2)}, ${num(rate && +rate.toFixed(2))},
       ${num(eta)}, ${num(cache.done ? n : n + remaining)}, ${lit(note)}, ${lit(startedAt)}, now())
    on conflict (mailbox) do update set
      status = excluded.status, phase = excluded.phase, messages_read = excluded.messages_read,
      oldest_reached = excluded.oldest_reached, newest_date = excluded.newest_date,
      target_date = excluded.target_date, percent = excluded.percent,
      rate_per_sec = excluded.rate_per_sec, eta_seconds = excluded.eta_seconds,
      estimated_total = excluded.estimated_total, note = excluded.note, updated_at = now()
  `);

  console.log(
    `${new Date().toLocaleTimeString()}  ${status.padEnd(10)} ${percent.toFixed(1).padStart(5)}%  ` +
      `${n.toLocaleString()} msgs  back to ${oldest}  ` +
      `${rate ? rate.toFixed(1) + "/s" : "rate pending"}  ` +
      `${eta ? "~" + (eta / 3600).toFixed(1) + "h left" : ""}`,
  );

  return { finished: status === "complete" };
}

console.log(`Reporting ${MAILBOX} every ${EVERY_MS / 1000}s. Target date ${TARGET}.`);

for (;;) {
  try {
    const { finished } = await tick();
    if (finished) break;
  } catch (cause) {
    /* A failed report must not stop the next one; the page shows its own
       "last updated" age, so a gap is visible rather than hidden. */
    console.error(`${new Date().toLocaleTimeString()}  report failed: ${cause.message}`);
  }
  await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
}

console.log("Scan finished - reporter stopping.");
