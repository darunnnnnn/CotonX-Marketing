/**
 * Postgres access for broadcasts.
 *
 * Split out of supabaseRepository.ts for one reason: the row types below are
 * declared by hand rather than generated. `npm run db:types` needs a running
 * local database, and the broadcast tables landed before anyone had one, so
 * the generated `database.types.ts` does not know about them yet. Declaring
 * them here keeps every query type-checked in the meantime, and when the types
 * are next regenerated this file's local `BroadcastDb` can be deleted and the
 * shared client used directly — nothing else has to change.
 *
 * The mapping between the database's snake_case and the app's camelCase lives
 * here and nowhere else, exactly as it does for the other tables.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "../supabase";
import type {
  AudienceFilter,
  Broadcast,
  BroadcastClick,
  BroadcastRecipient,
  BroadcastStatus,
  Channel,
  Id,
  RecipientStatus,
  SendProvider,
} from "./types";
import { EMPTY_AUDIENCE } from "./types";

/* --------------------------------------------------------- row shapes -- */

type BroadcastRow = {
  id: string;
  name: string;
  subject: string;
  preheader: string | null;
  body: string;
  design: unknown;
  from_name: string | null;
  from_email: string | null;
  reply_to: string | null;
  status: BroadcastStatus;
  channel: Channel;
  provider: SendProvider | null;
  sending_mailbox: string | null;
  audience: AudienceFilter;
  respect_send_window: boolean;
  track_opens: boolean;
  track_clicks: boolean;
  scheduled_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  simulated: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

type RecipientRow = {
  id: string;
  broadcast_id: string;
  contact_id: string;
  email: string;
  contact_name: string | null;
  company_name: string | null;
  country_code: string | null;
  status: RecipientStatus;
  send_at_utc: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  first_opened_at: string | null;
  last_opened_at: string | null;
  first_clicked_at: string | null;
  unsubscribed_at: string | null;
  bounced_at: string | null;
  open_count: number;
  click_count: number;
  skip_reason: string | null;
  error: string | null;
  provider_message_id: string | null;
  created_at: string;
  updated_at: string;
};

type ClickRow = {
  id: string;
  broadcast_id: string;
  recipient_id: string;
  url: string;
  clicked_at: string;
};

type Table<Row, Insert = Partial<Row>> = {
  Row: Row;
  Insert: Insert;
  Update: Partial<Insert>;
  Relationships: [];
};

type BroadcastDb = {
  public: {
    Tables: {
      broadcasts: Table<BroadcastRow>;
      broadcast_recipients: Table<RecipientRow>;
      broadcast_clicks: Table<ClickRow>;
    };
    Views: Record<never, never>;
    Functions: Record<never, never>;
    Enums: {
      broadcast_status: BroadcastStatus;
      recipient_status: RecipientStatus;
    };
    CompositeTypes: Record<never, never>;
  };
};

/* The one cast in the file, so no caller has to make it. */
const db = supabase as unknown as SupabaseClient<BroadcastDb>;

/* ------------------------------------------------------------ mapping -- */

const toBroadcast = (row: BroadcastRow): Broadcast => ({
  id: row.id,
  name: row.name,
  subject: row.subject,
  preheader: row.preheader ?? undefined,
  body: row.body,
  design: row.design ?? undefined,
  fromName: row.from_name ?? undefined,
  fromEmail: row.from_email ?? undefined,
  replyTo: row.reply_to ?? undefined,
  status: row.status,
  channel: row.channel,
  provider: row.provider ?? undefined,
  sendingMailbox: row.sending_mailbox ?? undefined,
  /* A row written before a filter field existed is still readable: the
     defaults fill the gaps rather than the screen crashing on undefined. */
  audience: { ...EMPTY_AUDIENCE, ...(row.audience ?? {}) },
  respectSendWindow: row.respect_send_window,
  trackOpens: row.track_opens,
  trackClicks: row.track_clicks,
  scheduledAt: row.scheduled_at ?? undefined,
  startedAt: row.started_at ?? undefined,
  completedAt: row.completed_at ?? undefined,
  simulated: row.simulated,
  createdAt: row.created_at,
});

const toRecipient = (row: RecipientRow): BroadcastRecipient => ({
  id: row.id,
  broadcastId: row.broadcast_id,
  contactId: row.contact_id,
  email: row.email,
  contactName: row.contact_name ?? undefined,
  companyName: row.company_name ?? undefined,
  countryCode: row.country_code ?? undefined,
  status: row.status,
  sendAtUtc: row.send_at_utc ?? undefined,
  sentAt: row.sent_at ?? undefined,
  deliveredAt: row.delivered_at ?? undefined,
  firstOpenedAt: row.first_opened_at ?? undefined,
  lastOpenedAt: row.last_opened_at ?? undefined,
  firstClickedAt: row.first_clicked_at ?? undefined,
  unsubscribedAt: row.unsubscribed_at ?? undefined,
  bouncedAt: row.bounced_at ?? undefined,
  openCount: row.open_count,
  clickCount: row.click_count,
  skipReason: row.skip_reason ?? undefined,
  error: row.error ?? undefined,
  providerMessageId: row.provider_message_id ?? undefined,
});

const toClick = (row: ClickRow): BroadcastClick => ({
  id: row.id,
  broadcastId: row.broadcast_id,
  recipientId: row.recipient_id,
  url: row.url,
  clickedAt: row.clicked_at,
});

/** Every row, not the first thousand — PostgREST caps a page and says nothing. */
async function allRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  what: string,
): Promise<T[]> {
  const SIZE = 1000;
  const rows: T[] = [];
  for (let from = 0; ; from += SIZE) {
    const { data, error } = await page(from, from + SIZE - 1);
    if (error) throw new Error(`${what}: ${error.message}`);
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < SIZE) return rows;
  }
}

