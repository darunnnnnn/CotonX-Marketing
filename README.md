# Cotonex Marketing

Buyer intelligence and outreach automation for Cotonex. Separate app and separate
Supabase project from the ERP; a read-only link into the ERP comes later, for
enquiry handoff.

## Stack

- React 19 + TypeScript, built with Vite 8
- React Router 7
- Plain CSS per component (no framework) — tokens in `src/styles/tokens.css`
- ESLint flat config + typescript-eslint
- Supabase — Postgres, auth, storage, Realtime (Phase 1)
- Supabase Edge Functions, Deno (Phase 2)

## Getting started

```bash
npm install
cp .env.example .env.local   # fill in once the Supabase project exists
npm run dev
```

| Script | Does |
| --- | --- |
| `npm run dev` | Vite dev server |
| `npm run build` | Typecheck + production build |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc` only |
| `npm test` | Vitest (259 tests) |

## Layout

```
src/
  styles/            tokens.css (palette, radii, spacing) + base.css
  components/ui/     Card, StatTile, Badge, Button, EmptyState
  components/layout/ AppShell, Sidebar, TopBar, AskFab, navigation.ts
  routes/            router.tsx, dashboard/, Placeholder.tsx
  lib/supabase.ts    browser Supabase client
```

Each component owns a sibling `.css` file. Colours, radii, spacing and type
sizes come from tokens — avoid hard-coded values so the app tracks the ERP's
look as that changes.

## Build phases

| Phase | Scope | State |
| --- | --- | --- |
| 0 | Scaffold, design system, app shell, routing | done |
| 1 | Supabase schema, auth, RBAC | done |
| 2 | Gmail ingestion | done — 38,847 senders discovered from two mailboxes |
| 3 | Country segmentation, dedup/merge, verification UI | done |
| 4 | Apollo and other acquisition sources | done, key pending |
| 5 | Campaign engine, builder, approvals, timezone scheduling | done |
| 6 | Tracking, reply-stop, human handoff | done |
| 7 | Bulk email: audience, composer, server-side sending | built; needs a provider configured — see `docs/sending-setup.md` |
| 8 | WhatsApp / SMS | modelled |
| 9 | AI voice agent, warm contacts only | built; needs Vapi keys — see `docs/voice-setup.md` |

Phases 3 to 6 are built against `memoryRepo`, an in-memory implementation of
the `Repository` interface seeded with realistic data. Phase 1 swaps in a
Supabase-backed implementation of that same interface; no screen changes.

## Architecture

```
src/lib/
  domain/types.ts        the schema design - channel-agnostic by construction
  domain/repository.ts   the only seam between UI and storage
  domain/countries.ts    timezones, working hours, next-send-slot
  domain/seed.ts         demo data matching the domain types exactly
  campaign/engine.ts     eligibility, sequence memory, reply-stop (pure)
  enrichment/            what an email address alone can tell us
  sources/apollo.ts      Apollo adapter, Edge Function + sample fallback
  sending/provider.ts    EmailProvider interface; Sender/Resend/Postmark TBD
