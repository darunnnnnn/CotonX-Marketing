import { Fragment, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Globe2, Inbox, ShieldCheck, X } from "lucide-react";
import { Card } from "../../components/ui/Card";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { StatTile } from "../../components/ui/StatTile";
import { countryName } from "../../lib/domain/countries";
import { decideSender, listDiscoveredSenders } from "../../lib/domain/discovery";
import type { DiscoveredSender } from "../../lib/domain/discovery";
import type { Verdict } from "../../lib/ingestion/types";
import "../../styles/table.css";
import "./discovery.css";

const VERDICT_TONE: Record<Verdict, "green" | "amber" | "neutral"> = {
  buyer: "green",
  review: "amber",
  not_buyer: "neutral",
};

const VERDICT_LABEL: Record<Verdict, string> = {
  buyer: "Buyer",
  review: "Needs review",
  not_buyer: "Not a buyer",
};

/* Said plainly, because "verified" on its own tells a reader nothing. */
const CONFIDENCE_LABEL: Record<string, string> = {
  verified: "two signals agree",
  high: "strong",
  medium: "inferred",
  low: "disputed",
};

type Filter = Verdict | "all";

export function Discovery() {
  const [senders, setSenders] = useState<DiscoveredSender[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("buyer");
  const [country, setCountry] = useState("all");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<string>();
  const [undecidedOnly, setUndecidedOnly] = useState(true);

  useEffect(() => {
    /* Guarded so a result arriving after the screen is left cannot set state
       on an unmounted component. */
    let live = true;

    listDiscoveredSenders()
      .then((rows) => {
        if (live) setSenders(rows);
      })
      .catch((cause: Error) => {
        if (live) setError(cause.message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });

    return () => {
      live = false;
    };
  }, []);

  const totals = useMemo(() => {
    const byVerdict = { buyer: 0, review: 0, not_buyer: 0 };
    let withCountry = 0;
    let disputed = 0;
    for (const sender of senders) {
      byVerdict[sender.verdict] += 1;
      if (sender.countryCode) withCountry += 1;
      if (sender.countryConflict) disputed += 1;
    }
    return { byVerdict, withCountry, disputed, total: senders.length };
  }, [senders]);

  const countries = useMemo(() => {
    const counts = new Map<string, number>();
    for (const sender of senders) {
      if (!sender.countryCode) continue;
      counts.set(sender.countryCode, (counts.get(sender.countryCode) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [senders]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return senders.filter((sender) => {
      if (filter !== "all" && sender.verdict !== filter) return false;
      if (undecidedOnly && sender.decision) return false;
      if (country === "__none" && sender.countryCode) return false;
      if (country !== "all" && country !== "__none" && sender.countryCode !== country) return false;
      if (!needle) return true;
      return [sender.email, sender.company, sender.name, sender.designation]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [senders, filter, country, search, undecidedOnly]);

  const decide = async (sender: DiscoveredSender, decision: "accepted" | "rejected") => {
    /* Toggling the same decision clears it, so a misclick is one click to undo. */
    const next = sender.decision === decision ? null : decision;
    await decideSender(sender.id, next);
    setSenders((rows) =>
      rows.map((row) =>
        row.id === sender.id ? { ...row, decision: next ?? undefined } : row,
      ),
    );
  };

  if (error) {
    return (
      <div className="page">
        <Card title="Discovery is not set up yet">
          <div className="notice notice--warn">
            <AlertTriangle size={16} strokeWidth={2} />
            <span>{error}</span>
          </div>
          <p style={{ marginTop: "var(--s-4)", color: "var(--fg-muted)" }}>
            Run the migration that creates <code>discovered_senders</code>, then load it with{" "}
            <code>node --experimental-strip-types scripts/scan-erp.ts</code>.
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="page">
      <p className="page__lead">
        Correspondents the ERP has exchanged mail with that never became buyer
        records. Each verdict carries the signals behind it — accept the ones
        that are right, reject the ones that are not, and the scoring improves
        from your decisions rather than from more tuning.
      </p>

      <div className="stat-row">
        <StatTile
          icon={Inbox}
          label="Analysed"
          value={totals.total}
          caption="senders in the ERP mailbox"
          tone="blue"
        />
        <StatTile
          icon={ShieldCheck}
          label="Look like buyers"
          value={totals.byVerdict.buyer}
          caption="score 8 or above"
          tone="green"
        />
        <StatTile
          icon={AlertTriangle}
          label="Need review"
          value={totals.byVerdict.review}
          caption="a person has to decide"
          tone="amber"
        />
        <StatTile
          icon={Globe2}
          label="Country found"
          value={`${totals.withCountry} / ${totals.total}`}
          caption={`${totals.disputed} disputed`}
          tone="teal"
        />
      </div>

      <Card
        title="Discovered correspondents"
        action={<Badge tone={visible.length ? "green" : "neutral"}>{visible.length}</Badge>}
        flushBody
      >
        <div className="filter-bar">
          <input
            type="search"
            className="input"
            placeholder="Search address, company or role"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search discovered senders"
          />
          <select
            className="input"
            value={filter}
            onChange={(event) => setFilter(event.target.value as Filter)}
            aria-label="Filter by verdict"
          >
            <option value="all">All verdicts</option>
            <option value="buyer">Buyers</option>
            <option value="review">Needs review</option>
            <option value="not_buyer">Not buyers</option>
          </select>
          <select
            className="input"
            value={country}
            onChange={(event) => setCountry(event.target.value)}
            aria-label="Filter by country"
          >
            <option value="all">All countries</option>
            {countries.map(([code, count]) => (
              <option key={code} value={code}>
                {countryName(code)} ({count})
              </option>
            ))}
            <option value="__none">Country unknown</option>
          </select>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={undecidedOnly}
              onChange={(event) => setUndecidedOnly(event.target.checked)}
            />
            <span>Hide decided</span>
          </label>
        </div>

        {loading ? (
          <EmptyState icon={Inbox} title="Loading" hint="Reading the discovery table." />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={Inbox}
            title="Nothing matches these filters"
            hint="Widen the verdict or country filter, or untick 'Hide decided'."
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: "4rem" }}>Score</th>
                  <th>Correspondent</th>
                  <th style={{ width: "8rem" }}>Verdict</th>
                  <th style={{ width: "10rem" }}>Country</th>
                  <th style={{ width: "4rem", textAlign: "right" }}>Enq</th>
                  <th style={{ width: "9rem" }} />
                </tr>
              </thead>
              <tbody>
                {visible.map((sender) => {
                  const open = expanded === sender.id;
                  return (
                    <Fragment key={sender.id}>
                      <tr
                        className={sender.decision ? "row--decided" : undefined}
                        onClick={() => setExpanded(open ? undefined : sender.id)}
                        style={{ cursor: "pointer" }}
                      >
                              <td style={{ width: "4rem" }} className="num">
                                {sender.score}
                              </td>
                              <td>
                                <strong>{sender.email}</strong>
                                <div className="muted">
                                  {sender.company ?? sender.name ?? "—"}
                                  {sender.designation ? ` · ${sender.designation}` : ""}
                                </div>
                              </td>
                              <td style={{ width: "8rem" }}>
                                <Badge tone={VERDICT_TONE[sender.verdict]}>
                                  {VERDICT_LABEL[sender.verdict]}
                                </Badge>
                              </td>
                              <td style={{ width: "10rem" }}>
                                {sender.countryCode ? (
                                  <>
                                    {countryName(sender.countryCode)}
                                    <div className="muted">
                                      {sender.countryConflict
                                        ? `disputed: ${sender.countryConflict}`
                                        : CONFIDENCE_LABEL[sender.countryConfidence ?? ""] ?? ""}
                                    </div>
                                  </>
                                ) : (
                                  <span className="muted">unknown</span>
                                )}
                              </td>
                              <td style={{ width: "4rem", textAlign: "right" }} className="num">
                                {sender.enquiries}
                              </td>
                              <td style={{ width: "9rem" }}>
                                <div className="row-actions">
                                  <Button
                                    variant={sender.decision === "accepted" ? "primary" : "ghost"}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      void decide(sender, "accepted");
                                    }}
                                  >
                                    <Check size={14} strokeWidth={2.25} /> Keep
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      void decide(sender, "rejected");
                                    }}
                                  >
                                    <X size={14} strokeWidth={2.25} />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                            {open && (
                              <tr>
                                <td colSpan={6} className="detail-cell">
                                  <div className="detail-grid">
                                    <div>
                                      <h4>Why this score</h4>
                                      {sender.signals.length === 0 ? (
                                        <p className="muted">
                                          Excluded before scoring
                                          {sender.excludedReason
                                            ? `: ${sender.excludedReason.replace(/_/g, " ")}`
                                            : "."}
                                        </p>
                                      ) : (
                                        sender.signals.map((signal, index) => (
                                          <div className="kv" key={`${signal.label}-${index}`}>
                                            <span
                                              className={
                                                signal.points > 0 ? "pts pts--pos" : "pts pts--neg"
                                              }
                                            >
                                              {signal.points > 0 ? "+" : ""}
                                              {signal.points}
                                            </span>
                                            <span>
                                              {signal.label}
                                              {signal.detail && (
                                                <span className="muted"> {signal.detail}</span>
                                              )}
                                            </span>
                                          </div>
                                        ))
                                      )}
                                    </div>
                                    <div>
                                      <h4>Country evidence</h4>
                                      {sender.countryClues.length === 0 ? (
                                        <p className="muted">
                                          Nothing in the mail identifies a country.
                                        </p>
                                      ) : (
                                        sender.countryClues.map((clue) => (
                                          <div className="kv" key={clue}>
                                            <span>{clue}</span>
                                          </div>
                                        ))
                                      )}
                                      {sender.countryConflict && (
                                        <div className="notice notice--warn">
                                          <AlertTriangle size={14} strokeWidth={2} />
                                          <span>
                                            Signals disagree ({sender.countryConflict}). Needs a
                                            human.
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                    <div>
                                      <h4>Extracted</h4>
                                      {[
                                        ["Name", sender.name],
                                        ["Role", sender.designation],
                                        ["Company", sender.company],
                                        ["Phone", sender.phone],
                                        ["Messages", String(sender.mails)],
                                        ["Last seen", sender.lastSeen],
                                      ]
                                        .filter(([, value]) => value)
                                        .map(([label, value]) => (
                                          <div className="kv" key={label}>
                                            <span className="muted">{label}</span>
                                            <span>{value}</span>
                                          </div>
                                        ))}
                                    </div>
                                  </div>
                                </td>
                              </tr>
                      )}
                    </Fragment>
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