/* --------------------------------------------------------- operations -- */

export const supabaseBroadcasts = {
  async listBroadcasts(): Promise<Broadcast[]> {
    const { data, error } = await db
      .from("broadcasts")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw new Error(`listBroadcasts: ${error.message}`);
    return (data ?? []).map(toBroadcast);
  },

  async getBroadcast(id: Id): Promise<Broadcast | undefined> {
    const { data, error } = await db.from("broadcasts").select("*").eq("id", id).maybeSingle();
    if (error) throw new Error(`getBroadcast: ${error.message}`);
    return data ? toBroadcast(data) : undefined;
  },

  async saveBroadcast(broadcast: Broadcast): Promise<void> {
    const { error } = await db.from("broadcasts").upsert({
      id: broadcast.id,
      name: broadcast.name,
      subject: broadcast.subject,
      preheader: broadcast.preheader ?? null,
      body: broadcast.body,
      design: broadcast.design ?? null,
      from_name: broadcast.fromName ?? null,
      from_email: broadcast.fromEmail ?? null,
      reply_to: broadcast.replyTo ?? null,
      status: broadcast.status,
      channel: broadcast.channel,
      provider: broadcast.provider ?? null,
      /* Kept in step with the From address for a Gmail send: Google sends as
         the mailbox it impersonates whatever the header claims, so storing a
         different one would make the report lie about where mail came from. */
      sending_mailbox:
        broadcast.provider === "gmail"
          ? (broadcast.sendingMailbox ?? broadcast.fromEmail ?? null)
          : (broadcast.sendingMailbox ?? null),
      audience: broadcast.audience,
      respect_send_window: broadcast.respectSendWindow,
      track_opens: broadcast.trackOpens,
      track_clicks: broadcast.trackClicks,
      scheduled_at: broadcast.scheduledAt ?? null,
      started_at: broadcast.startedAt ?? null,
      completed_at: broadcast.completedAt ?? null,
      simulated: broadcast.simulated,
    });
    if (error) throw new Error(`saveBroadcast: ${error.message}`);
  },

  async deleteBroadcast(id: Id): Promise<void> {
    const { error } = await db.from("broadcasts").delete().eq("id", id);
    if (error) throw new Error(`deleteBroadcast: ${error.message}`);
  },

  async listRecipients(broadcastId: Id): Promise<BroadcastRecipient[]> {
    const rows = await allRows<RecipientRow>(
      (from, to) =>
        db
          .from("broadcast_recipients")
          .select("*")
          .eq("broadcast_id", broadcastId)
          .order("created_at")
          .range(from, to),
      "listRecipients",
    );
    return rows.map(toRecipient);
  },

  /**
   * Replaces the recipient list wholesale.
   *
   * Only ever called while a broadcast is still a draft — once it is sending,
   * the list is history and the engagement counters hang off it. The guard is
   * in the repository rather than the screen so no future caller can skip it.
   */
  async replaceRecipients(broadcastId: Id, recipients: BroadcastRecipient[]): Promise<void> {
    const { data: current } = await db
      .from("broadcasts")
      .select("status")
      .eq("id", broadcastId)
      .maybeSingle();

    if (current && current.status !== "draft" && current.status !== "scheduled") {
      throw new Error("The audience of a broadcast that has started sending cannot be changed.");
    }

    const { error: wipe } = await db
      .from("broadcast_recipients")
      .delete()
      .eq("broadcast_id", broadcastId);
    if (wipe) throw new Error(`replaceRecipients.delete: ${wipe.message}`);

    if (recipients.length === 0) return;

    /* Chunked: a single insert of tens of thousands of rows exceeds the
       request body limit and fails as one opaque error. */
    const SIZE = 500;
    for (let index = 0; index < recipients.length; index += SIZE) {
      const batch = recipients.slice(index, index + SIZE).map((row) => ({
        broadcast_id: broadcastId,
        contact_id: row.contactId,
        email: row.email,
        contact_name: row.contactName ?? null,
        company_name: row.companyName ?? null,
        country_code: row.countryCode ?? null,
        status: row.status,
        send_at_utc: row.sendAtUtc ?? null,
      }));
      const { error } = await db.from("broadcast_recipients").insert(batch);
      if (error) throw new Error(`replaceRecipients.insert: ${error.message}`);
    }
  },

  async updateRecipient(id: Id, patch: Partial<BroadcastRecipient>): Promise<void> {
    const row: Partial<RecipientRow> = {};
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.sentAt !== undefined) row.sent_at = patch.sentAt;
    if (patch.deliveredAt !== undefined) row.delivered_at = patch.deliveredAt;
    if (patch.firstOpenedAt !== undefined) row.first_opened_at = patch.firstOpenedAt;
    if (patch.lastOpenedAt !== undefined) row.last_opened_at = patch.lastOpenedAt;
    if (patch.firstClickedAt !== undefined) row.first_clicked_at = patch.firstClickedAt;
    if (patch.unsubscribedAt !== undefined) row.unsubscribed_at = patch.unsubscribedAt;
    if (patch.bouncedAt !== undefined) row.bounced_at = patch.bouncedAt;
    if (patch.openCount !== undefined) row.open_count = patch.openCount;
    if (patch.clickCount !== undefined) row.click_count = patch.clickCount;
    if (patch.error !== undefined) row.error = patch.error;
    if (patch.skipReason !== undefined) row.skip_reason = patch.skipReason;
    if (patch.providerMessageId !== undefined) row.provider_message_id = patch.providerMessageId;
    if (Object.keys(row).length === 0) return;

    const { error } = await db.from("broadcast_recipients").update(row).eq("id", id);
    if (error) throw new Error(`updateRecipient: ${error.message}`);
  },

  async listClicks(broadcastId: Id): Promise<BroadcastClick[]> {
    const rows = await allRows<ClickRow>(
      (from, to) =>
        db
          .from("broadcast_clicks")
          .select("*")
          .eq("broadcast_id", broadcastId)
          .order("clicked_at", { ascending: false })
          .range(from, to),
      "listClicks",
    );
    return rows.map(toClick);
  },

  async recordClick(click: Omit<BroadcastClick, "id">): Promise<void> {
    /* The counters on the recipient row are maintained by a database trigger,
       so this insert is the whole operation. */
    const { error } = await db.from("broadcast_clicks").insert({
      broadcast_id: click.broadcastId,
      recipient_id: click.recipientId,
      url: click.url,
      clicked_at: click.clickedAt,
    });
    if (error) throw new Error(`recordClick: ${error.message}`);
  },
};

/**
 * Whether a failure is simply the broadcast migration not having been applied.
 *
 * Worth distinguishing, because the fix is one command and the alternative is
 * a screen that looks broken for no stated reason. PostgREST words this two
 * different ways depending on whether the schema cache or Postgres itself
 * noticed first, so both are matched.
 */
export function broadcastTablesMissing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /broadcast/i.test(message) &&
    /(does not exist|schema cache|could not find the table|relation)/i.test(message)
  );
}
