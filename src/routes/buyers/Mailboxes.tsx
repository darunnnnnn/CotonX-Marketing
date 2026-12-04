import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Globe2, Inbox, Mail, Phone, User } from "lucide-react";
import { Card } from "../../components/ui/Card";
import { Badge } from "../../components/ui/Badge";
import { EmptyState } from "../../components/ui/EmptyState";
import { StatTile } from "../../components/ui/StatTile";
import { countryName } from "../../lib/domain/countries";
import {
  listDiscoveredSenders,
  listMailboxes,
  isActive,
  listMailboxScans,
} from "../../lib/domain/discovery";
import type { DiscoveredSender, MailboxScan, MailboxSummary } from "../../lib/domain/discovery";
import type { Verdict } from "../../lib/ingestion/types";
import { ScanProgress } from "./ScanProgress";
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

/** "reyvanth@cotonex.com" -> "Reyvanth", which is how people refer to it. */
const personOf = (mailbox: string) => {
  const local = mailbox.split("@")[0];
  return local.charAt(0).toUpperCase() + local.slice(1);
};

const DAY = (value?: string) => (value ? value.slice(0, 10) : "—");

export function Mailboxes() {
  const [boxes, setBoxes] = useState<MailboxSummary[]>([]);
  const [senders, setSenders] = useState<DiscoveredSender[]>([]);
  const [scans, setScans] = useState<MailboxScan[]>([]);
  /* Held in state, not read during render, so a render stays a pure function
     of what it was given and "last updated 3 min ago" can still tick. */
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState<string>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);

  /* Filters for the list inside one mailbox. */
  const [filter, setFilter] = useState<Verdict | "all">("all");
  const [search, setSearch] = useState("");

  useEffect(() => {
    let live = true;

    Promise.all([
      listMailboxes(),
      listDiscoveredSenders(),
      /* Progress is an extra, not the page: if it cannot be read, the buyers
         should still show rather than the whole page turning into an error. */
      listMailboxScans().catch((): MailboxScan[] => []),
    ])
      .then(([summaries, rows, progress]) => {
        if (!live) return;
        setBoxes(summaries);
        setSenders(rows);
        setScans(progress);
        setNow(Date.now());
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

  /* While anything is still being scanned the page keeps itself current, so
     someone can leave it open and watch. It stops when the last scan ends. */
  const anyActive = scans.some(isActive);

  useEffect(() => {
    if (!anyActive) return;

    const timer = setInterval(() => {
      listMailboxScans()
        .then(async (progress) => {
          setScans(progress);
          setNow(Date.now());

          /* The buyers are only written when a scan finishes, so that moment
             is when the lists have changed and need fetching again. */
          if (!progress.some(isActive)) {
            const [summaries, rows] = await Promise.all([listMailboxes(), listDiscoveredSenders()]);
            setBoxes(summaries);
            setSenders(rows);
          }
        })
        .catch(() => {
          /* A missed poll is harmless; the next one tries again, and the
             panel shows its own "last updated" age so a gap is visible. */
        });
    }, 30_000);

    return () => clearInterval(timer);
  }, [anyActive]);

  /* Senders are fetched once and filtered here rather than re-queried per
     mailbox: the whole table is already in memory for the Discovery page,
     and a round trip per click would make the list feel slower than it is. */
  const inMailbox = useMemo(
    () => (open ? senders.filter((row) => row.mailboxes.includes(open)) : []),
    [senders, open],
  );

  const rows = useMemo(
    () =>
      inMailbox
        .filter((row) => (filter === "all" ? true : row.verdict === filter))
        .filter((row) => {
          if (!search) return true;
          const needle = search.toLowerCase();
          return [row.email, row.name, row.company, row.countryCode]
            .filter(Boolean)
            .join(" ")
            .toLowerCase()
            .includes(needle);
        }),
    [inMailbox, filter, search],
  );

  /* One card per mailbox that has either buyers saved or a scan under way.
     A mailbox mid-scan has no buyers yet, so it would otherwise be invisible
     for the very hours someone most wants to know it is being worked on. */
  const cards = [...new Set([...boxes.map((b) => b.mailbox), ...scans.map((s) => s.mailbox)])].map(
    (name) => ({
      name,
      box: boxes.find((b) => b.mailbox === name),
      scan: scans.find((s) => s.mailbox === name),
    }),
  );

  if (loading) {
    return (
      <div className="page">
        <p className="page__lead">Loading mailboxes…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="page">
        <Card>
          <p style={{ color: "var(--c-danger)" }}>{error}</p>
        </Card>
      </div>
    );
  }

  /* ------------------------------------------------------- one mailbox -- */

  if (open) {
    const summary = boxes.find((box) => box.mailbox === open);
    const openScan = scans.find((scan) => scan.mailbox === open);

    return (
      <div className="page">
        <button type="button" className="chip" onClick={() => setOpen(undefined)}>
          <ArrowLeft size={14} strokeWidth={2} /> All mailboxes
        </button>

        <h2 style={{ margin: "1rem 0 0.25rem" }}>{personOf(open)}</h2>
        <p className="page__lead" style={{ marginTop: 0 }}>
          {open} — every buyer found in this mailbox.
          {summary?.earliest && (
            <>
              {" "}Correspondence from {DAY(summary.earliest)} to {DAY(summary.latest)}.
            </>
          )}
        </p>

        {openScan && isActive(openScan) && (
          <Card>
            <ScanProgress scan={openScan} now={now} detailed />
          </Card>
        )}

        {summary && (
          <div className="stat-row">
            <StatTile
              label="Found here"
              value={summary.senders.toLocaleString()}
              icon={Inbox}
              tone="blue"
              caption="People this mailbox emailed or heard from"
            />
            <StatTile
              label="Buyers"
              value={summary.buyers.toLocaleString()}
              icon={User}
              tone="green"
              caption="Of those, the ones that look like buyers"
            />
            <StatTile
              label="With a country"
              value={summary.withCountry.toLocaleString()}
              icon={Globe2}
              tone="violet"
              caption="Country worked out from the emails"
            />
            <StatTile
              label="With a phone"
              value={summary.withPhone.toLocaleString()}
              icon={Phone}
              tone="amber"
              caption="Phone number found in a signature"
            />
          </div>
        )}

        {!summary && (
          <EmptyState
            icon={Inbox}
            title="No buyers saved from this mailbox yet"
            hint={
              openScan && isActive(openScan)
                ? "They all appear together when the scan finishes. This page refreshes itself."
                : "Nothing has been scanned for this mailbox."
            }
          />
        )}

        {summary && (
        <>
        <div className="toolbar">
          <input
            className="toolbar__search"
            placeholder="Search email, name, company or country"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {(["all", "buyer", "review", "not_buyer"] as const).map((value) => (
            <button
              key={value}
              type="button"
              className={filter === value ? "chip is-on" : "chip"}
              onClick={() => setFilter(value)}
            >
              {value === "all" ? "Everyone" : VERDICT_LABEL[value]}
            </button>
          ))}
          <span className="toolbar__count">
            {rows.length.toLocaleString()} of {inMailbox.length.toLocaleString()}
          </span>
        </div>

        <Card flushBody>
          {rows.length === 0 ? (
            <EmptyState icon={Inbox} title="Nothing matches these filters" />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Phone</th>
                    <th>Company</th>
                    <th>Country</th>
                    <th>Mails</th>
                    <th>Verdict</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <div className="table__primary">
                          {row.name ?? (
                            <span style={{ color: "var(--c-text-muted)" }}>Unknown</span>
                          )}
                        </div>
                        {row.designation && <div className="table__sub">{row.designation}</div>}
                      </td>
                      <td>
                        <a href={`mailto:${row.email}`} className="table__primary">
                          {row.email}
                        </a>
                      </td>
                      <td>{row.phone ?? <span style={{ color: "var(--c-text-muted)" }}>—</span>}</td>
                      <td>{row.company ?? <span style={{ color: "var(--c-text-muted)" }}>—</span>}</td>
                      <td>
                        {row.countryCode ? (
                          <span className="flag">
                            <span className="flag__code">{row.countryCode}</span>
                            <span className="table__sub">{countryName(row.countryCode)}</span>
                          </span>
                        ) : (
                          <span style={{ color: "var(--c-text-muted)" }}>—</span>
                        )}
                      </td>
                      <td>{row.mails}</td>
                      <td>
                        <Badge tone={VERDICT_TONE[row.verdict]}>
                          {VERDICT_LABEL[row.verdict]}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        </>
        )}
      </div>
    );
  }

  /* ------------------------------------------------------ all mailboxes -- */

  return (
    <div className="page">
      <p className="page__lead">
        Every connected mailbox that has been scanned. Open one to see the
        buyers found in it. A buyer who writes to two people appears under
        both — the relationship belongs to the company, not to one person.
      </p>

      {cards.length === 0 ? (
        <EmptyState
          icon={Mail}
          title="No mailbox has been scanned yet"
          /* Said plainly: the table is not empty, it is just that nothing in
             it was attributed to a mailbox. */
          hint="Senders found through the ERP scan are not attributed to any one mailbox, so they do not appear here."
        />
      ) : (
        <div className="mailbox-grid">
          {cards.map(({ name, box, scan }) => (
            <button
              key={name}
              type="button"
              className="mailbox-card"
              onClick={() => {
                setOpen(name);
                setFilter("all");
                setSearch("");
              }}
            >
              <div className="mailbox-card__head">
                <Mail size={18} strokeWidth={2} />
                <div>
                  <div className="mailbox-card__name">{personOf(name)}</div>
                  <div className="mailbox-card__address">{name}</div>
                </div>
              </div>

              {box ? (
                <>
                  <div className="mailbox-card__count">{box.senders.toLocaleString()}</div>
                  <div className="mailbox-card__label">people found</div>

                  <div className="mailbox-card__breakdown">
                    <span><strong>{box.buyers.toLocaleString()}</strong> buyers</span>
                    <span><strong>{box.withCountry.toLocaleString()}</strong> with country</span>
                    <span><strong>{box.withPhone.toLocaleString()}</strong> with phone</span>
                  </div>

                  {box.earliest && (
                    <div className="mailbox-card__span">
                      {DAY(box.earliest)} → {DAY(box.latest)}
                    </div>
                  )}
                </>
              ) : (
                /* Scanned but not yet saved: nothing to count as people, so the
                   honest number is how much has been read. */
                scan && (
                  <>
                    <div className="mailbox-card__scanning">{scan.messagesRead.toLocaleString()}</div>
                    <div className="mailbox-card__label">emails read so far</div>
                  </>
                )
              )}

              {scan && isActive(scan) && (
                <div className={box ? "mailbox-card__scan" : "mailbox-card__scan mailbox-card__scan--only"}>
                  <ScanProgress scan={scan} now={now} />
                </div>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
