import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Check, Loader2, Save } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { repo } from "../../lib/domain/repository";
import { broadcastTablesMissing } from "../../lib/domain/broadcastRepository";
import { MigrationNotice } from "./MigrationNotice";
import { resolveAudience } from "../../lib/campaign/audience";
import type { IntelligenceIndex } from "../../lib/campaign/audience";
import { loadMarketingAudience, loadMarketingIntelligence } from "../../lib/marketing/audienceSource";
import { EMPTY_AUDIENCE } from "../../lib/domain/types";
import type { Broadcast, Company, Contact, Suppression } from "../../lib/domain/types";
import { AudienceStep } from "./AudienceStep";
import { ComposeStep } from "./ComposeStep";
import { ReviewStep } from "./ReviewStep";
import "../../styles/table.css";
import "./broadcasts.css";

const STEPS = [
  { label: "Audience", hint: "Who receives it" },
  { label: "Message", hint: "What it says" },
  { label: "Review & send", hint: "Check, then send" },
] as const;

function blankBroadcast(): Broadcast {
  return {
    /* A real UUID, because Postgres will store it as one. */
    id: crypto.randomUUID(),
    name: "",
    subject: "",
    body: "",
    status: "draft",
    channel: "email",
    audience: { ...EMPTY_AUDIENCE },
    respectSendWindow: true,
    trackOpens: true,
    trackClicks: true,
    simulated: false,
    createdAt: new Date().toISOString(),
  };
}

export function BroadcastBuilder() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [broadcast, setBroadcast] = useState<Broadcast>(blankBroadcast);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [suppressions, setSuppressions] = useState<Suppression[]>([]);
  /* What the mailbox scan worked out about each address. Loaded once with
     the contacts: it feeds the opt-out block, the personalisation preview
     and the coverage warning, and all three have to agree. */
  const [intelligence, setIntelligence] = useState<IntelligenceIndex>(new Map());
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;

    void (async () => {
      /* Contacts and companies come from the extracted buyers now, not from
         the old contacts table: a send drawn from there reached the old list
         and never the twelve thousand buyers found in the mailboxes.
         Suppressions stay where they are, since unsubscribes and bounces are
         recorded by this app's own sending. */
      const [audienceRows, suppressionRows] = await Promise.all([
        loadMarketingAudience(),
        repo.listSuppressions(),
      ]);
      if (!live) return;
      const contactRows = audienceRows.contacts;
      setContacts(contactRows);
      setCompanies(audienceRows.companies);
      setSuppressions(suppressionRows);

      /* Deliberately not awaited with the three above: a slow or failing
         lookup must not hold up the audience screen. The fields it fills
         appear as soon as it lands, and fall back until then. */
      void loadMarketingIntelligence(contactRows.map((row) => row.email))
        .then((found) => {
          if (live) setIntelligence(found);
        })
        .catch(() => {
          /* Already logged in the loader. A send without it is a send with
             fallbacks, not a broken one. */
        });

      if (id) {
        const existing = await repo.getBroadcast(id);
        if (!live) return;
        if (existing) setBroadcast(existing);
        else setError("That broadcast no longer exists.");
      }
      setLoading(false);
    })().catch((problem: unknown) => {
      if (live) {
        setError(problem instanceof Error ? problem.message : String(problem));
        setLoading(false);
      }
    });

    return () => {
      live = false;
    };
  }, [id]);

  /* The whole point of the audience step: every filter change recounts
     instantly, in the browser, against the contacts already loaded. */
  const audience = useMemo(
    () =>
      resolveAudience(
        broadcast.audience,
        contacts,
        companies,
        suppressions,
        /* The clock stays inside resolveAudience. Reading it here would be
           an impure call in render, and the only filter it feeds — "not
           contacted in N days" — does not need millisecond agreement. */
        undefined,
        intelligence,
      ),
    [broadcast.audience, contacts, companies, suppressions, intelligence],
  );

  /* Approving contacts for sending changes rows this screen is holding in
     memory, so it has to re-read them. Only the contacts: approving cannot
     change a company or a suppression. */
  const reloadContacts = useCallback(async () => {
    setContacts((await loadMarketingAudience()).contacts);
  }, []);

  const patch = useCallback((changes: Partial<Broadcast>) => {
    setBroadcast((current) => ({ ...current, ...changes }));
    setSavedAt(null);
  }, []);

  const saveDraft = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      /* A draft needs a name to be findable in the list later; one is given
         rather than refusing the save and losing the work. */
      const named: Broadcast = broadcast.name.trim()
        ? broadcast
        : { ...broadcast, name: "Untitled broadcast" };

      await repo.saveBroadcast(named);
      setBroadcast(named);
      setSavedAt(new Date().toISOString());
      /* The URL moves to the edit route so a reload does not start over. */
      if (!id) navigate(`/broadcasts/${named.id}/edit`, { replace: true });
    } catch (problem: unknown) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setSaving(false);
    }
  }, [broadcast, id, navigate]);

  if (error && broadcastTablesMissing(error)) {
    return <MigrationNotice detail={error} />;
  }

  if (loading) {
    return (
      <Card>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--s-3)" }}>
          <Loader2 size={16} className="spin" />
          Loading the buyer database…
        </div>
      </Card>
    );
  }

  const nameForHeading = broadcast.name.trim() || "New broadcast";

  return (
    <div className="page">
      <div className="row-between">
        <div>
          <h2 style={{ fontSize: "var(--fs-xl)" }}>{nameForHeading}</h2>
          <p className="table__sub">
            One message to a selected audience — pick who, write it, send it.
          </p>
        </div>
        <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center" }}>
          {savedAt && (
            <span className="table__sub">
              Saved {new Date(savedAt).toLocaleTimeString("en-GB", { timeStyle: "short" })}
            </span>
          )}
          <Button onClick={() => void saveDraft()} disabled={saving}>
            <Save size={16} strokeWidth={2} />
            {saving ? "Saving…" : "Save draft"}
          </Button>
        </div>
      </div>

      {error && (
        <div className="notice notice--stop">
          <span>{error}</span>
        </div>
      )}

      <nav className="stepper" aria-label="Broadcast steps">
        {STEPS.map((item, index) => (
          <button
            key={item.label}
            type="button"
            className={[
              "stepper__item",
              index === step && "is-active",
              index < step && "is-done",
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={() => setStep(index)}
          >
            <span className="stepper__num">
              {index < step ? <Check size={14} strokeWidth={3} /> : index + 1}
            </span>
            <span>
              <span className="stepper__label">{item.label}</span>
              <span className="stepper__hint">
                {index === 0 ? `${audience.recipients.length} selected` : item.hint}
              </span>
            </span>
          </button>
        ))}
      </nav>

      {step === 0 && (
        <AudienceStep
          broadcast={broadcast}
          audience={audience}
          companies={companies}
          contacts={contacts}
          onChange={patch}
          onContactsChanged={reloadContacts}
          onNext={() => setStep(1)}
        />
      )}

      {step === 1 && (
        <ComposeStep
          broadcast={broadcast}
          audience={audience}
          onChange={patch}
          onBack={() => setStep(0)}
          onNext={() => setStep(2)}
        />
      )}

      {step === 2 && (
        <ReviewStep
          broadcast={broadcast}
          audience={audience}
          contacts={contacts}
          companies={companies}
          onChange={patch}
          onBack={() => setStep(1)}
        />
      )}
    </div>
  );
}
