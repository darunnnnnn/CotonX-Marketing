/**
 * Correcting what the extraction got wrong.
 *
 * Only the fields that changed are sent, with a reason, through the database
 * function that records who changed what. A corrected field is then locked
 * against the next mailbox scan, which is said on the form so nobody is
 * surprised later when a rescan does not "update" it.
 */

import { useState } from "react";
import { History, Lock, X } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { correctBuyer } from "../../lib/marketing/buyers";
import type { BuyerChange, BuyerCorrection, MarketingBuyer } from "../../lib/marketing/buyers";
import { STAGE_LABELS, STAGE_ORDER } from "../../lib/ingestion/trade";
import type { BuyerStage } from "../../lib/ingestion/trade";
import { date } from "./buyerFormat";

type Draft = {
  stage: string;
  stage_reason: string;
  next_action: string;
  next_action_owner: string;
  follow_up_at: string;
  merchandiser: string;
  full_name: string;
  designation: string;
  department: string;
  phone: string;
  whatsapp: string;
  is_buyer: string;
  not_buyer_reason: string;
  opted_out: boolean;
  opt_out_evidence: string;
};

const fromBuyer = (b: MarketingBuyer): Draft => ({
  stage: b.stage ?? "",
  stage_reason: b.stage_reason ?? "",
  next_action: b.next_action ?? "",
  next_action_owner: b.next_action_owner ?? "",
  follow_up_at: b.follow_up_at ? b.follow_up_at.slice(0, 10) : "",
  merchandiser: b.merchandiser ?? "",
  full_name: b.full_name ?? "",
  designation: b.designation ?? "",
  department: b.department ?? "",
  phone: b.phone ?? "",
  whatsapp: b.whatsapp ?? "",
  is_buyer: b.is_buyer === null ? "" : String(b.is_buyer),
  not_buyer_reason: b.not_buyer_reason ?? "",
  opted_out: b.opted_out === true,
  opt_out_evidence: b.opt_out_evidence ?? "",
});

const blank = (value: string) => (value.trim() ? value.trim() : null);

/* Draft back to the shape the database takes, keeping only what changed. */
function diff(before: Draft, after: Draft): BuyerCorrection {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(after) as (keyof Draft)[]) {
    if (before[key] === after[key]) continue;
    const value = after[key];
    if (key === "opted_out") out[key] = value;
    else if (key === "is_buyer") out[key] = value === "" ? null : value === "true";
    else if (key === "follow_up_at") out[key] = value ? new Date(`${value}T09:00:00`).toISOString() : null;
    else out[key] = blank(value as string);
  }
  return out as BuyerCorrection;
}

