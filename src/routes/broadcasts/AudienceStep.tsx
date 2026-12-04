import { useMemo, useState } from "react";
import { ArrowRight, Check, RotateCcw, ShieldCheck, Users } from "lucide-react";
import { Card } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { EmptyState } from "../../components/ui/EmptyState";
import { StatusBadge } from "../../components/ui/StatusBadge";
import {
  BLOCK_LABELS,
  BLOCK_SHORT,
  clearManualSelection,
  deselectAll,
  toggleContact,
} from "../../lib/campaign/audience";
import type { Audience, BlockReason } from "../../lib/campaign/audience";
import { repo } from "../../lib/domain/repository";
import { STATUS_LABELS, HUMAN_OWNED } from "../../lib/domain/types";
import type {
  AudienceFilter,
  Broadcast,
  Company,
  Contact,
  ContactStatus,
  RolePriority,
} from "../../lib/domain/types";

/* A campaign may never target a buyer the sales team owns, so those statuses
   are not offered as filter options at all. Offering them and then silently
   dropping everyone selected would be worse than not offering them. */
const TARGETABLE = (Object.keys(STATUS_LABELS) as ContactStatus[]).filter(
  (status) => !HUMAN_OWNED.includes(status),
);

const ROLES: { value: RolePriority; label: string }[] = [
  { value: "high", label: "Buying roles" },
  { value: "medium", label: "Other decision makers" },
  { value: "low", label: "General contacts" },
];

const QUIET_PERIODS = [
  { value: "", label: "Any time since last contact" },
  { value: "14", label: "Not contacted in 14 days" },
  { value: "30", label: "Not contacted in 30 days" },
  { value: "90", label: "Not contacted in 90 days" },
  { value: "180", label: "Not contacted in 6 months" },
];

type Props = {
  broadcast: Broadcast;
  audience: Audience;
  contacts: Contact[];
  companies: Company[];
  onChange: (changes: Partial<Broadcast>) => void;
  /** Re-reads the contacts after some of them have been approved for sending. */
  onContactsChanged: () => Promise<void>;
  onNext: () => void;
};

