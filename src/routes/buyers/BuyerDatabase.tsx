/**
 * The buyer list: the dashboard of requirements §5.
 *
 * Top to bottom it answers, in order, the questions the client listed: how
 * many (tiles), which kind (quick views), narrowed how (filters), who
 * (table), and from which mailboxes (coverage). Every filter lives in the
 * URL, so a view can be bookmarked or pasted to a colleague, and coming back
 * from a buyer's page lands on the same page of the same view.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import {
  Building2,
  ChevronRight,
  Database,
  FileText,
  Hourglass,
  Package,
  Receipt,
  RotateCcw,
  Search,
  Settings2,
  Users,
  X,
} from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { EmptyState } from "../../components/ui/EmptyState";
import { StatTile } from "../../components/ui/StatTile";
import { explainBuyerReadError, marketingConfigured } from "../../lib/marketing/client";
import {
  QUICK_VIEWS,
  buyerCountries,
  buyerTotals,
  dashboardCounts,
  listBuyers,
  mailboxCoverage,
  merchandisers as loadMerchandisers,
  setInactivityDays,
} from "../../lib/marketing/buyers";
import type {
  BuyerQuery,
  BuyerTotals,
  DashboardCounts,
  MailboxCoverage,
  MarketingBuyer,
  QuickView,
} from "../../lib/marketing/buyers";
import { STAGE_LABELS, STAGE_ORDER } from "../../lib/ingestion/trade";
import type { BuyerStage } from "../../lib/ingestion/trade";
import { SignIn } from "./buyerUi";
import { STAGE_TONE, date, initials, text, useMarketingSession } from "./buyerFormat";
import "../../styles/table.css";
import "./buyerDatabase.css";

const PAGE = 50;

/* Defaults are left out of the URL, so a clean list has a clean address. */
const DEFAULTS = {
  q: "",
  view: "all",
  stage: "all",
  mailbox: "all",
  country: "all",
  merch: "all",
  product: "",
  from: "",
  to: "",
  waiting: "any",
  buyers: "1",
  wrote: "1",
  named: "0",
  page: "1",
} as const;

type Key = keyof typeof DEFAULTS;

/* ---------------------------------------------------------------- page -- */

