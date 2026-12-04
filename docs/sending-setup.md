# Connecting email, so bulk sending works

Written for whoever operates this system, not for whoever wrote it. It assumes
no knowledge of email infrastructure and says what to click, in order.

Everything in the app already works end to end **except** the final step of
handing a message to something that delivers it. That is what this sets up.

There are two routes, and you can have both. Each broadcast then picks one.

| | Our own mailboxes (Gmail) | Sending subdomain (Resend) |
| --- | --- | --- |
| Setup time | ~10 minutes, no DNS | ~1 hour, including DNS |
| Cost | none | free to roughly 3,000/month, then about $20/month |
| Daily ceiling | about 2,000 recipients | tens of thousands |
| Arrives from | a real cotonex.com mailbox | your sending subdomain |
| Replies land | in that mailbox, normally | in the reply-to mailbox |
| If a campaign is reported as spam | hurts **cotonex.com**, the domain your live customer mail uses | hurts only the subdomain |
| Delivery / bounce reporting | none | automatic |

**The honest recommendation.** Use Gmail for people who have actually written
to you before — which is most of this database, since it was built from your
own mailbox history. The message arrives from the address they already know,
which is worth more than any amount of tooling. Use Resend for volume, for
anyone who has not heard from you in a year or more, and for anything that
could plausibly be called cold. Setting up Resend also gives you bounce
reporting, which is the only way you find out which of 33,020 addresses have
died since you last wrote to them.

---

## Route A — send from your own mailboxes

Nothing new to buy, and no DNS. The service account that already reads your
mailboxes for buyer discovery can also send as them; it just has not been
allowed to.

### 1. Allow sending in the Google Admin console

Sign in at **admin.google.com** as a cotonex.com administrator.

1. **Security → Access and data control → API controls → Manage Domain Wide
   Delegation.**
2. Find the existing entry for the service account — the client ID is in
   `secrets/marketing-cotonx-*.json` as `client_id`. It currently lists one
   scope, `https://www.googleapis.com/auth/gmail.readonly`.
3. **Edit** it and add, comma-separated:

   ```
   https://www.googleapis.com/auth/gmail.send
   ```

4. Save. It takes effect within a few minutes.

That is the only consent step. There are no OAuth screens and no per-mailbox
approval: `gmail.send` grants the ability to send and nothing else — it cannot
read a single message, so the sending path has no access to your mail history
even though it uses the same service account.

### 2. Give the server the key

```bash
npx supabase secrets set GOOGLE_SERVICE_ACCOUNT_KEY="$(cat secrets/marketing-cotonx-*.json)"
```

If buyer discovery already runs on this project, this is set and you can skip
it. **Channels** in the app says which of the two routes are ready.

### 3. Which mailbox to send as

Any cotonex.com address — `reyvanth@`, `info@`, `sales@`. Pick the one the
buyers in that audience would recognise. You type it on the review step.

Google sends as the mailbox being impersonated whatever the message header
claims, so the app keeps the From address and the mailbox the same rather than
letting the report claim an address the mail never came from.

---

## Route B — send through a sending subdomain

### 1. Decide the subdomain

Use something like **send.cotonex.com** or **mail.cotonex.com**. Not
cotonex.com itself. This is the whole point: a subdomain has its own sending
reputation, so a campaign that goes badly cannot take your live customer mail
down with it.

### 2. Create the Resend account and add the domain

1. Sign up at **resend.com**.
2. **Domains → Add Domain**, enter `send.cotonex.com`.
3. Resend shows three DNS records. Add them wherever cotonex.com's DNS is
   managed:

   | Type | Name | Purpose |
   | --- | --- | --- |
   | TXT | `send` | SPF — says Resend may send for this subdomain |
   | TXT | `resend._domainkey` | DKIM — signs each message so it cannot be forged |
   | TXT | `_dmarc` | DMARC — tells receivers what to do with mail that fails the first two |

   Copy the values exactly from Resend; they are specific to your account.

4. Wait for Resend to show the domain as **Verified**. Usually minutes,
   occasionally hours.

**Do not skip this.** Sending from an unverified domain is how mail goes
straight to spam, and the damage lasts.

### 3. Turn Resend's own tracking off

In the Resend domain settings, leave **click tracking** and **open tracking**
disabled. This app measures both itself, so that the numbers mean the same
thing whichever route a broadcast went out through. With both switched on,
every count would be doubled.

### 4. Give the server the key

**API Keys → Create API Key**, with sending permission. Then:

```bash
npx supabase secrets set RESEND_API_KEY="re_xxxxxxxxxxxx"
```

### 5. Set up the webhook, so bounces come back