export function AudienceStep({
  broadcast,
  audience,
  contacts,
  companies,
  onChange,
  onContactsChanged,
  onNext,
}: Props) {
  const filter = broadcast.audience;
  const setFilter = (changes: Partial<AudienceFilter>) =>
    onChange({ audience: { ...filter, ...changes } });

  /* Each region carries its own contact count, so the choice of market is made
     against the size of the market rather than blind. */
  const regions = useMemo(() => {
    const counts = new Map<string, { code: string; name: string; count: number }>();
    const companyById = new Map(companies.map((item) => [item.id, item]));

    for (const contact of contacts) {
      const company = companyById.get(contact.companyId);
      if (!company) continue;
      const entry = counts.get(company.countryCode) ?? {
        code: company.countryCode,
        name: company.country,
        count: 0,
      };
      entry.count += 1;
      counts.set(company.countryCode, entry);
    }

    return [...counts.values()].sort((a, b) => b.count - a.count);
  }, [contacts, companies]);

  const industries = useMemo(
    () => [...new Set(companies.map((item) => item.industry).filter(Boolean))].sort() as string[],
    [companies],
  );

  const toggleIn = <T,>(list: T[], value: T): T[] =>
    list.includes(value) ? list.filter((item) => item !== value) : [...list, value];

  const blocked = Object.entries(audience.blockedTally) as [BlockReason, number][];
  const manualEdits = (filter.includeIds?.length ?? 0) + (filter.excludeIds?.length ?? 0);

  /* The contacts this filter found that are held back for one reason only:
     nobody has approved them yet. A database built from mailbox history
     arrives entirely in this state, so without a way to clear it in bulk the
     tool cannot send to anyone. */
  const awaitingApproval = useMemo(
    () => audience.rows.filter((row) => row.blocked === "unverified"),
    [audience.rows],
  );

  const [confirming, setConfirming] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approved, setApproved] = useState<number | null>(null);
  const [approveError, setApproveError] = useState<string | null>(null);

  const approve = async () => {
    setApproving(true);
    setApproveError(null);
    try {
      const count = await repo.verifyContacts(awaitingApproval.map((row) => row.contact.id));
      await onContactsChanged();
      setApproved(count);
      setConfirming(false);
    } catch (problem: unknown) {
      setApproveError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setApproving(false);
    }
  };

  return (
    <div className="stack">
      <div className="audience-bar">
        <div>
          <div className="audience-bar__count">{audience.recipients.length.toLocaleString()}</div>
          <div className="audience-bar__label">will receive this</div>
        </div>

        <div className="audience-bar__divider" />

        <div className="audience-bar__stat">
          <span className="audience-bar__value">{audience.matched.toLocaleString()}</span>
          <span className="audience-bar__label">match the filter</span>
        </div>

        <div className="audience-bar__stat">
          <span className="audience-bar__value">{audience.byCountry.length}</span>
          <span className="audience-bar__label">
            {audience.byCountry.length === 1 ? "country" : "countries"}
          </span>
        </div>

        <div className="audience-bar__stat">
          <span className="audience-bar__value">
            {(audience.matched - audience.recipients.length).toLocaleString()}
          </span>
          <span className="audience-bar__label">held back</span>
        </div>

        <div className="audience-bar__spacer" />

        <Button variant="primary" onClick={onNext} disabled={audience.recipients.length === 0}>
          Write the message
          <ArrowRight size={16} strokeWidth={2} />
        </Button>
      </div>

      <Card
        title="Region"
        action={
          filter.countryCodes.length > 0 ? (
            <button className="card__action" onClick={() => setFilter({ countryCodes: [] })}>
              Clear
            </button>
          ) : (
            <span className="table__sub">Nothing selected means every country</span>
          )
        }
      >
        {regions.length === 0 ? (
          <EmptyState title="No countries in the database yet" />
        ) : (
          <div className="region-grid">
            {regions.map((region) => {
              const on = filter.countryCodes.includes(region.code);
              return (
                <button
                  key={region.code}
                  type="button"
                  className={on ? "region is-on" : "region"}
                  onClick={() => setFilter({ countryCodes: toggleIn(filter.countryCodes, region.code) })}
                  aria-pressed={on}
                >
                  <span className="region__check" aria-hidden>
                    <Check size={13} strokeWidth={3} />
                  </span>
                  <span className="region__body">
                    <span className="region__name">{region.name}</span>
                    <span className="region__count">
                      {region.code} · {region.count.toLocaleString()} contacts
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </Card>

      <div className="split">
        <Card title="Narrow it down">
          <div className="field-stack">
            <div className="field">
              <span className="field__label">Relationship so far</span>
              <div className="chips">
                {TARGETABLE.map((status) => (
                  <button
                    key={status}
                    type="button"
                    className={filter.statuses.includes(status) ? "chip is-on" : "chip"}
                    onClick={() => setFilter({ statuses: toggleIn(filter.statuses, status) })}
                  >
                    {STATUS_LABELS[status]}
                  </button>
                ))}
              </div>
              <span className="field__hint">
                Buyers who have replied are never included — the sales team owns those
                conversations.
              </span>
            </div>

            <div className="field">
              <span className="field__label">Seniority</span>
              <div className="chips">
                {ROLES.map((role) => (
                  <button
                    key={role.value}
                    type="button"
                    className={filter.rolePriorities.includes(role.value) ? "chip is-on" : "chip"}
                    onClick={() =>
                      setFilter({ rolePriorities: toggleIn(filter.rolePriorities, role.value) })
                    }
                  >
                    {role.label}
                  </button>
                ))}
              </div>
            </div>

            {industries.length > 0 && (
              <div className="field">
                <span className="field__label">Industry</span>
                <div className="chips">
                  {industries.map((industry) => (
                    <button
                      key={industry}
                      type="button"
                      className={filter.industries.includes(industry) ? "chip is-on" : "chip"}
                      onClick={() => setFilter({ industries: toggleIn(filter.industries, industry) })}
                    >
                      {industry}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="field-row">
              <div className="field">
                <span className="field__label">Last contacted</span>
                <select
                  className="field__select"
                  value={filter.notContactedInDays?.toString() ?? ""}
                  onChange={(event) =>
                    setFilter({
                      notContactedInDays: event.target.value
                        ? Number(event.target.value)
                        : undefined,
                    })
                  }
                >
                  {QUIET_PERIODS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <span className="field__label">Search</span>
                <input
                  className="field__input"
                  placeholder="Name, email or company"
                  value={filter.search ?? ""}
                  onChange={(event) => setFilter({ search: event.target.value })}
                />
              </div>
            </div>

            <div>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={filter.verifiedOnly}
                  onChange={(event) => setFilter({ verifiedOnly: event.target.checked })}
                />
                <span>
                  <span className="toggle__label">Verified contacts only</span>
                  <span className="toggle__hint">
                    An unverified address has not been checked by a person. Sending to one
                    risks a bounce, which damages the sending domain for everyone else.
                  </span>
                </span>
              </label>

              <label className="toggle">
                <input
                  type="checkbox"
                  checked={filter.buyingRolesOnly}
                  onChange={(event) => setFilter({ buyingRolesOnly: event.target.checked })}
                />
                <span>
                  <span className="toggle__label">Buying roles only</span>
                  <span className="toggle__hint">
                    Sourcing, merchandising and purchasing titles — the people who can
                    actually place an order.
                  </span>
                </span>
              </label>
            </div>
          </div>
        </Card>

        <div className="stack">
          <Card title="Where it lands">
            {audience.byCountry.length === 0 ? (
              <p className="table__sub">Nobody is selected yet.</p>
            ) : (
              audience.byCountry.map((country) => (
                <div className="kv" key={country.code}>
                  <span className="kv__k">
                    <span className="flag">
                      <span className="flag__code">{country.code}</span>
                      {country.name}
                    </span>
                  </span>
                  <span className="kv__v">{country.count.toLocaleString()}</span>
                </div>
              ))
            )}
          </Card>

          <Card title="Held back, and why">
            {blocked.length === 0 ? (
              <p className="table__sub">
                Everyone matching these filters can be contacted.
              </p>
            ) : (
              blocked
                .sort(([, a], [, b]) => b - a)
                .map(([reason, count]) => (
                  <div className="kv" key={reason}>
                    <span className="kv__k">{BLOCK_LABELS[reason]}</span>
                    <span className="kv__v">{count.toLocaleString()}</span>
                  </div>
                ))
            )}

            {awaitingApproval.length > 0 && (
              <div className="approve">
                <p className="approve__text">
                  <ShieldCheck size={15} strokeWidth={2} />
                  <span>
                    <strong>
                      {awaitingApproval.length.toLocaleString()}{" "}
                      {awaitingApproval.length === 1 ? "contact is" : "contacts are"} held
                      back only because nobody has approved{" "}
                      {awaitingApproval.length === 1 ? "them" : "them"} yet.
                    </strong>{" "}
                    Everyone found in our own mailbox history starts this way. Approving
                    marks them as checked and lets this and every later broadcast reach
                    them — so read the list below before you do it.
                  </span>
                </p>

                {approveError && <p className="approve__error">{approveError}</p>}

                {confirming ? (
                  <div className="approve__row">
                    <span className="approve__ask">
                      Approve {awaitingApproval.length.toLocaleString()} contacts for
                      sending?
                    </span>
                    <Button
                      variant="primary"
                      onClick={() => void approve()}
                      disabled={approving}
                    >
                      {approving ? "Approving…" : "Yes, approve"}
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirming(false)} disabled={approving}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button onClick={() => setConfirming(true)}>
                    <Check size={15} strokeWidth={2} />
                    Approve these {awaitingApproval.length.toLocaleString()} for sending
                  </Button>
                )}
              </div>
            )}

            {approved !== null && awaitingApproval.length === 0 && (
              <p className="approve__done">
                {approved.toLocaleString()} contacts approved. They are in the audience
                now.
              </p>
            )}
          </Card>
        </div>
      </div>

      <Card
        title="Recipients"
        action={
          <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center" }}>
            {manualEdits > 0 && (
              <span className="table__sub">
                {manualEdits} changed by hand
              </span>
            )}
            <Button
              variant="ghost"
              onClick={() => onChange({ audience: clearManualSelection(filter) })}
              title="Undo every tick and untick"
            >
              <RotateCcw size={15} strokeWidth={2} />
              Select all
            </Button>
            <Button
              variant="ghost"
              onClick={() => onChange({ audience: deselectAll(filter, audience) })}
            >
              Select none
            </Button>
          </div>
        }
        flushBody
      >
        {audience.rows.length === 0 ? (
          <EmptyState
            icon={Users}
            title="Nobody matches these filters"
            hint="Widen the region or relax the filters above."
          />
        ) : (
          <div className="recipients table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 40 }} />
                  <th>Contact</th>
                  <th>Company</th>
                  <th>Country</th>
                  <th>Relationship</th>
                  <th>Last contacted</th>
                </tr>
              </thead>
              <tbody>
                {audience.rows.map((row) => (
                  <tr key={row.contact.id} className={row.blocked ? "row-blocked" : undefined}>
                    <td>
                      <input
                        type="checkbox"
                        className="tick"
                        checked={row.selected}
                        disabled={Boolean(row.blocked)}
                        title={row.blocked ? BLOCK_LABELS[row.blocked] : "Include in this send"}
                        onChange={(event) =>
                          onChange({
                            audience: toggleContact(filter, row.contact.id, event.target.checked),
                          })
                        }
                      />
                    </td>
                    <td>
                      <div className="table__primary">
                        {row.contact.name ?? row.contact.email}
                      </div>
                      <div className="table__sub">
                        {row.contact.name ? row.contact.email : "Shared inbox"}
                      </div>
                    </td>
                    <td>
                      <div>{row.company?.name ?? "—"}</div>
                      <div className="table__sub">{row.contact.designation ?? ""}</div>
                    </td>
                    <td>
                      <span className="flag__code">{row.company?.countryCode ?? "??"}</span>
                    </td>
                    <td>
                      {row.blocked ? (
                        <Badge tone="rose">{BLOCK_SHORT[row.blocked]}</Badge>
                      ) : (
                        <StatusBadge status={row.contact.status} />
                      )}
                    </td>
                    <td className="table__sub">
                      {row.contact.lastTouchAt
                        ? new Date(row.contact.lastTouchAt).toLocaleDateString("en-GB")
                        : "Never"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
