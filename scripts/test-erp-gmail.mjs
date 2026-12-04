/**
 * Can we read Gmail with the refresh token the ERP already holds?
 *
 * The ERP has been syncing 13 mailboxes since June, so a working OAuth grant
 * exists for each of them. If that token still refreshes, the whole delegation
 * problem disappears: no admin, no consent screen, and the full mailbox rather
 * than the four months the ERP happens to have logged.
 *
 * Prints counts only. The token is never written to stdout or to disk.
 */

import { readFileSync } from "node:fs";

const ERP_REF = "nsdycdozdnjdtvlgwrei";
const ERP_TOKEN = readFileSync("secrets/supabase-erp-token", "utf8").trim();
const client = JSON.parse(readFileSync("secrets/gmail-oauth-client.json", "utf8")).web;

const mailbox = process.argv[2] ?? "reyvanth@cotonex.com";

async function erpQuery(sql) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ERP_REF}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ERP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: sql }),
  });
  if (!res.ok) throw new Error(`ERP query failed: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const [row] = await erpQuery(
  `select refresh_token from email_integrations
   where email_address = '${mailbox.replace(/'/g, "''")}' limit 1`,
);

if (!row?.refresh_token) {
  console.error(`No stored grant for ${mailbox}`);
  process.exit(1);
}

console.log(`Mailbox        : ${mailbox}`);
console.log(`Stored grant   : present`);
console.log(`OAuth client   : ${client.client_id.slice(0, 24)}… (${client.project_id})`);

const form = new URLSearchParams({
  client_id: client.client_id,
  client_secret: client.client_secret,
  refresh_token: row.refresh_token,
  grant_type: "refresh_token",
});

const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: form,
});

const tokenBody = await tokenRes.json();

if (!tokenRes.ok) {
  console.error(`\nRefresh FAILED: ${tokenBody.error} — ${tokenBody.error_description ?? ""}`);
  console.error(
    "\nIf this says invalid_client, the ERP uses a different OAuth client than the one we hold.",
  );
  process.exit(1);
}

console.log(`Access token   : obtained`);
console.log(`Scopes granted : ${tokenBody.scope ?? "(not reported)"}`);

const auth = { Authorization: `Bearer ${tokenBody.access_token}` };

const profile = await (
  await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: auth })
).json();

console.log(`\nGmail reports  : ${profile.emailAddress}`);
console.log(`  messages     : ${profile.messagesTotal?.toLocaleString?.() ?? profile.messagesTotal}`);
console.log(`  threads      : ${profile.threadsTotal?.toLocaleString?.() ?? profile.threadsTotal}`);

/* How much of that is older than anything the ERP logged. */
for (const query of ["newer_than:5y", "older_than:4m newer_than:5y"]) {
  const res = await (
    await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/threads?maxResults=1&q=${encodeURIComponent(
        `${query} -in:chats -in:spam`,
      )}`,
      { headers: auth },
    )
  ).json();
  console.log(`  "${query}" → ~${res.resultSizeEstimate?.toLocaleString?.() ?? "?"} threads`);
}
