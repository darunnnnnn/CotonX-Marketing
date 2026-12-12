/**
 * Where the calling service reports how each call went.
 *
 * No user is signed in on this side, so the shared secret sent with every call
 * request is the only authority. Without it set, everything is refused.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import { readReport } from "../../../src/lib/voice/vapi.ts";
import { env, recordReport } from "../_shared/voice.ts";

Deno.serve(async (request: Request) => {
  const secret = env("VOICE_WEBHOOK_SECRET");
  if (!secret || request.headers.get("x-voice-secret") !== secret) {
    return new Response("Unauthorized", { status: 401 });
  }

  const payload = await request.json().catch(() => null);
  if (payload?.message?.type !== "end-of-call-report") return new Response("ignored");

  const report = readReport(payload);
  if (!report) return new Response("unreadable report", { status: 400 });

  const db = createClient(env("SUPABASE_URL")!, env("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  try {
    return new Response((await recordReport(db, report)) ? "recorded" : "no matching call");
  } catch (problem) {
    console.error(problem);
    return new Response("failed", { status: 500 });
  }
});
