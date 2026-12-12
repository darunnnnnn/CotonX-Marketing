/**
 * Everything about a call campaign on one page: how far it got, what people
 * said, where they are, how much it cost, who to ring back, and every call.
 *
 * "All campaigns" puts them side by side. The campaign page (/calls/:id) is
 * still where a campaign is paused, resumed or deleted.
 */

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  CalendarClock,
  CircleDollarSign,
  Hourglass,
  PhoneCall,
  PhoneOff,
  ThumbsUp,
  Timer,
  Users,
} from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { Card } from "../../components/ui/Card";
import { EmptyState } from "../../components/ui/EmptyState";
import { StatTile } from "../../components/ui/StatTile";
import { CALL_COUNTRY_BY_CODE } from "../../lib/voice/countries";
import {
  listAllRecipients,
  listCampaigns,
  listRecipients,
  recipientDetail,
  tablesMissing,
} from "../../lib/voice/store";
import { CALL_LANGUAGES, OUTCOME_LABELS, RECIPIENT_LABELS } from "../../lib/voice/types";
import type { CallCampaign, CallOutcome, CallRecipient, CallRecipientStatus } from "../../lib/voice/types";
import { CAMPAIGN_TONE } from "./tone";
import { SetupNotice } from "./SetupNotice";
import "../../styles/table.css";
import "../../components/ui/button.css";
import "../buyers/buyerDatabase.css";
import "./calls.css";

type Detail = { transcript: string | null; recording_url: string | null };

/* Calls that have run their course, as opposed to waiting or on the line. */
const FINISHED: CallRecipientStatus[] = ["completed", "no_answer", "voicemail", "failed", "skipped"];

const countryName = (code: string) => CALL_COUNTRY_BY_CODE.get(code)?.name ?? code;
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
const money = (value: number) => `$${value.toFixed(2)}`;
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
const minutes = (seconds: number) => (seconds < 60 ? `${Math.round(seconds)}s` : `${Math.round(seconds / 60)} min`);
const when = (value: string | null) =>
  value ? new Date(value).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "—";

/* The numbers every part of the page is built from. */
function tally(rows: CallRecipient[]) {
  const by = (test: (row: CallRecipient) => boolean) => rows.filter(test).length;
  const spoke = by((row) => row.status === "completed");
  const finished = by((row) => FINISHED.includes(row.status));
  const talk = rows.reduce((sum, row) => sum + (row.duration_seconds ?? 0), 0);
  const cost = rows.reduce((sum, row) => sum + Number(row.cost_usd ?? 0), 0);
  return {
    people: rows.length,
    spoke,
    finished,
    waiting: by((row) => row.status === "queued" || row.status === "calling"),
    interested: by((row) => row.outcome === "interested"),
    callback: by((row) => row.outcome === "callback"),
    declined: by((row) => row.outcome === "not_interested" || row.outcome === "do_not_call"),
    talk,
    cost,
  };
}

