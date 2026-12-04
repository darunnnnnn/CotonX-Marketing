import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import {
  BarChart3,
  FlaskConical,
  Globe2,
  Link2,
  MailWarning,
  MousePointerClick,
  Send,
  UserMinus,
  Eye,
  MessageSquareReply,
} from "lucide-react";
import { Card } from "../../components/ui/Card";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { StatTile } from "../../components/ui/StatTile";
import type { Tone } from "../../components/ui/StatTile";
import { repo } from "../../lib/domain/repository";
import { broadcastTablesMissing } from "../../lib/domain/broadcastRepository";
import { MigrationNotice } from "./MigrationNotice";
import {
  activityByHour,
  computeStats,
  countryPerformance,
  extractLinks,
  hasEngagement,
  linkPerformance,
} from "../../lib/campaign/broadcast";
import { describeFilter } from "../../lib/campaign/audience";
import { runSendNow } from "../../lib/sending/serverSend";
import { supabaseConfigured } from "../../lib/supabase";
import {
  BROADCAST_STATUS_LABELS,
  RECIPIENT_STATUS_LABELS,
} from "../../lib/domain/types";
import type {
  Broadcast,
  BroadcastClick,
  BroadcastRecipient,
  BroadcastStatus,
  RecipientStatus,
} from "../../lib/domain/types";
import { countryName } from "../../lib/domain/countries";
import "../../styles/table.css";
import "./broadcasts.css";

const STATUS_TONE: Record<BroadcastStatus, Tone | "neutral"> = {
  draft: "neutral",
  scheduled: "violet",
  sending: "blue",
  sent: "green",
  paused: "amber",
  cancelled: "neutral",
};

const RECIPIENT_TONE: Record<RecipientStatus, Tone | "neutral"> = {
  pending: "neutral",
  sent: "blue",
  delivered: "blue",
  opened: "violet",
  clicked: "teal",
  replied: "green",
  bounced: "rose",
  unsubscribed: "amber",
  complained: "rose",
  failed: "rose",
  skipped: "neutral",
};

const pct = (value: number) => `${value.toFixed(1)}%`;

