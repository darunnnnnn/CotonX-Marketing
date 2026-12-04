import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { Plus, Send, Trash2 } from "lucide-react";
import { Card } from "../../components/ui/Card";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import type { Tone } from "../../components/ui/StatTile";
import { repo } from "../../lib/domain/repository";
import { broadcastTablesMissing } from "../../lib/domain/broadcastRepository";
import { MigrationNotice } from "./MigrationNotice";
import { computeStats } from "../../lib/campaign/broadcast";
import { describeFilter } from "../../lib/campaign/audience";
import { BROADCAST_STATUS_LABELS } from "../../lib/domain/types";
import type { Broadcast, BroadcastRecipient, BroadcastStatus } from "../../lib/domain/types";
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

export function Broadcasts() {
  const [broadcasts, setBroadcasts] = useState<Broadcast[]>([]);
  const [recipients, setRecipients] = useState<Record<string, BroadcastRecipient[]>>({});
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const rows = await repo.listBroadcasts();
    setBroadcasts(rows);

    /* The list shows each send's performance, so recipients are fetched per
       broadcast. In parallel: serially this is one round trip per row. */
    const lists = await Promise.all(rows.map((row) => repo.listRecipients(row.id)));
    setRecipients(Object.fromEntries(rows.map((row, index) => [row.id, lists[index]])));
    setLoaded(true);
  }, []);

  /* Set after the awaits rather than synchronously in the effect body, and a
     response arriving after the screen is gone is dropped. */
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const rows = await repo.listBroadcasts();
        const lists = await Promise.all(rows.map((row) => repo.listRecipients(row.id)));
        if (!live) return;
        setBroadcasts(rows);
        setRecipients(Object.fromEntries(rows.map((row, index) => [row.id, lists[index]])));
      } catch (problem: unknown) {
        if (!live) return;
        setError(problem instanceof Error ? problem.message : String(problem));
      }
      if (live) setLoaded(true);
    })();
    return () => {
      live = false;
    };
  }, []);

  const stats = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(recipients).map(([id, rows]) => [id, computeStats(rows)]),
      ),
    [recipients],
  );

  const remove = async (broadcast: Broadcast) => {
    const confirmed = window.confirm(
      `Delete "${broadcast.name}"? The record of who it went to and how they responded is deleted with it.`,
    );
    if (!confirmed) return;
    await repo.deleteBroadcast(broadcast.id);
    await load();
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

  return (
    <div className="page">
      <div className="row-between">
        <p className="page__lead" style={{ margin: 0 }}>
          One message to a chosen audience, sent once. Pick the regions and filters,
          write it, send it — then see who opened it and who clicked. For multi-step
          sequences that each buyer walks through at their own pace, use{" "}
          <Link to="/campaigns">Campaigns</Link> instead.
        </p>
        <Link to="/broadcasts/new" className="btn btn--primary">
          <Plus size={16} strokeWidth={2} />
          New broadcast
        </Link>
      </div>

      <Card flushBody>
        {!loaded ? (
          <p className="table__sub" style={{ padding: "var(--s-5)" }}>
            Loading…
          </p>
        ) : broadcasts.length === 0 ? (
          <EmptyState
            icon={Send}
            title="No broadcasts yet"
            hint="Start with a region, pick who in it should hear from you, and write one message."
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Broadcast</th>
                  <th>Status</th>
                  <th>Audience</th>
                  <th className="table__num">Sent</th>
                  <th className="table__num">Opened</th>
                  <th className="table__num">Clicked</th>
                  <th className="table__num">Replied</th>
                  <th>Date</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {broadcasts.map((broadcast) => {
                  const stat = stats[broadcast.id];
                  const sent = stat?.sent ?? 0;
                  const draft = broadcast.status === "draft" || broadcast.status === "scheduled";

                  return (
                    <tr key={broadcast.id}>
                      <td>
                        <Link
                          to={draft ? `/broadcasts/${broadcast.id}/edit` : `/broadcasts/${broadcast.id}`}
                          className="table__primary"
                        >
                          {broadcast.name}
                        </Link>
                        <div className="table__sub">{broadcast.subject || "No subject yet"}</div>
                      </td>
                      <td>
                        <Badge
                          tone={STATUS_TONE[broadcast.status]}
                          dot={broadcast.status === "sending"}
                        >
                          {BROADCAST_STATUS_LABELS[broadcast.status]}
                        </Badge>
                        {broadcast.simulated && (
                          <div className="table__sub">simulated</div>
                        )}
                      </td>
                      <td className="table__sub" style={{ maxWidth: 240 }}>
                        {describeFilter(broadcast.audience)}
                      </td>
                      <td className="table__num">{sent ? sent.toLocaleString() : "—"}</td>
                      <td className="table__num">
                        {sent ? (
                          <>
                            {stat.opened.toLocaleString()}
                            <div className="table__sub">{stat.openRate.toFixed(0)}%</div>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="table__num">
                        {sent ? (
                          <>
                            {stat.clicked.toLocaleString()}
                            <div className="table__sub">{stat.clickRate.toFixed(0)}%</div>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="table__num">{sent ? stat.replied.toLocaleString() : "—"}</td>
                      <td className="table__sub">
                        {broadcast.completedAt
                          ? new Date(broadcast.completedAt).toLocaleDateString("en-GB")
                          : broadcast.scheduledAt
                            ? `for ${new Date(broadcast.scheduledAt).toLocaleDateString("en-GB")}`
                            : new Date(broadcast.createdAt).toLocaleDateString("en-GB")}
                      </td>
                      <td>
                        <div className="table__actions">
                          <Link to={`/broadcasts/${broadcast.id}`} className="btn btn--ghost">
                            Report
                          </Link>
                          <Button
                            variant="ghost"
                            onClick={() => void remove(broadcast)}
                            title="Delete this broadcast"
                          >
                            <Trash2 size={15} strokeWidth={2} />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