export function BuyerDatabase() {
  const [session, setSession] = useMarketingSession();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const get = useCallback((key: Key) => params.get(key) ?? DEFAULTS[key], [params]);

  /* Any change but paging goes back to page one: page 9 of the old result
     means nothing in the new one. */
  const set = useCallback(
    (key: Key, value: string) => {
      const next = new URLSearchParams(params);
      if (value === DEFAULTS[key]) next.delete(key);
      else next.set(key, value);
      if (key !== "page") next.delete("page");
      setParams(next, { replace: key === "q" });
    },
    [params, setParams],
  );

  const [buyers, setBuyers] = useState<MarketingBuyer[]>([]);
  const [total, setTotal] = useState(0);
  const [totals, setTotals] = useState<BuyerTotals>();
  const [counts, setCounts] = useState<DashboardCounts>();
  const [coverage, setCoverage] = useState<MailboxCoverage[]>([]);
  const [countries, setCountries] = useState<{ country: string; count: number }[]>([]);
  const [merchList, setMerchList] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);

  /* The search box is typed into, so it keeps its own state and reaches the
     URL a moment after typing stops, not on every keystroke. */
  const [search, setSearch] = useState(get("q"));
  const urlSearch = get("q");
  useEffect(() => {
    if (search === urlSearch) return;
    const timer = setTimeout(() => set("q", search), 300);
    return () => clearTimeout(timer);
  }, [search, urlSearch, set]);

  const loadDashboard = useCallback(() => {
    return Promise.all([buyerTotals(), dashboardCounts(), mailboxCoverage(), buyerCountries(), loadMerchandisers()])
      .then(([t, c, m, co, me]) => {
        setTotals(t);
        setCounts(c);
        setCoverage(m);
        setCountries(co);
        setMerchList(me);
      })
      .catch((cause: Error) => setError(explainBuyerReadError(cause.message)));
  }, []);

  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(() => void loadDashboard(), 0);
    return () => clearTimeout(timer);
  }, [session, loadDashboard]);

  const query: BuyerQuery = useMemo(
    () => ({
      search: get("q"),
      view: get("view") as QuickView,
      stage: get("stage") as BuyerStage | "all",
      mailbox: get("mailbox"),
      country: get("country"),
      merchandiser: get("merch"),
      product: get("product"),
      from: get("from") || undefined,
      to: get("to") || undefined,
      waitingOn: get("waiting") as BuyerQuery["waitingOn"],
      buyersOnly: get("buyers") === "1",
      wroteOnly: get("wrote") === "1",
      namedOnly: get("named") === "1",
      inactivityDays: counts?.inactivity_days,
      offset: (Number(get("page")) - 1) * PAGE,
      limit: PAGE,
    }),
    [get, counts?.inactivity_days],
  );

  useEffect(() => {
    if (!session) return;
    let live = true;
    const timer = setTimeout(() => {
      setLoading(true);
      listBuyers(query)
        .then((page) => {
          if (!live) return;
          setBuyers(page.buyers);
          setTotal(page.total);
          setError(undefined);
        })
        .catch((cause: Error) => live && setError(explainBuyerReadError(cause.message)))
        .finally(() => live && setLoading(false));
    }, 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session, query]);

  if (!marketingConfigured) {
    return (
      <div className="page">
        <p className="notice notice--stop">
          The buyer database project is not configured. Set VITE_MARKETING_SUPABASE_URL and
          VITE_MARKETING_SUPABASE_ANON_KEY in <code>.env.local</code>, then restart the dev server.
        </p>
      </div>
    );
  }
  if (session === undefined) return <div className="page">Loading…</div>;
  if (!session) {
    return (
      <div className="page">
        <SignIn onDone={() => setSession(true)} />
      </div>
    );
  }

  const page = Number(get("page"));
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const filtered = [...params.keys()].some((key) => key !== "page");
  const imported = coverage.filter((m) => m.messages > 0).length;
  const view = get("view");

  return (
    <div className="page bd">
      {/* §5: counts are preliminary until every mailbox is in. Said once,
          plainly, rather than left for someone to discover. */}
      {coverage.length > 0 && imported < coverage.length && (
        <p className="bd-prelim">
          <Hourglass size={14} />
          Preliminary figures: {imported} of {coverage.length} connected mailboxes imported. Totals will
          change as the rest are scanned.
        </p>
      )}

      <div className="bd-tiles">
        <StatTile
          icon={Users}
          label="Buyers"
          value={counts?.buyers.toLocaleString() ?? "—"}
          caption={`wrote to us and judged genuine · of ${totals?.contacts.toLocaleString() ?? "—"} contacts`}
          tone="green"
        />
        <StatTile
          icon={Building2}
          label="Companies"
          value={totals?.companies.toLocaleString() ?? "—"}
          caption="distinct buyer domains"
          tone="violet"
        />
        <StatTile
          icon={Receipt}
          label="Quotations sent"
          value={counts?.quotations_sent.toLocaleString() ?? "—"}
          caption={`${counts?.no_reply_after_quote ?? "—"} with no reply since`}
          tone="blue"
        />
        <StatTile
          icon={Package}
          label="Samples"
          value={counts?.samples_sent.toLocaleString() ?? "—"}
          caption={`sent · ${counts?.samples_in_development ?? "—"} in development`}
          tone="teal"
        />
        <StatTile
          icon={FileText}
          label="Orders received"
          value={counts?.orders_received.toLocaleString() ?? "—"}
          caption={`${counts?.repeat_buyers ?? "—"} repeat buyers`}
          tone="green"
        />
        <InactiveTile counts={counts} onSaved={loadDashboard} />
      </div>

      {/* ------------------------------------------------- quick views -- */}
      <nav className="bd-views" aria-label="Quick views">
        {QUICK_VIEWS.map((option) => (
          <button
            key={option.id}
            type="button"
            className={`bd-view ${view === option.id ? "bd-view--on" : ""}`}
            aria-pressed={view === option.id}
            onClick={() => set("view", option.id)}
          >
            {option.label}
            <span className="bd-view__n">{counts ? counts[option.count].toLocaleString() : "·"}</span>
          </button>
        ))}
      </nav>

      <Card title={`${total.toLocaleString()} ${total === 1 ? "contact" : "contacts"}`} flushBody>
        <div className="bd-filters">
          <div className="bd-filters__top">
            <label className="bd-search">
              <Search size={15} />
              <input
                placeholder="Search name, email, phone, title, subject…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {search && (
                <button type="button" aria-label="Clear search" onClick={() => setSearch("")}>
                  <X size={14} />
                </button>
              )}
            </label>
            <label className="bd-search bd-search--sm">
              <Package size={14} />
              <input
                placeholder="Product, e.g. towel"
                defaultValue={get("product")}
                key={`product-${get("product")}`}
                onBlur={(event) => set("product", event.target.value.trim())}
                onKeyDown={(event) => {
                  if (event.key === "Enter") set("product", event.currentTarget.value.trim());
                }}
              />
            </label>
            {filtered && (
              <button
                type="button"
                className="bd-reset"
                onClick={() => {
                  setSearch("");
                  setParams(new URLSearchParams());
                }}
              >
                <RotateCcw size={13} /> Reset
              </button>
            )}
          </div>

          <div className="bd-filters__row">
            <select value={get("stage")} onChange={(e) => set("stage", e.target.value)} aria-label="Stage">
              <option value="all">All stages</option>
              {STAGE_ORDER.map((value) => (
                <option key={value} value={value}>
                  {STAGE_LABELS[value]}
                </option>
              ))}
            </select>
            <select value={get("mailbox")} onChange={(e) => set("mailbox", e.target.value)} aria-label="Mailbox">
              <option value="all">All mailboxes</option>
              {coverage.map((m) => (
                <option key={m.mailbox} value={m.mailbox}>
                  {m.mailbox}
                </option>
              ))}
            </select>
            <select value={get("merch")} onChange={(e) => set("merch", e.target.value)} aria-label="Merchandiser">
              <option value="all">All merchandisers</option>
              {merchList.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <select value={get("country")} onChange={(e) => set("country", e.target.value)} aria-label="Country">
              <option value="all">All countries</option>
              {countries.map(({ country, count }) => (
                <option key={country} value={country}>
                  {country} ({count})
                </option>
              ))}
            </select>
            <select value={get("waiting")} onChange={(e) => set("waiting", e.target.value)} aria-label="Reply status">
              <option value="any">Any reply status</option>
              <option value="cotonex">They wrote last — we owe a reply</option>
              <option value="buyer">We wrote last — awaiting buyer</option>
            </select>
            <span className="bd-dates" title="Last email between">
              <input type="date" value={get("from")} onChange={(e) => set("from", e.target.value)} aria-label="Last email from" />
              <span>–</span>
              <input type="date" value={get("to")} onChange={(e) => set("to", e.target.value)} aria-label="Last email to" />
            </span>
          </div>

          <div className="bd-filters__row">
            {(
              [
                ["buyers", "Genuine buyers only"],
                ["wrote", "Wrote to us"],
                ["named", "Has a name"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`bd-toggle ${get(key) === "1" ? "bd-toggle--on" : ""}`}
                aria-pressed={get(key) === "1"}
                onClick={() => set(key, get(key) === "1" ? "0" : "1")}
              >
                {label}
              </button>
            ))}
            {loading && <span className="bd-loading">Loading…</span>}
          </div>
        </div>

        {error && <p className="notice notice--stop">{error}</p>}

        {!error && buyers.length === 0 && !loading && (
          <EmptyState
            icon={Database}
            title="Nothing matches those filters"
            hint="Reset the filters, or switch off “Genuine buyers only” or “Wrote to us” to widen the list."
          />
        )}

        {buyers.length > 0 && (
          <div className="table-wrap">
            <table className="table bd-table">
              <thead>
                <tr>
                  <th>Contact</th>
                  <th>Company</th>
                  <th>Country</th>
                  <th>Stage</th>
                  <th>In / total</th>
                  <th>Last email</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {buyers.map((buyer) => {
                  const href = `/buyers/${buyer.id}`;
                  /* The list's own address travels with the link, so the
                     buyer page's back button returns to this exact view. */
                  const state = { from: location.search };
                  return (
                    <tr key={buyer.id} className="bd-row">
                      <td>
                        <Link className="bd-name" to={href} state={state}>
                          <span className="bd-avatar" aria-hidden>
                            {initials(buyer.full_name, buyer.email)}
                          </span>
                          <span className="bd-name__text">
                            <b>{buyer.full_name ?? buyer.email}</b>
                            <span>
                              {buyer.full_name ? buyer.email : ""}
                              {buyer.designation ? ` · ${buyer.designation}` : ""}
                            </span>
                          </span>
                        </Link>
                      </td>
                      <td>{text(buyer.marketing_companies?.name ?? buyer.marketing_companies?.domain)}</td>
                      <td>{text(buyer.marketing_companies?.country)}</td>
                      <td>
                        {buyer.stage ? (
                          <Badge tone={STAGE_TONE[buyer.stage]}>{STAGE_LABELS[buyer.stage]}</Badge>
                        ) : (
                          <span className="bd-muted">—</span>
                        )}
                      </td>
                      <td className="bd-num">
                        <b>{buyer.inbound_count ?? 0}</b>
                        <span className="bd-muted"> / {buyer.message_count ?? 0}</span>
                      </td>
                      <td className="bd-muted">
                        {date(buyer.last_email_at)}
                        {buyer.waiting_on === "cotonex" && (
                          <span className="bd-owe" title="The buyer wrote last">
                            we owe a reply
                          </span>
                        )}
                      </td>
                      <td className="bd-open">
                        <Link className="bd-open__btn" to={href} state={state}>
                          Open <ChevronRight size={14} />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {total > PAGE && (
          <div className="bd-pager">
            <Button onClick={() => set("page", String(page - 1))} disabled={page <= 1}>
              Previous
            </Button>
            <span>
              Page {page} of {pages.toLocaleString()}
            </span>
            <Button onClick={() => set("page", String(page + 1))} disabled={page >= pages}>
              Next
            </Button>
          </div>
        )}
      </Card>

      <Coverage coverage={coverage} />

      {totals && (
        <p className="bd-foot">
          {totals.contacts.toLocaleString()} contacts in all ·{" "}
          {counts?.no_reply_contacts.toLocaleString() ?? "—"} never wrote to us (mostly people copied on
          threads) · {totals.evidence.toLocaleString()} evidence quotes · ${totals.spend.toFixed(2)} spent on
          extraction
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------ inactive tile -- */

/* §4: "an administrator-configurable inactivity period". Set in place, on
   the figure it changes, so the effect is seen the moment it is saved. */
function InactiveTile({ counts, onSaved }: { counts?: DashboardCounts; onSaved: () => Promise<unknown> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function save() {
    const days = Number(value);
    if (!Number.isInteger(days) || days < 7 || days > 3650) {
      setProblem("Between 7 and 3650 days");
      return;
    }
    setBusy(true);
    try {
      await setInactivityDays(days);
      await onSaved();
      setEditing(false);
      setProblem(undefined);
    } catch (cause) {
      setProblem((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bd-inactive">
      <StatTile
        icon={Hourglass}
        label="Inactive"
        value={counts?.inactive.toLocaleString() ?? "—"}
        caption={`no email in ${counts?.inactivity_days ?? "—"} days · never auto-marked lost`}
        tone="amber"
      />
      {!editing ? (
        <button
          type="button"
          className="bd-inactive__edit"
          title="Change the inactivity period"
          onClick={() => {
            setValue(String(counts?.inactivity_days ?? 90));
            setEditing(true);
          }}
        >
          <Settings2 size={14} />
        </button>
      ) : (
        <form
          className="bd-inactive__form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <input type="number" min={7} max={3650} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          <span>days</span>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "…" : "Save"}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
          {problem && <em>{problem}</em>}
        </form>
      )}
    </div>
  );
}

/* ---------------------------------------------------------- coverage -- */

/* §1: "Show each mailbox's actual start date, end date and last-sync date."
   Read from the mail actually stored, so it shows what was imported, not
   what was meant to be. */
function Coverage({ coverage }: { coverage: MailboxCoverage[] }) {
  if (coverage.length === 0) return null;
  return (
    <Card title="Mailboxes" flushBody>
      <div className="table-wrap">
        <table className="table bd-coverage">
          <thead>
            <tr>
              <th>Mailbox</th>
              <th>Earliest email</th>
              <th>Latest email</th>
              <th>Messages</th>
              <th>Last sync</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {coverage.map((m) => (
              <tr key={m.mailbox}>
                <td>
                  <b>{m.mailbox}</b>
                </td>
                <td>{date(m.earliest)}</td>
                <td>{date(m.latest)}</td>
                <td className="bd-num">{m.messages.toLocaleString()}</td>
                <td>{date(m.last_synced)}</td>
                <td>
                  {m.messages === 0 ? (
                    <Badge tone="amber">Not imported</Badge>
                  ) : m.last_status === "complete" ? (
                    <Badge tone="green">Imported</Badge>
                  ) : m.last_status === "failed" ? (
                    <Badge tone="rose">Failed</Badge>
                  ) : (
                    <Badge tone="blue">In progress</Badge>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