export function BroadcastReport() {
  const { id = "" } = useParams();
  const [broadcast, setBroadcast] = useState<Broadcast | null>(null);
  const [recipients, setRecipients] = useState<BroadcastRecipient[]>([]);
  const [clicks, setClicks] = useState<BroadcastClick[]>([]);
  const [filter, setFilter] = useState<RecipientStatus | "">("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [found, rows, clickRows] = await Promise.all([
      repo.getBroadcast(id),
      repo.listRecipients(id),
      repo.listClicks(id),
    ]);
    setBroadcast(found ?? null);
    setRecipients(rows);
    setClicks(clickRows);
    setLoaded(true);
  }, [id]);

  /* The state is set after the awaits, not synchronously in the effect body,
     and a late response from a report that has since been navigated away from
     is dropped rather than written into an unmounted screen. */
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [found, rows, clickRows] = await Promise.all([
          repo.getBroadcast(id),
          repo.listRecipients(id),
          repo.listClicks(id),
        ]);
        if (!live) return;
        setBroadcast(found ?? null);
        setRecipients(rows);
        setClicks(clickRows);
      } catch (problem: unknown) {
        if (!live) return;
        setError(problem instanceof Error ? problem.message : String(problem));
      }
      if (live) setLoaded(true);
    })();
    return () => {
      live = false;
    };
  }, [id]);

  /**
   * While a send is in progress, the numbers are being written by a worker on
   * the server rather than by this screen, so the only way to show progress
   * is to ask again.
   *
   * Every ten seconds, and only while there is something to see: a finished
   * broadcast is a historical record that will not change, and polling it
   * would be a request a minute forever for the sake of nothing.
   */
  useEffect(() => {
    const live = broadcast?.status === "sending" || broadcast?.status === "scheduled";
    if (!live) return;

    const timer = setInterval(() => {
      void load().catch(() => undefined);
    }, 10_000);

    return () => clearInterval(timer);
  }, [broadcast?.status, load]);

  const stats = useMemo(() => computeStats(recipients), [recipients]);
  const byCountry = useMemo(() => countryPerformance(recipients), [recipients]);
  const byLink = useMemo(() => linkPerformance(clicks), [clicks]);
  const activity = useMemo(
    () => activityByHour(recipients, broadcast?.startedAt),
    [recipients, broadcast?.startedAt],
  );

  const shown = useMemo(
    () => (filter ? recipients.filter((row) => row.status === filter) : recipients),
    [recipients, filter],
  );

  /**
   * Stops or restarts a send in flight.
   *
   * Pausing is honoured by the worker on its next batch rather than
   * instantly: a batch already claimed is finished rather than abandoned
   * half-sent. Resuming re-marks the broadcast and pokes the worker, which
   * carries on from wherever it stopped — the recipient rows remember which
   * of them have gone, so nobody is mailed twice.
   */
  const changeStatus = useCallback(
    async (status: BroadcastStatus) => {
      if (!broadcast) return;
      setBusy(true);
      setError(null);
      try {
        await repo.saveBroadcast({ ...broadcast, status });
        if (status === "sending" && supabaseConfigured) await runSendNow(broadcast.id);
        await load();
      } catch (problem: unknown) {
        setError(problem instanceof Error ? problem.message : String(problem));
      } finally {
        setBusy(false);
      }
    },
    [broadcast, load],
  );

  /**
   * Fills in engagement so the report can be exercised without a provider.
   *
   * Offered only on a simulated send, and every screen that shows the result
   * says it is simulated. The numbers are plausible rather than flattering —
   * a made-up 80% open rate would set an expectation the real thing can never
   * meet.
   */
  const simulateEngagement = async () => {
    if (!broadcast) return;
    setBusy(true);

    const links = extractLinks(broadcast.body);
    const sent = recipients.filter((row) => row.sentAt);
    const start = new Date(broadcast.startedAt ?? broadcast.createdAt).getTime();
    /* Most opens land in the first few hours and trail off after that. */
    const whenAfter = (maxHours: number) =>
      new Date(start + Math.random() ** 2 * maxHours * 3_600_000).toISOString();

    for (const row of sent) {
      const roll = Math.random();

      if (roll < 0.02) {
        await repo.updateRecipient(row.id, { status: "bounced", bouncedAt: whenAfter(1) });
        continue;
      }
      if (roll < 0.035) {
        await repo.updateRecipient(row.id, {
          status: "unsubscribed",
          unsubscribedAt: whenAfter(12),
        });
        continue;
      }

      await repo.updateRecipient(row.id, {
        status: "delivered",
        deliveredAt: whenAfter(0.1),
      });

      /* Roughly a third open, and roughly a sixth of those click — in the
         range a cold B2B list actually produces. */
      if (Math.random() < 0.34) {
        const at = whenAfter(20);
        await repo.updateRecipient(row.id, {
          status: "opened",
          openCount: 1 + (Math.random() < 0.3 ? 1 : 0),
          firstOpenedAt: at,
          lastOpenedAt: at,
        });

        if (links.length > 0 && Math.random() < 0.17) {
          await repo.recordClick({
            broadcastId: broadcast.id,
            recipientId: row.id,
            url: links[Math.floor(Math.random() * links.length)],
            clickedAt: whenAfter(22),
          });
        }
      }
    }

    await load();
    setBusy(false);
  };

  if (error) {
    return broadcastTablesMissing(error) ? (
      <MigrationNotice detail={error} />
    ) : (
      <div className="notice notice--stop">
        <span>{error}</span>
      </div>
    );
  }

  if (!loaded) {
    return (
      <Card>
        <p className="table__sub">Loading the report…</p>
      </Card>
    );
  }

  if (!broadcast) {
    return (
      <Card flushBody>
        <EmptyState icon={MailWarning} title="That broadcast no longer exists" />
      </Card>
    );
  }

  const peak = Math.max(1, ...activity.map((point) => point.opens + point.clicks));

  return (
    <div className="page">
      <div className="row-between">
        <div>
          <h2 style={{ fontSize: "var(--fs-xl)" }}>{broadcast.name}</h2>
          <p className="table__sub">
            {broadcast.subject} ·{" "}
            {broadcast.completedAt
              ? `sent ${new Date(broadcast.completedAt).toLocaleString("en-GB", {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}`
              : BROADCAST_STATUS_LABELS[broadcast.status]}
          </p>
        </div>
        <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center" }}>
          <Badge tone={STATUS_TONE[broadcast.status]} dot={broadcast.status === "sending"}>
            {BROADCAST_STATUS_LABELS[broadcast.status]}
          </Badge>
          {broadcast.simulated && <Badge tone="amber">Simulated</Badge>}
          {(broadcast.status === "draft" || broadcast.status === "scheduled") && (
            <Link to={`/broadcasts/${broadcast.id}/edit`} className="btn btn--secondary">
              Edit
            </Link>
          )}
        </div>
      </div>

      {broadcast.simulated && (
        <div className="notice notice--warn">
          <FlaskConical size={16} strokeWidth={2} />
          <span>
            <strong>No provider was configured when this was sent, so nothing was
            delivered.</strong>{" "}
            Every recipient below was recorded exactly as a real send would record
            them, but no message left the building — treat these numbers as a dry run,
            not as results.
            {!hasEngagement(stats) && (
              <>
                {" "}
                <Button variant="ghost" onClick={() => void simulateEngagement()} disabled={busy}>
                  {busy ? "Filling in…" : "Fill in sample engagement"}
                </Button>
              </>
            )}
          </span>
        </div>
      )}

      {broadcast.status === "sending" && (
        <Card title="Sending now">
          <div className="sending">
            <div className="sending__bar">
              <div
                className="sending__fill"
                style={{
                  width: `${
                    stats.recipients > 0
                      ? Math.round(((stats.recipients - stats.pending) / stats.recipients) * 100)
                      : 0
                  }%`,
                }}
              />
            </div>
            <div className="sending__line">
              <span>
                {(stats.recipients - stats.pending).toLocaleString()} of{" "}
                {stats.recipients.toLocaleString()} processed
              </span>
              <span>
                {stats.pending.toLocaleString()} still queued
                {stats.failed > 0 && ` · ${stats.failed.toLocaleString()} failed`}
              </span>
            </div>
          </div>
          <p className="field__hint" style={{ marginTop: "var(--s-3)" }}>
            The server is working through this a batch at a time and will finish on its
            own. This page refreshes every ten seconds; closing it changes nothing.
          </p>
          <div style={{ marginTop: "var(--s-3)" }}>
            <Button onClick={() => void changeStatus("paused")} disabled={busy}>
              {busy ? "Working…" : "Pause sending"}
            </Button>
          </div>
        </Card>
      )}

      {broadcast.status === "paused" && (
        <div className="notice notice--warn">
          <MailWarning size={16} strokeWidth={2} />
          <span>
            <strong>
              This send is paused with {stats.pending.toLocaleString()} still to go.
            </strong>{" "}
            It either was paused by hand, or stopped itself because something was wrong
            with the sending setup — the error on the failed recipients below says which.
            Nobody is mailed twice when it resumes.
            <span style={{ display: "block", marginTop: "var(--s-3)" }}>
              <Button variant="primary" onClick={() => void changeStatus("sending")} disabled={busy}>
                {busy ? "Resuming…" : "Resume sending"}
              </Button>
            </span>
          </span>
        </div>
      )}

      <div className="kpi-grid">
        <StatTile
          icon={Send}
          tone="blue"
          label="Sent"
          value={stats.sent.toLocaleString()}
          caption={`${stats.recipients.toLocaleString()} in the audience`}
        />
        <StatTile
          icon={Eye}
          tone="violet"
          label="Opened"
          value={stats.opened.toLocaleString()}
          caption={`${pct(stats.openRate)} of delivered`}
        />
        <StatTile
          icon={MousePointerClick}
          tone="teal"
          label="Clicked"
          value={stats.clicked.toLocaleString()}
          caption={`${pct(stats.clickRate)} of delivered`}
        />
        <StatTile
          icon={MessageSquareReply}
          tone="green"
          label="Replied"
          value={stats.replied.toLocaleString()}
          caption={`${pct(stats.replyRate)} — handed to sales`}
        />
        <StatTile
          icon={MailWarning}
          tone="rose"
          label="Bounced"
          value={stats.bounced.toLocaleString()}
          caption={`${pct(stats.bounceRate)} of sent`}
        />
        <StatTile
          icon={UserMinus}
          tone="amber"
          label="Unsubscribed"
          value={stats.unsubscribed.toLocaleString()}
          caption={`${pct(stats.unsubscribeRate)} of delivered`}
        />
      </div>

      <div className="split">
        <div className="stack">
          <Card title="From send to click">
            <div className="funnel">
              {[
                { label: "Sent", value: stats.sent, color: "var(--c-blue-ink)" },
                { label: "Delivered", value: stats.delivered, color: "var(--c-brand-500)" },
                { label: "Opened", value: stats.opened, color: "var(--c-violet-ink)" },
                { label: "Clicked", value: stats.clicked, color: "var(--c-teal-ink)" },
              ].map((row) => (
                <div className="funnel__row" key={row.label}>
                  <span className="funnel__label">{row.label}</span>
                  <div className="funnel__track">
                    <div
                      className="funnel__fill"
                      style={{
                        width: `${stats.sent > 0 ? (row.value / stats.sent) * 100 : 0}%`,
                        background: row.color,
                      }}
                    />
                  </div>
                  <span className="funnel__value">
                    <span className="funnel__num">{row.value.toLocaleString()}</span>{" "}
                    <span className="funnel__pct">
                      {stats.sent > 0 ? `${((row.value / stats.sent) * 100).toFixed(0)}%` : "—"}
                    </span>
                  </span>
                </div>
              ))}
            </div>

            <div className="kv" style={{ marginTop: "var(--s-5)" }}>
              <span className="kv__k">Total opens, including repeats</span>
              <span className="kv__v">{stats.totalOpens.toLocaleString()}</span>
            </div>
            <div className="kv">
              <span className="kv__k">Total clicks</span>
              <span className="kv__v">{stats.totalClicks.toLocaleString()}</span>
            </div>
            <div className="kv">
              <span className="kv__k">Clicked after opening</span>
              <span className="kv__v">{pct(stats.clickToOpenRate)}</span>
            </div>
          </Card>

          {activity.length > 0 && hasEngagement(stats) && (
            <Card title="The first 24 hours">
              <div className="spark">
                {activity.map((point) => (
                  <div className="spark__col" key={point.hour} title={`Hour ${point.hour}: ${point.opens} opens, ${point.clicks} clicks`}>
                    <div
                      className="spark__seg spark__seg--open"
                      style={{ height: `${(point.opens / peak) * 100}%` }}
                    />
                    <div
                      className="spark__seg spark__seg--click"
                      style={{ height: `${(point.clicks / peak) * 100}%` }}
                    />
                  </div>
                ))}
              </div>
              <div className="spark-axis">
                <span>Send</span>
                <span>+6h</span>
                <span>+12h</span>
                <span>+18h</span>
                <span>+24h</span>
              </div>
              <div className="legend" style={{ marginTop: "var(--s-4)" }}>
                <span className="legend__item">
                  <span
                    className="legend__swatch"
                    style={{ background: "var(--c-violet-ink)" }}
                  />
                  First opens
                </span>
                <span className="legend__item">
                  <span className="legend__swatch" style={{ background: "var(--c-teal-ink)" }} />
                  First clicks
                </span>
              </div>
            </Card>
          )}

          <Card title="By country" flushBody>
            {byCountry.length === 0 ? (
              <EmptyState icon={Globe2} title="Nothing has been sent yet" />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Country</th>
                      <th className="table__num">Sent</th>
                      <th className="table__num">Opened</th>
                      <th className="table__num">Clicked</th>
                      <th className="table__num">Replied</th>
                      <th>Open rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byCountry.map((row) => (
                      <tr key={row.code}>
                        <td>
                          <span className="flag">
                            <span className="flag__code">{row.code}</span>
                            {countryName(row.code)}
                          </span>
                        </td>
                        <td className="table__num">{row.sent.toLocaleString()}</td>
                        <td className="table__num">{row.opened.toLocaleString()}</td>
                        <td className="table__num">{row.clicked.toLocaleString()}</td>
                        <td className="table__num">{row.replied.toLocaleString()}</td>
                        <td style={{ minWidth: 120 }}>
                          <div className="meter">
                            <div className="meter__fill" style={{ width: `${row.openRate}%` }} />
                          </div>
                          <div className="table__sub">{pct(row.openRate)}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card
            title="Recipients"
            action={
              <select
                className="toolbar__select"
                value={filter}
                onChange={(event) => setFilter(event.target.value as RecipientStatus | "")}
              >
                <option value="">Everyone ({recipients.length})</option>
                {(Object.keys(RECIPIENT_STATUS_LABELS) as RecipientStatus[])
                  .map((status) => ({
                    status,
                    count: recipients.filter((row) => row.status === status).length,
                  }))
                  .filter((entry) => entry.count > 0)
                  .map((entry) => (
                    <option key={entry.status} value={entry.status}>
                      {RECIPIENT_STATUS_LABELS[entry.status]} ({entry.count})
                    </option>
                  ))}
              </select>
            }
            flushBody
          >
            {shown.length === 0 ? (
              <EmptyState icon={BarChart3} title="No recipients match that filter" />
            ) : (
              <div className="recipients table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Contact</th>
                      <th>Company</th>
                      <th>Country</th>
                      <th>Status</th>
                      <th className="table__num">Opens</th>
                      <th className="table__num">Clicks</th>
                      <th>Sent</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.slice(0, 500).map((row) => (
                      <tr key={row.id}>
                        <td>
                          <div className="table__primary">{row.contactName ?? row.email}</div>
                          {row.contactName && <div className="table__sub">{row.email}</div>}
                          {row.error && (
                            <div className="table__sub" style={{ color: "var(--c-danger)" }}>
                              {row.error}
                            </div>
                          )}
                        </td>
                        <td>{row.companyName ?? "—"}</td>
                        <td>
                          <span className="flag__code">{row.countryCode ?? "??"}</span>
                        </td>
                        <td>
                          <Badge tone={RECIPIENT_TONE[row.status]}>
                            {RECIPIENT_STATUS_LABELS[row.status]}
                          </Badge>
                        </td>
                        <td className="table__num">{row.openCount || "—"}</td>
                        <td className="table__num">{row.clickCount || "—"}</td>
                        <td className="table__sub">
                          {row.sentAt
                            ? new Date(row.sentAt).toLocaleString("en-GB", {
                                dateStyle: "short",
                                timeStyle: "short",
                              })
                            : row.sendAtUtc
                              ? `queued for ${new Date(row.sendAtUtc).toLocaleString("en-GB", {
                                  dateStyle: "short",
                                  timeStyle: "short",
                                })}`
                              : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {shown.length > 500 && (
                  <p className="table__sub" style={{ padding: "var(--s-4) var(--s-5)" }}>
                    Showing the first 500 of {shown.length.toLocaleString()}.
                  </p>
                )}
              </div>
            )}
          </Card>
        </div>

        <div className="stack">
          <Card title="Summary">
            <div className="kv">
              <span className="kv__k">Audience</span>
              <span className="kv__v">{stats.recipients.toLocaleString()}</span>
            </div>
            <div className="kv">
              <span className="kv__k">Delivered</span>
              <span className="kv__v">
                {stats.delivered.toLocaleString()} ({pct(stats.deliveryRate)})
              </span>
            </div>
            <div className="kv">
              <span className="kv__k">Still queued</span>
              <span className="kv__v">{stats.pending.toLocaleString()}</span>
            </div>
            <div className="kv">
              <span className="kv__k">Failed to send</span>
              <span className="kv__v">{stats.failed.toLocaleString()}</span>
            </div>
            <div className="kv">
              <span className="kv__k">Marked as spam</span>
              <span className="kv__v">{stats.complained.toLocaleString()}</span>
            </div>
          </Card>

          <Card title="Links clicked" flushBody>
            <div style={{ padding: "0 var(--s-6) var(--s-5)" }}>
              {byLink.length === 0 ? (
                <p className="table__sub" style={{ paddingTop: "var(--s-4)" }}>
                  No clicks recorded yet.
                </p>
              ) : (
                byLink.map((link) => (
                  <div className="kv" key={link.url}>
                    <span className="kv__k" style={{ display: "flex", gap: "var(--s-2)", minWidth: 0 }}>
                      <Link2 size={14} strokeWidth={2} style={{ flex: "none" }} />
                      <span className="link-url" title={link.url}>
                        {link.url}
                      </span>
                    </span>
                    <span className="kv__v">
                      {link.clicks}
                      <span className="table__sub"> · {link.uniqueClicks} people</span>
                    </span>
                  </div>
                ))
              )}
            </div>
          </Card>

          <Card title="Who it went to">
            <p className="field__hint">{describeFilter(broadcast.audience)}</p>
            <div className="kv" style={{ marginTop: "var(--s-3)" }}>
              <span className="kv__k">From</span>
              <span className="kv__v">{broadcast.fromEmail ?? "—"}</span>
            </div>
            <div className="kv">
              <span className="kv__k">Send window respected</span>
              <span className="kv__v">{broadcast.respectSendWindow ? "Yes" : "No"}</span>
            </div>
            <div className="kv">
              <span className="kv__k">Tracking</span>
              <span className="kv__v">
                {[broadcast.trackOpens && "opens", broadcast.trackClicks && "clicks"]
                  .filter(Boolean)
                  .join(", ") || "none"}
              </span>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