/* Count of each value, largest first, with its share of the whole. */
function breakdown<K extends string>(keys: (K | null)[]) {
  const counts = new Map<K, number>();
  for (const key of keys) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

function Share({ value, whole }: { value: number; whole: number }) {
  return (
    <td className="calls-share">
      <div className="meter">
        <div className="meter__fill" style={{ width: `${pct(value, whole)}%` }} />
      </div>
      <div className="table__sub">{pct(value, whole)}%</div>
    </td>
  );
}

export function CallDashboard() {
  const [params, setParams] = useSearchParams();
  const selected = params.get("campaign") ?? "";

  const [campaigns, setCampaigns] = useState<CallCampaign[]>();
  const [rows, setRows] = useState<CallRecipient[]>();
  const [error, setError] = useState<string>();

  const [statusFilter, setStatusFilter] = useState<CallRecipientStatus | "">("");
  const [outcomeFilter, setOutcomeFilter] = useState<CallOutcome | "">("");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string>();
  const [detail, setDetail] = useState<Detail>();

  const load = useCallback(async () => {
    try {
      const [list, calls] = await Promise.all([
        listCampaigns(),
        selected ? listRecipients(selected) : listAllRecipients(),
      ]);
      setCampaigns(list);
      setRows(calls);
      setError(undefined);
    } catch (problem) {
      const message = problem instanceof Error ? problem.message : String(problem);
      setError(tablesMissing(message) ? "The call tables are not in the database yet. Run npm run db:push." : message);
    }
  }, [selected]);

  const campaign = campaigns?.find((entry) => entry.id === selected);
  const running = campaigns?.some((entry) => entry.status === "running" && (!selected || entry.id === selected));

  useEffect(() => {
    const first = window.setTimeout(load, 0);
    return () => window.clearTimeout(first);
  }, [load]);

  /* Live while anything shown is still ringing people. */
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(load, 15_000);
    return () => window.clearInterval(timer);
  }, [load, running]);

  const total = useMemo(() => tally(rows ?? []), [rows]);
  const names = useMemo(() => new Map((campaigns ?? []).map((entry) => [entry.id, entry.name])), [campaigns]);

  const statuses = useMemo(() => breakdown((rows ?? []).map((row) => row.status)), [rows]);
  const outcomes = useMemo(() => breakdown((rows ?? []).map((row) => row.outcome)), [rows]);
  const withOutcome = outcomes.reduce((sum, [, count]) => sum + count, 0);

  const byCountry = useMemo(() => {
    const groups = new Map<string, CallRecipient[]>();
    for (const row of rows ?? []) groups.set(row.country_code, [...(groups.get(row.country_code) ?? []), row]);
    return [...groups].map(([code, list]) => ({ code, ...tally(list) })).sort((a, b) => b.people - a.people);
  }, [rows]);

  const byDay = useMemo(() => {
    const groups = new Map<string, CallRecipient[]>();
    for (const row of rows ?? []) {
      const at = row.ended_at ?? row.started_at;
      if (!at) continue;
      const day = at.slice(0, 10);
      groups.set(day, [...(groups.get(day) ?? []), row]);
    }
    return [...groups].map(([day, list]) => ({ day, ...tally(list) })).sort((a, b) => b.day.localeCompare(a.day));
  }, [rows]);

  const byCampaign = useMemo(() => {
    if (selected || !campaigns) return [];
    const groups = new Map<string, CallRecipient[]>();
    for (const row of rows ?? []) groups.set(row.campaign_id, [...(groups.get(row.campaign_id) ?? []), row]);
    return campaigns.map((entry) => ({ campaign: entry, ...tally(groups.get(entry.id) ?? []) }));
  }, [campaigns, rows, selected]);

  const followUps = useMemo(
    () => (rows ?? []).filter((row) => row.outcome === "interested" || row.outcome === "callback"),
    [rows],
  );

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (rows ?? []).filter(
      (row) =>
        (!statusFilter || row.status === statusFilter) &&
        (!outcomeFilter || row.outcome === outcomeFilter) &&
        (!needle || [row.name, row.company, row.phone, row.summary].some((value) => value?.toLowerCase().includes(needle))),
    );
  }, [rows, statusFilter, outcomeFilter, search]);

  function show(rowId: string) {
    setDetail(undefined);
    if (open === rowId) return setOpen(undefined);
    setOpen(rowId);
    recipientDetail(rowId)
      .then(setDetail)
      .catch((problem: Error) => setError(problem.message));
  }

  const choose = (id: string) => {
    setOpen(undefined);
    setRows(undefined);
    setParams(id ? { campaign: id } : {});
  };

  const allCampaigns = !selected;
  const columns = allCampaigns ? 6 : 5;

  return (
    <div className="page">
      <div className="calls-head">
        <div className="calls-actions">
          <select
            className="toolbar__select"
            value={selected}
            onChange={(event) => choose(event.target.value)}
            aria-label="Campaign"
          >
            <option value="">All campaigns</option>
            {(campaigns ?? []).map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
          {campaign && (
            <>
              <Badge tone={CAMPAIGN_TONE[campaign.status]} dot>{campaign.status}</Badge>
              {campaign.simulated && <Badge tone="amber">simulated: nobody was rung</Badge>}
            </>
          )}
          {running && <span className="toolbar__count">Updates every 15 seconds</span>}
        </div>
        <div className="calls-actions">
          {campaign && (
            <Link to={`/calls/${campaign.id}`} className="btn btn--ghost">
              Pause, resume or delete
            </Link>
          )}
          <Link to="/calls/new" className="btn btn--primary">
            <PhoneCall size={16} aria-hidden /> New calls
          </Link>
        </div>
      </div>

      <SetupNotice />
      {error && <p className="notice notice--stop" role="alert">{error}</p>}
      {campaign?.last_error && <p className="notice notice--stop">{campaign.last_error}</p>}

      {selected && campaigns && !campaign ? (
        <EmptyState icon={PhoneCall} title="No such campaign" />
      ) : !rows ? (
        <EmptyState icon={PhoneCall} title={error ? "Could not load the calls" : "Loading…"} />
      ) : !rows.length && !campaigns?.length ? (
        <EmptyState icon={PhoneCall} title="No calls yet" />
      ) : (
        <>
          <div className="calls-tiles">
            <StatTile icon={Users} tone="blue" label="People" value={total.people.toLocaleString()} caption={`${total.finished} done, ${total.waiting} waiting`} />
            <StatTile icon={PhoneCall} tone="teal" label="Spoke" value={total.spoke.toLocaleString()} caption={`${pct(total.spoke, total.finished)}% of finished calls answered`} />
            <StatTile icon={ThumbsUp} tone="green" label="Interested" value={total.interested.toLocaleString()} caption={`${pct(total.interested, total.spoke)}% of conversations`} />
            <StatTile icon={CalendarClock} tone="violet" label="Callbacks" value={total.callback.toLocaleString()} caption="asked for another time" />
            <StatTile icon={PhoneOff} tone="rose" label="Declined" value={total.declined.toLocaleString()} caption="not interested or do not call" />
            <StatTile icon={Hourglass} tone="amber" label="Waiting" value={total.waiting.toLocaleString()} caption="queued or on the line" />
            <StatTile icon={Timer} tone="blue" label="Talk time" value={minutes(total.talk)} caption={total.spoke ? `${clock(total.talk / total.spoke)} per conversation` : "no conversations yet"} />
            <StatTile icon={CircleDollarSign} tone="teal" label="Cost" value={money(total.cost)} caption={total.interested ? `${money(total.cost / total.interested)} per interested buyer` : "so far"} />
          </div>

          {campaign && <CampaignBrief campaign={campaign} />}

          {allCampaigns && (
            <Card title="Campaigns compared" flushBody>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Campaign</th>
                      <th>Status</th>
                      <th className="table__num">People</th>
                      <th className="table__num">Spoke</th>
                      <th className="table__num">Interested</th>
                      <th className="table__num">Callbacks</th>
                      <th className="table__num">Waiting</th>
                      <th className="table__num">Cost</th>
                      <th>Answered</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byCampaign.map((row) => (
                      <tr key={row.campaign.id}>
                        <td>
                          <button type="button" className="calls-link table__primary" onClick={() => choose(row.campaign.id)}>
                            {row.campaign.name}
                          </button>
                          <div className="table__sub">{row.campaign.purpose}</div>
                        </td>
                        <td>
                          <Badge tone={CAMPAIGN_TONE[row.campaign.status]} dot>{row.campaign.status}</Badge>
                        </td>
                        <td className="table__num">{row.people}</td>
                        <td className="table__num">{row.spoke}</td>
                        <td className="table__num">{row.interested}</td>
                        <td className="table__num">{row.callback}</td>
                        <td className="table__num">{row.waiting}</td>
                        <td className="table__num">{money(row.cost)}</td>
                        <Share value={row.spoke} whole={row.finished} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          <div className="calls-grid">
            <Card title="Where the calls stand" flushBody>
              <div className="table-wrap">
                <table className="table">
                  <tbody>
                    {statuses.map(([status, count]) => (
                      <tr key={status}>
                        <td>{RECIPIENT_LABELS[status]}</td>
                        <td className="table__num">{count}</td>
                        <Share value={count} whole={total.people} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card title="What people said" flushBody>
              {!outcomes.length ? (
                <p className="calls-empty">No conversations yet.</p>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <tbody>
                      {outcomes.map(([outcome, count]) => (
                        <tr key={outcome}>
                          <td>{OUTCOME_LABELS[outcome]}</td>
                          <td className="table__num">{count}</td>
                          <Share value={count} whole={withOutcome} />
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>

          <div className="calls-grid">
            <Card title="By country" flushBody>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Country</th>
                      <th className="table__num">People</th>
                      <th className="table__num">Spoke</th>
                      <th className="table__num">Interested</th>
                      <th>Answered</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byCountry.map((row) => (
                      <tr key={row.code}>
                        <td>{countryName(row.code)}</td>
                        <td className="table__num">{row.people}</td>
                        <td className="table__num">{row.spoke}</td>
                        <td className="table__num">{row.interested}</td>
                        <Share value={row.spoke} whole={row.finished} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card title="By day" flushBody>
              {!byDay.length ? (
                <p className="calls-empty">No calls made yet.</p>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Day</th>
                        <th className="table__num">Calls</th>
                        <th className="table__num">Spoke</th>
                        <th className="table__num">Interested</th>
                        <th className="table__num">Talk</th>
                        <th className="table__num">Cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {byDay.map((row) => (
                        <tr key={row.day}>
                          <td>{new Date(row.day).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</td>
                          <td className="table__num">{row.people}</td>
                          <td className="table__num">{row.spoke}</td>
                          <td className="table__num">{row.interested}</td>
                          <td className="table__num">{minutes(row.talk)}</td>
                          <td className="table__num">{money(row.cost)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>

          <Card title={`Follow up (${followUps.length})`} flushBody>
            {!followUps.length ? (
              <p className="calls-empty">Nobody has asked to hear more yet.</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Person</th>
                      <th>Number</th>
                      <th>Result</th>
                      {allCampaigns && <th>Campaign</th>}
                      <th>When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {followUps.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <div className="table__primary">{row.name ?? "—"}</div>
                          <div className="table__sub">{row.company}</div>
                        </td>
                        <td>{row.phone}</td>
                        <td>
                          <strong>{OUTCOME_LABELS[row.outcome!]}</strong>
                          <div className="table__sub">{row.summary}</div>
                        </td>
                        {allCampaigns && <td>{names.get(row.campaign_id)}</td>}
                        <td>{when(row.ended_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card
            title="Every call"
            flushBody
            action={<span className="toolbar__count">{visible.length} of {rows.length}</span>}
          >
            <div className="calls-filters">
              <input
                className="toolbar__search"
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search name, company, number or summary"
                aria-label="Search calls"
              />
              <select className="toolbar__select" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as CallRecipientStatus | "")} aria-label="Status">
                <option value="">Any status</option>
                {statuses.map(([status, count]) => (
                  <option key={status} value={status}>{RECIPIENT_LABELS[status]} ({count})</option>
                ))}
              </select>
              <select className="toolbar__select" value={outcomeFilter} onChange={(event) => setOutcomeFilter(event.target.value as CallOutcome | "")} aria-label="Result">
                <option value="">Any result</option>
                {outcomes.map(([outcome, count]) => (
                  <option key={outcome} value={outcome}>{OUTCOME_LABELS[outcome]} ({count})</option>
                ))}
              </select>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Person</th>
                    {allCampaigns && <th>Campaign</th>}
                    <th>Number</th>
                    <th>Status</th>
                    <th>Result</th>
                    <th className="table__num">Length</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row) => (
                    <Fragment key={row.id}>
                      <tr>
                        <td>
                          <div className="table__primary">{row.name ?? "—"}</div>
                          <div className="table__sub">{row.company}</div>
                        </td>
                        {allCampaigns && <td>{names.get(row.campaign_id)}</td>}
                        <td>
                          {row.phone}
                          <div className="table__sub">{countryName(row.country_code)}</div>
                        </td>
                        <td>
                          {RECIPIENT_LABELS[row.status]}
                          <div className="table__sub">
                            {row.skip_reason ??
                              (row.status === "queued" && row.call_after
                                ? `due ${when(row.call_after)}`
                                : row.status === "failed"
                                  ? row.ended_reason
                                  : row.attempts > 1
                                    ? `${row.attempts} tries`
                                    : null)}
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
                          {row.duration_seconds != null ? clock(row.duration_seconds) : "—"}
                          {row.cost_usd != null && <div className="table__sub">{money(Number(row.cost_usd))}</div>}
                        </td>
                      </tr>
                      {open === row.id && (
                        <tr>
                          <td colSpan={columns}>
                            <pre className="calls-transcript">{detail ? detail.transcript ?? "No transcript." : "Loading…"}</pre>
                            {detail?.recording_url && <audio controls src={detail.recording_url} />}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                  {!visible.length && (
                    <tr>
                      <td colSpan={columns} className="table__sub">Nothing matches.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

/* What the campaign was asked to do, and the limits it runs under. */
function CampaignBrief({ campaign }: { campaign: CallCampaign }) {
  const language = CALL_LANGUAGES.find((entry) => entry.code === campaign.language)?.label ?? campaign.language;
  const facts: [string, string][] = [
    ["About", campaign.purpose],
    ["A good call ends with", campaign.goal || "—"],
    ["Agent", `${campaign.agent_name} from ${campaign.company_name}, in ${language}`],
    ["Limits", `${campaign.max_minutes} min a call · ${campaign.concurrency} at once · up to ${campaign.max_attempts} tries`],
    ["Created", when(campaign.created_at)],
    ["Started", when(campaign.started_at)],
    ["Finished", when(campaign.completed_at)],
  ];
  return (
    <Card title="The campaign">
      <dl className="calls-brief">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        {campaign.facts && (
          <div>
            <dt>Facts the agent may state</dt>
            <dd className="calls-pre">{campaign.facts}</dd>
          </div>
        )}
        {campaign.questions && (
          <div>
            <dt>Questions</dt>
            <dd className="calls-pre">{campaign.questions}</dd>
          </div>
        )}
      </dl>
      <details className="calls-script">
        <summary>The script</summary>
        <p className="calls-pre"><strong>First words:</strong> {campaign.opening_line}</p>
        <p className="calls-pre">{campaign.instructions}</p>
      </details>
    </Card>
  );
}