export function CorrectBuyer({
  buyer,
  onClose,
  onSaved,
}: {
  buyer: MarketingBuyer;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [initial] = useState(() => fromBuyer(buyer));
  const [draft, setDraft] = useState(initial);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const changes = diff(initial, draft);
  const count = Object.keys(changes).length;
  const locked = new Set(buyer.locked_fields ?? []);

  const field = (key: keyof Draft) => ({
    value: draft[key] as string,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      setDraft((d) => ({ ...d, [key]: event.target.value })),
  });

  const label = (text: string, key: keyof Draft) => (
    <span className="cb-label">
      {text}
      {locked.has(key) && (
        <span className="cb-locked" title="Corrected before; scans leave it alone">
          <Lock size={11} /> corrected
        </span>
      )}
    </span>
  );

  async function save() {
    if (count === 0) return;
    if (!note.trim()) {
      setError("Say briefly why — it goes in the audit trail.");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await correctBuyer(buyer.id, changes, note);
      onSaved();
    } catch (cause) {
      setError((cause as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="cb-scrim" onClick={onClose}>
      <aside
        className="cb"
        role="dialog"
        aria-modal="true"
        aria-label="Correct buyer details"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.key === "Escape" && onClose()}
      >
        <header className="cb-head">
          <div>
            <h2>Correct details</h2>
            <p>Changes are logged with your name, and protected from being overwritten by the next scan.</p>
          </div>
          <button type="button" className="cb-x" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </header>

        <div className="cb-body">
          <fieldset>
            <legend>Status</legend>
            <label>
              {label("Stage", "stage")}
              <select {...field("stage")}>
                <option value="">— none —</option>
                {STAGE_ORDER.map((s) => (
                  <option key={s} value={s}>
                    {STAGE_LABELS[s as BuyerStage]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {label("Why this stage", "stage_reason")}
              <textarea rows={2} {...field("stage_reason")} />
            </label>
            <label>
              {label("Genuine buyer?", "is_buyer")}
              <select {...field("is_buyer")}>
                <option value="">Not decided</option>
                <option value="true">Yes, a buyer</option>
                <option value="false">No, not a buyer</option>
              </select>
            </label>
            {draft.is_buyer === "false" && (
              <label>
                {label("Why not", "not_buyer_reason")}
                <input {...field("not_buyer_reason")} />
              </label>
            )}
          </fieldset>

          <fieldset>
            <legend>Next step</legend>
            <label>
              {label("Next action", "next_action")}
              <input {...field("next_action")} />
            </label>
            <div className="cb-two">
              <label>
                {label("Whose move", "next_action_owner")}
                <select {...field("next_action_owner")}>
                  <option value="">—</option>
                  <option value="cotonex">COTONEX</option>
                  <option value="buyer">Buyer</option>
                  <option value="nobody">Nobody</option>
                </select>
              </label>
              <label>
                {label("Follow up on", "follow_up_at")}
                <input type="date" {...field("follow_up_at")} />
              </label>
            </div>
            <label>
              {label("Merchandiser", "merchandiser")}
              <input {...field("merchandiser")} />
            </label>
          </fieldset>

          <fieldset>
            <legend>Contact</legend>
            <label>
              {label("Name", "full_name")}
              <input {...field("full_name")} />
            </label>
            <div className="cb-two">
              <label>
                {label("Designation", "designation")}
                <input {...field("designation")} />
              </label>
              <label>
                {label("Department", "department")}
                <input {...field("department")} />
              </label>
            </div>
            <div className="cb-two">
              <label>
                {label("Phone", "phone")}
                <input {...field("phone")} />
              </label>
              <label>
                {label("WhatsApp", "whatsapp")}
                <input {...field("whatsapp")} />
              </label>
            </div>
          </fieldset>

          <fieldset className={draft.opted_out ? "cb-stop cb-stop--on" : "cb-stop"}>
            <legend>Do not contact</legend>
            <label className="cb-check">
              <input
                type="checkbox"
                checked={draft.opted_out}
                onChange={(event) => setDraft((d) => ({ ...d, opted_out: event.target.checked }))}
              />
              <span>This person asked not to be emailed</span>
            </label>
            {draft.opted_out && (
              <label>
                {label("Evidence", "opt_out_evidence")}
                <input placeholder="e.g. replied “please remove me” on 3 Dec" {...field("opt_out_evidence")} />
              </label>
            )}
            {initial.opted_out && !draft.opted_out && (
              <p className="cb-warn">
                You are making a buyer who asked to be left alone contactable again. Only do this if they
                asked to hear from us.
              </p>
            )}
          </fieldset>
        </div>

        <footer className="cb-foot">
          <label>
            <span className="cb-label">Reason for the change {count > 0 && <em>(required)</em>}</span>
            <input
              value={note}
              placeholder="e.g. confirmed by phone with the buyer"
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          {error && <p className="cb-error">{error}</p>}
          <div className="cb-actions">
            <span className="cb-count">
              {count === 0 ? "No changes yet" : `${count} field${count === 1 ? "" : "s"} changed`}
            </span>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" variant="primary" disabled={busy || count === 0} onClick={() => void save()}>
              {busy ? "Saving…" : "Save correction"}
            </Button>
          </div>
        </footer>
      </aside>
    </div>
  );
}

/* --------------------------------------------------------- audit log -- */

const FIELD_LABELS: Record<string, string> = {
  stage: "Stage",
  stage_reason: "Why this stage",
  next_action: "Next action",
  next_action_owner: "Whose move",
  follow_up_at: "Follow up on",
  merchandiser: "Merchandiser",
  full_name: "Name",
  designation: "Designation",
  department: "Department",
  phone: "Phone",
  whatsapp: "WhatsApp",
  opted_out: "Do not contact",
  opt_out_evidence: "Opt-out evidence",
  is_buyer: "Genuine buyer",
  not_buyer_reason: "Why not a buyer",
};

function show(field: string, value: unknown) {
  if (value === null || value === undefined || value === "") return "empty";
  if (field === "stage" && typeof value === "string") return STAGE_LABELS[value as BuyerStage] ?? value;
  if (field === "follow_up_at" && typeof value === "string") return date(value);
  if (typeof value === "boolean") return value ? "yes" : "no";
  return String(value);
}

export function ChangeLog({ changes }: { changes: BuyerChange[] }) {
  return (
    <section className="bp-card">
      <h3>
        <History size={15} /> Corrections <span className="bp-count">{changes.length}</span>
      </h3>
      {changes.length === 0 ? (
        <p className="bp-none">Nothing corrected by hand. Every value is as the extraction read it.</p>
      ) : (
        <ol className="cl">
          {changes.map((c) => (
            <li key={c.id}>
              <div className="cl-what">
                <b>{FIELD_LABELS[c.field] ?? c.field}</b>
                <span className="cl-old">{show(c.field, c.old_value)}</span>
                <span aria-hidden>→</span>
                <span className="cl-new">{show(c.field, c.new_value)}</span>
              </div>
              <div className="cl-who">
                {c.changed_by ?? "unknown"} · {new Date(c.changed_at).toLocaleString()}
                {c.note && <> · “{c.note}”</>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
