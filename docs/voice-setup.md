# AI voice calling: setup

Campaigns → AI Calls. Say what the calls are about, check the script, choose
countries or type numbers, press start.

## How it works

1. `voice-calls` (Edge Function) writes the script with Gemini.
2. Starting a campaign saves one row per person in `call_recipients`.
3. Every minute pg_cron asks `voice-calls` to ring whoever is due, up to the
   campaign's "calls at once".
4. [Vapi](https://vapi.ai) holds the conversation.
5. `voice-webhook` receives the transcript, and Gemini labels it interested,
   callback, not interested or do not call.

## Values you need to fill in

| Secret | Where to get it |
| --- | --- |
| `VAPI_API_KEY` | Vapi dashboard → API Keys (private key) |
| `VAPI_PHONE_NUMBER_ID` | Vapi → Phone Numbers. **Import a Twilio or Telnyx number**: Vapi's free numbers cannot call internationally |
| `VOICE_WEBHOOK_SECRET` | Any long random string you make up |
| `GEMINI_API_KEY` | The key the mailbox extraction already uses |
| `MARKETING_SUPABASE_URL` | The buyer database project (same as for bulk email) |
| `MARKETING_SERVICE_ROLE_KEY` | Its service role key |

Optional: `VOICE_LLM_PROVIDER`, `VOICE_LLM_MODEL`, `VOICE_TTS_PROVIDER`,
`VOICE_TTS_VOICE`, `VOICE_SCRIPT_MODEL`. The defaults are in
`supabase/functions/_shared/voice.ts`.

## Deploy

```bash
npm run db:push
npx supabase secrets set VAPI_API_KEY=... VAPI_PHONE_NUMBER_ID=... \
  VOICE_WEBHOOK_SECRET=... GEMINI_API_KEY=... \
  MARKETING_SUPABASE_URL=... MARKETING_SERVICE_ROLE_KEY=...
npx supabase functions deploy voice-calls voice-webhook
```

The scheduler uses the `project_url` and `service_role_key` Vault secrets that
bulk email already needs.

Then press **Call me first** with your own number before calling anyone else.
Check that the voice and model are accepted, and that the transcript reaches
your account's logs; the defaults have not been tried against a live account.

Without the three Vapi values, a campaign is marked **simulated** and nobody is
rung.

## Cost

About $0.08–0.13 a minute all in (Vapi's $0.05 platform fee plus speech, model,
voice and phone line at cost). Confirm on the providers' pricing pages.

## Rules built in

- The agent always introduces itself as an AI.
- Only buyers who have written to us, plus numbers you type yourself.
- Working days, 10:00–17:00 local time (noon–17:00 New York for the US and Canada).
- Opted-out buyers are skipped. "Don't call me again" blocks the number for good.
- A call whose outcome is unknown is never dialled again automatically.

Automated sales calls are regulated, and the rules differ by country. Several
(the US and Germany among them) require consent given beforehand, which having
emailed us may not amount to. Check this for the countries you plan to call.