```

Three seams keep later decisions cheap:

- **`Repository`** - swap in-memory for Supabase without touching a screen.
- **`EmailProvider`** - the Sender.net vs Resend choice is one line.
- **`channel` on every campaign step and event** - WhatsApp and voice reuse the
  engine rather than forking it.

The campaign engine is pure functions over the domain model, so the rules that
decide who gets contacted are testable in isolation and run identically in the
browser or in an Edge Function.

## What works right now

Run `npm run dev` and everything below is clickable against seed data:

- **Buyers &rarr; Lookup** - enter any email, see every derivable fact with its
  source and confidence, and which sources are still dark.
- **Segments** - the database by country with live local times and send windows.
- **Review Queue** - duplicate merging and verification gating.
- **Sources &rarr; Apollo** - the fixed buyer-targeting preset; results are
  generated locally until a key is configured.
- **Sources &rarr; Imports** - real CSV parsing, column matching, gap-filling.
- **Campaigns &rarr; any campaign** - the live send plan: who gets which step,
  at what time in their own timezone, and why everyone else was excluded.
- **Activity** - "Simulate reply" on any sent event demonstrates the reply-stop
  rule end to end.

## Decisions on record

- **Separate repo and separate Supabase project** from the ERP.
- **Gmail** for mailbox ingestion (~10 mailboxes, ~3 years of history).
- **Email provider stays open.** Sending sits behind an `EmailProvider` adapter;
  Sender.net vs Resend is settled in Phase 6 against real sequencing needs.
- **Channel-agnostic outreach tables from Phase 1**, so WhatsApp and voice do not
  require rewriting the campaign engine.
- **Reply detection halts the sequence** and hands the buyer to the sales team.
  Built fail-safe: if detection is uncertain, stop anyway.

## Open items before Phase 1

- Supabase project created; URL and anon key into `.env.local`.
- Sending subdomain decided and DNS (SPF/DKIM/DMARC) started — warming takes
  weeks of calendar time regardless of code.
- Google Cloud project with the Gmail API enabled, OAuth consent screen
  configured for the Cotonex workspace.

## Testing

`npm test` runs 259 tests over the logic that decides who gets contacted:

- **engine** - eligibility, the reply-stop rule across all three human-owned
  statuses, sequence resume, step delays, domain suppression, merge-field
  rendering, queue construction.
- **countries** - `nextSendSlot` is checked for all 23 countries at 5-hour
  intervals across a full week: every result must land inside that country's
  own working hours and local week, never in the past, and must survive the
  March daylight-saving transition.
- **enrichment** - country derivation, role detection in six languages, name
  parsing, and the rule that a personal provider reveals nothing about a
  company.
- **repository** - filter composition, case-insensitive deduplication, segment
  arithmetic, and that no internal array is handed to a caller.
- **safeUrl** - rejection of `javascript:` and `data:` URLs in imported data.
- **mime** - the RFC 5322 message the Gmail route builds by hand: UTF-8
  subjects encoded within the 75-character limit and never split mid
  character, display names with a comma in them quoted so they cannot become
  a second recipient, CRLF throughout, and both body parts surviving base64
  intact.
- **message** - escaping before anything else touches the body, link
  rewriting that preserves a query string, refusal to link or redirect to
  `javascript:` and `data:`, and an unsubscribe route present in both the
  text and HTML parts and in the `List-Unsubscribe` headers.

Two real defects were found this way and fixed, not papered over:

1. A mid-sequence contact with no `lastTouchAt` skipped the delay check and
   would have been sent a follow-up immediately after the step before it.
2. `applyReply` stopped the sequence but never created a handoff, so a buyer
   who replied was dropped rather than passed to a person.

## Security

- `npm audit` is clean. A first attempt at `vitest@^3` pulled a critical
  prototype-pollution advisory; the pin is `^5`.
- Imported company websites are sanitised by `safeUrl` before being used as an
  `href`, so a `javascript:` URL in a CSV cannot become a script vector.
- External links carry `rel="noreferrer noopener"`.
- No `dangerouslySetInnerHTML` anywhere; all rendering goes through React's
  escaping.
- Secrets are never read in the browser. The Apollo key lives in Edge Function
  secrets and the client calls the function, never Apollo directly.
- `secrets/` and `.env.local` are gitignored.

Authentication landed with Phase 1: the app requires a Supabase session and
row level security is what actually protects the data, so an unauthenticated
query returns nothing rather than relying on the screen to hide it.

## Sending

Bulk email is built and sends nothing until a provider is configured, by
design. Two routes sit behind one interface and each broadcast picks one:

- **Gmail** — impersonates a real cotonex.com mailbox through the service
  account's existing domain-wide delegation. Best for buyers who already know
  us. Capped near 2,000 recipients a day, and complaints count against
  cotonex.com itself.
- **Resend** — a verified sending subdomain over an HTTP API. Built for
  volume, keeps a complaint away from the domain the business runs on, and
  reports deliveries and bounces back.

Sending happens in the `broadcast-send` Edge Function, not the browser: an API
key cannot be given to a browser, and a send of thirty thousand messages
cannot depend on a tab staying open. It is a worker queue — claim a batch,
send it, write the outcomes, return — poked every minute by pg_cron, so a
send resumes by itself after a timeout, a deploy or a provider outage, and
nobody is mailed twice because claiming is `for update skip locked`.

**`docs/sending-setup.md` is the setup guide**: the Admin console scope, the
DNS records, the secrets, and what to do before the first real campaign.
