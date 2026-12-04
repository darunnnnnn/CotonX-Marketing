/**
 * Connects one mailbox by its owner's own consent.
 *
 * Domain-wide delegation needs an administrator and has not been granted. This
 * asks the person who owns the mailbox instead: they sign in once, approve
 * read-only access, and the refresh token is kept locally so every later sync
 * runs unattended.
 *
 * Read-only scope. It cannot send, delete or modify mail.
 *
 *   node scripts/gmail-connect.mjs reyvanth@cotonex.com
 */

import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";

const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const PORT = 53682;
const REDIRECT = `http://localhost:${PORT}`;
const STORE = "secrets/gmail-tokens.json";

const mailbox = process.argv[2];
if (!mailbox) {
  console.error("Usage: node scripts/gmail-connect.mjs <mailbox@cotonex.com>");
  process.exit(1);
}

const { web: client } = JSON.parse(readFileSync("secrets/gmail-oauth-client.json", "utf8"));

/* Guards against another page on localhost completing the flow for us. */
const expectedState = randomBytes(16).toString("hex");

const authUrl =
  "https://accounts.google.com/o/oauth2/v2/auth?" +
  new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: SCOPE,
    /* offline + consent is what makes Google issue a refresh token. Without
       consent it reuses the existing grant and returns none, and the sync
       then stops working in an hour. */
    access_type: "offline",
    prompt: "consent",
    login_hint: mailbox,
    state: expectedState,
  });

console.log(`Mailbox : ${mailbox}`);
console.log(`Scope   : ${SCOPE} (read-only)\n`);
console.log(`Open this in a browser, signed in as ${mailbox}:\n`);
console.log(authUrl);
console.log(`\nWaiting for approval on ${REDIRECT} ...`);

const reply = (res, status, message) => {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(
    `<!doctype html><meta charset="utf-8"><title>Cotonex</title>` +
      `<body style="font:16px system-ui;padding:3rem;max-width:34rem">` +
      `<h2>${message}</h2><p>You can close this tab and return to the terminal.</p>`,
  );
};

const code = await new Promise((resolve, reject) => {
  const server = createServer((req, res) => {
    const url = new URL(req.url, REDIRECT);
    if (url.pathname !== "/") return reply(res, 404, "Not found");

    const error = url.searchParams.get("error");
    if (error) {
      reply(res, 400, `Access was not granted (${error}).`);
      server.close();
      return reject(new Error(error));
    }

    if (url.searchParams.get("state") !== expectedState) {
      reply(res, 400, "Request did not match. Please run the command again.");
      server.close();
      return reject(new Error("state mismatch"));
    }

    reply(res, 200, `${mailbox} connected.`);
    server.close();
    resolve(url.searchParams.get("code"));
  });

  server.on("error", reject);
  server.listen(PORT);
});

const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    code,
    client_id: client.client_id,
    client_secret: client.client_secret,
    redirect_uri: REDIRECT,
    grant_type: "authorization_code",
  }),
});

const token = await tokenRes.json();

if (!tokenRes.ok || !token.refresh_token) {
  console.error(`\nToken exchange failed: ${token.error ?? "no refresh_token returned"}`);
  if (token.error_description) console.error(token.error_description);
  process.exit(1);
}

/* One file, one entry per mailbox, so more can be added without re-doing any. */
if (!existsSync("secrets")) mkdirSync("secrets");
const store = existsSync(STORE) ? JSON.parse(readFileSync(STORE, "utf8")) : {};
store[mailbox] = { refresh_token: token.refresh_token, connected_at: new Date().toISOString() };
writeFileSync(STORE, JSON.stringify(store, null, 2));

const profile = await (
  await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
    headers: { Authorization: `Bearer ${token.access_token}` },
  })
).json();

console.log(`\nConnected : ${profile.emailAddress}`);
console.log(`Messages  : ${profile.messagesTotal?.toLocaleString() ?? "?"}`);
console.log(`Threads   : ${profile.threadsTotal?.toLocaleString() ?? "?"}`);
console.log(`\nSaved to ${STORE} (gitignored). Run the scan next.`);
