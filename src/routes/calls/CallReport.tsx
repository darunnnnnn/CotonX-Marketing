import { Fragment, useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { CalendarClock, Hourglass, PhoneCall, ThumbsUp } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { StatTile } from "../../components/ui/StatTile";
import {
  deleteCampaign,
  getCampaign,
  listRecipients,
  recipientDetail,
  setStatus,
} from "../../lib/voice/store";
import { OUTCOME_LABELS, RECIPIENT_LABELS } from "../../lib/voice/types";
import type { CallCampaign, CallRecipient } from "../../lib/voice/types";
import { CAMPAIGN_TONE } from "./tone";
import { SetupNotice } from "./SetupNotice";
import "../../styles/table.css";
import "../buyers/buyerDatabase.css";
import "../../components/ui/button.css";
import "./calls.css";

type Detail = { transcript: string | null; recording_url: string | null };

export function CallReport() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [campaign, setCampaign] = useState<CallCampaign | null>();
  const [rows, setRows] = useState<CallRecipient[]>([]);
  const [open, setOpen] = useState<string>();
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    try {
      const [found, list] = await Promise.all([getCampaign(id), listRecipients(id)]);
      setCampaign(found);
      setRows(list);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  }, [id]);

  const running = campaign?.status === "running";

  useEffect(() => {
    const first = window.setTimeout(load, 0);
    const timer = running ? window.setInterval(load, 10_000) : undefined;
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [load, running]);

  async function act(work: () => Promise<void>) {
    setError(undefined);
    try {
      await work();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
    await load();
  }

  function show(rowId: string) {
    setDetail(undefined);
    if (open === rowId) return setOpen(undefined);
    setOpen(rowId);
    recipientDetail(rowId)
      .then(setDetail)
      .catch((problem: Error) => setError(problem.message));
  }

  if (!campaign) {
    return <p className="page__lead">{error ?? (campaign === null ? "No such campaign." : "Loading…")}</p>;
  }

  const count = (test: (row: CallRecipient) => boolean) => rows.filter(test).length;
  const cost = rows.reduce((sum, row) => sum + Number(row.cost_usd ?? 0), 0);

  return (
    <div className="page">
      <div className="calls-head">
        <h1>
          {campaign.name}{" "}
          <Badge tone={CAMPAIGN_TONE[campaign.status]} dot>{campaign.status}</Badge>
          {campaign.simulated && <Badge tone="amber">simulated: nobody was rung</Badge>}
        </h1>
        <div className="calls-actions">
          <Link to={`/calls/dashboard?campaign=${id}`} className="btn btn--ghost">Dashboard</Link>
          {running && <Button onClick={() => act(() => setStatus(id, "paused"))}>Pause</Button>}
          {(campaign.status === "paused" || campaign.status === "draft") && (
            <Button variant="primary" onClick={() => act(() => setStatus(id, "running"))}>Resume</Button>
          )}
          {!running && (
            <Button
              variant="ghost"
              onClick={() => {
                if (!window.confirm("Delete this campaign and its transcripts?")) return;
                void deleteCampaign(id)
                  .then(() => navigate("/calls"))
                  .catch((problem: Error) => setError(problem.message));
              }}
            >
              Delete
            </Button>
          )}
        </div>
      </div>

      <SetupNotice />
      {campaign.last_error && <p className="notice notice--stop">{campaign.last_error}</p>}
      {error && <p className="notice notice--stop" role="alert">{error}</p>}

      <div className="calls-tiles">
        <StatTile icon={PhoneCall} tone="blue" label="Spoke" value={count((r) => r.status === "completed")} caption={`of ${rows.length} people`} />
        <StatTile icon={ThumbsUp} tone="green" label="Interested" value={count((r) => r.outcome === "interested")} caption="follow these up" />
        <StatTile icon={CalendarClock} tone="violet" label="Callbacks" value={count((r) => r.outcome === "callback")} caption="asked for another time" />
        <StatTile icon={Hourglass} tone="amber" label="Waiting" value={count((r) => r.status === "queued" || r.status === "calling")} caption={`spent $${cost.toFixed(2)}`} />
      </div>

      <Card title="Calls" flushBody>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Person</th>
                <th>Number</th>
                <th>Status</th>
                <th>Result</th>
                <th className="table__num">Length</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <Fragment key={row.id}>
                  <tr>
                    <td>
                      <div className="table__primary">{row.name ?? "—"}</div>
                      <div className="table__sub">{row.company}</div>
                    </td>
                    <td>{row.phone}</td>
                    <td>
                      {RECIPIENT_LABELS[row.status]}
                      <div className="table__sub">
                        {row.skip_reason ??
                          (row.status === "queued" && row.call_after
                            ? `due ${new Date(row.call_after).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`
                            : row.status === "failed" ? row.ended_reason : null)}
                      </div>
                    </td>
                    <td>
                      {row.outcome && <strong>{OUTCOME_LABELS[row.outcome]}</strong>}
                      <div className="table__sub">{row.summary}</div>
                      {row.duration_seconds != null && (
                        <button type="button" className="calls-link" aria-expanded={open === row.id} onClick={() => show(row.id)}>
                          {open === row.id ? "Hide conversation" : "Read conversation"}
                        </button>
                      )}
                    </td>
                    <td className="table__num">
                      {row.duration_seconds != null ? `${Math.floor(row.duration_seconds / 60)}:${String(row.duration_seconds % 60).padStart(2, "0")}` : "—"}
                    </td>
                  </tr>
                  {open === row.id && (
                    <tr>
                      <td colSpan={5}>
                        <pre className="calls-transcript">{detail ? detail.transcript ?? "No transcript." : "Loading…"}</pre>
                        {detail?.recording_url && <audio controls src={detail.recording_url} />}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