1. In Resend: **Webhooks → Add Webhook**.
2. Endpoint:
   `https://qrxslrfkafrurfnfbkzf.supabase.co/functions/v1/broadcast-events`
3. Subscribe to `email.delivered`, `email.bounced`, `email.complained`. Not
   the open and click events — this app measures those itself.
4. Copy the signing secret it shows (it starts `whsec_`) and set it:

   ```bash
   npx supabase secrets set RESEND_WEBHOOK_SECRET="whsec_xxxxxxxxxxxx"
   ```

Without that secret the endpoint accepts nothing at all, deliberately: an
unauthenticated webhook would let anyone mark any address as bounced, which
would quietly delete people from every future audience.

---

## Then, for either route

### Deploy the three functions

```bash
npx supabase functions deploy broadcast-send
npx supabase functions deploy broadcast-track
npx supabase functions deploy broadcast-events
```

`broadcast-track` and `broadcast-events` are deployed without JWT
verification, which `supabase/config.toml` already declares — a tracking pixel
in a buyer's mail client cannot carry a login token.

### Switch on unattended sending

A send of thirty thousand messages takes hours, and a scheduled broadcast has
to go out whether or not anyone is logged in. A database job pokes the send
worker every minute. It needs two secrets in Vault, which the Gmail sync may
already have set:

```sql
select set_sync_secret('project_url', 'https://qrxslrfkafrurfnfbkzf.supabase.co');
select set_sync_secret('service_role_key', '<the project service role key>');
```

**Channels** in the app reports whether this is working. Until it is, a send
only progresses while someone has the app open, and scheduled broadcasts never
go out.

### Approve the contacts

33,006 of your 33,020 contacts are marked unverified, which means nobody has
approved them for sending yet, and the audience engine will not mail an
unapproved contact. This is not a bug: a database assembled automatically from
five years of mailbox history should not become a mailing list without someone
saying so.

On the audience step, filter to the countries you want, then use **Approve
these N for sending** in the "Held back, and why" panel. Approve in batches
you have actually looked at — by country, or by role — rather than all 33,000
at once. Approval is permanent and applies to every later broadcast too.

---

## Before the first real campaign

**Send to yourself first.** Build a broadcast whose audience is one hand-picked
contact — your own address. Check how it looks in Gmail and on a phone, click
the link, then click the unsubscribe link and confirm it works. Then undo that
suppression in the database before sending for real.

**Warm up.** A domain that has never sent bulk mail and suddenly sends 30,000
messages gets filtered, and recovering takes weeks. Start at 50–100 a day,
roughly double every three days, and watch the bounce and complaint numbers on
the report. This applies to a new Resend subdomain especially, but sending
2,000 a day from a cotonex.com mailbox that normally sends 30 is also a
visible change.

**Watch three numbers** on the report. Bounces above about 2% means the list
needs cleaning before the next send. Complaints above about 0.1% means the
message or the audience is wrong — stop, do not push through it. Unsubscribes
are not a failure; they are a list getting more honest.

**Expect modest numbers.** A cold B2B campaign that gets 20–30% opens and 2–3%
clicks is doing well. Anything claiming far more is measuring wrong.

---

## When something does not work

| What you see | What it means |
| --- | --- |
| Report says **Simulated** | No provider was configured when it was sent. Nothing was delivered; the rows are a dry run. Configure a route and send again. |
| Send **pauses itself** immediately | A configuration fault, not a per-message one. The error is on the broadcast; usually a missing secret. Fix it and press Resume — nobody is mailed twice. |
| `Domain-wide delegation is not authorised` | Route A, step 1 was not done, or was done for the wrong client ID. The message names the ID it needs. |
| Everyone **greyed out as "not verified"** | Nobody has approved those contacts yet. See "Approve the contacts". |
| Nothing sends, status stays **Sending** | The unattended sender is not running. Check Channels. |
| Gmail starts refusing after a while | You have hit the daily cap. It clears in 24 hours. Use Resend for volume. |
| Mail arrives in spam | Almost always the sending domain, not the message. For Resend, confirm SPF, DKIM and DMARC are verified; for Gmail, you are sending too much too fast from a mailbox that normally sends little. |

## What this never does

- It does not mail anyone twice. Work is claimed in the database with
  `for update skip locked`, so two workers take different rows.
- It does not mail anyone who has opted out since the audience was built.
  Suppression and do-not-contact are re-checked for every batch at the moment
  of sending, not trusted from when the list was frozen.
- It does not send without a working unsubscribe link. There is no setting to
  turn that off. Bulk commercial mail without one is unlawful in most markets
  in this database, and separately it is the difference between a reader who
  leaves and a reader who reports you as spam.
- It does not report a delivery that did not happen. With no provider
  configured the broadcast is flagged as simulated and every screen says so.
