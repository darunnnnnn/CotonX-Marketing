import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  Clock,
  Globe2,
  Mail,
  Send,
  ShieldCheck,
} from "lucide-react";
import { Card } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { repo } from "../../lib/domain/repository";
import { buildRecipients, readinessProblems, renderMessage } from "../../lib/campaign/broadcast";
import { describeFilter } from "../../lib/campaign/audience";
import type { Audience } from "../../lib/campaign/audience";
import { sendBroadcast } from "../../lib/sending/broadcastSender";
import type { SendProgress } from "../../lib/sending/broadcastSender";
import { providerProblems, readSendingStatus, runSendNow } from "../../lib/sending/serverSend";
import type { ProviderAvailability } from "../../lib/sending/serverSend";
import { supabaseConfigured } from "../../lib/supabase";
import { COUNTRY_BY_CODE, formatInZone, nextSendSlot } from "../../lib/domain/countries";
import type { Broadcast, Company, Contact, SendProvider } from "../../lib/domain/types";

type Props = {
  broadcast: Broadcast;
  audience: Audience;
  contacts: Contact[];
  companies: Company[];
  onChange: (changes: Partial<Broadcast>) => void;
  onBack: () => void;
};

export function ReviewStep({ broadcast, audience, contacts, companies, onChange, onBack }: Props) {
  const navigate = useNavigate();
  const [progress, setProgress] = useState<SendProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const [starting, setStarting] = useState(false);
  const [available, setAvailable] = useState<ProviderAvailability>({
    resend: false,
    gmail: false,
  });

  /* Which providers have keys is known only to the server, since that is
     where the keys are. Asked once, on arrival at this step. */
  useEffect(() => {
    if (!supabaseConfigured) return;
    let live = true;
    void readSendingStatus().then((status) => {
      if (live) setAvailable(status.available);
    });
    return () => {
      live = false;
    };
  }, []);

  const recipients = audience.recipients;

  /* With no Supabase project there is no server to hand a send to, so the
     old in-browser simulation is still the right behaviour: the whole app is
     running on seed data in that mode. */
  const serverSide = supabaseConfigured;

  const problems = [
    ...readinessProblems(broadcast, recipients.length),
    ...(serverSide ? providerProblems(broadcast, available) : []),
  ];

  const willSimulate = !serverSide || !available[broadcast.provider ?? "resend"];

  const sample = recipients[0];
  const preview = sample
    ? renderMessage(broadcast, sample.contact, sample.company)
    : { subject: broadcast.subject, body: broadcast.body };

  /**
   * Writes the broadcast and freezes the audience into recipient rows.
   *
   * Saved as a draft first in every case, because replaceRecipients refuses
   * to touch the list of a broadcast that has started — correctly, since by
   * then the list is history with engagement counters hanging off it. The
   * status is set to its real value afterwards, once the rows exist.
   */
  const freeze = async (): Promise<Broadcast> => {
    const draft: Broadcast = { ...broadcast, status: "draft" };
    await repo.saveBroadcast(draft);
    await repo.replaceRecipients(draft.id, buildRecipients(draft, audience));
    return draft;
  };

  const sendNow = async () => {
    setError(null);

    if (!serverSide) {
      setProgress({ total: recipients.length, attempted: 0, sent: 0, failed: 0 });
      try {
        const draft = await freeze();
        await sendBroadcast(draft, contacts, companies, setProgress);
        navigate(`/broadcasts/${draft.id}`);
      } catch (problem: unknown) {
        setError(problem instanceof Error ? problem.message : String(problem));
        setProgress(null);
      }
      return;
    }

    setStarting(true);
    try {
      const draft = await freeze();

      /* Marked as sending before the worker is told, so that if this request
         is lost the scheduler picks the broadcast up within the minute
         anyway. The send does not depend on this call succeeding. */
      await repo.saveBroadcast({
        ...draft,
        status: "sending",
        startedAt: new Date().toISOString(),
      });

      await runSendNow(draft.id);
      navigate(`/broadcasts/${draft.id}`);
    } catch (problem: unknown) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setStarting(false);
    }
  };

  const schedule = async () => {
    setError(null);
    setScheduling(true);
    try {
      const draft = await freeze();
      await repo.saveBroadcast({
        ...draft,
        status: "scheduled",
        scheduledAt: broadcast.scheduledAt,
      });
      navigate("/broadcasts");
    } catch (problem: unknown) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setScheduling(false);
    }
  };

  const ready = problems.length === 0;
  const sending = progress !== null;
  const percent = progress && progress.total > 0
    ? Math.round((progress.attempted / progress.total) * 100)
    : 0;

  /* When the send window is respected, the first and last messages go at
     different times. Showing the spread stops it looking like a failure when
     nothing has sent to Mexico an hour later. */
  const windowSpread = (() => {
    if (!broadcast.respectSendWindow) return null;
    const slots = audience.byCountry
      .map((country) => ({ code: country.code, at: nextSendSlot(country.code, new Date()) }))
      .sort((a, b) => a.at.getTime() - b.at.getTime());
    if (slots.length === 0) return null;
    return { first: slots[0], last: slots[slots.length - 1] };
  })();

  return (
    <div className="split">
      <div className="stack">
        {willSimulate && (
          <div className="notice notice--warn">
            <AlertTriangle size={16} strokeWidth={2} />
            <span>
              <strong>Nothing will actually be delivered.</strong>{" "}
              {serverSide
                ? "Neither sending route has its credentials on the server yet, so this runs as " +
                  "a simulation: every recipient is recorded and the report is complete, but no " +
                  "message leaves the building. Channels shows what is missing."
                : "This app is running on seed data with no Supabase project, so there is no " +
                  "server to send from. The send runs end to end as a simulation."}
            </span>
          </div>
        )}

        {error && (
          <div className="notice notice--stop">
            <AlertTriangle size={16} strokeWidth={2} />
            <span>{error}</span>
          </div>
        )}

        <Card title="What will go out">
          <div className="email-preview">
            <div className="email-preview__head">
              <div className="email-preview__from">
                {broadcast.fromName || "Your company"} &lt;{broadcast.fromEmail || "not set"}&gt;
                {" → "}
                {recipients.length.toLocaleString()} recipients
              </div>
              <div className="email-preview__subject">{preview.subject || "(no subject)"}</div>
            </div>
            <pre className="email-preview__body">{preview.body || "(empty message)"}</pre>
          </div>
        </Card>

        {serverSide && (
          <Card title="How it goes out">
            <p className="field__hint" style={{ marginTop: 0 }}>
              Two routes, and the choice matters more than it looks. It decides whose
              reputation is at stake if a campaign goes badly.
            </p>

            <div className="route-choice">
              <ProviderOption
                id="gmail"
                icon={<Mail size={18} strokeWidth={2} />}
                title="From one of our mailboxes"
                chosen={broadcast.provider === "gmail"}
                configured={available.gmail}
                disabled={sending || starting}
                onChoose={() =>
                  onChange({
                    provider: "gmail",
                    sendingMailbox: broadcast.sendingMailbox ?? broadcast.fromEmail,
                  })
                }
              >
                Sent as a real cotonex.com mailbox, so it arrives from the address the
                buyer has always replied to and their reply lands back in that inbox.
                Best for people who already know us. Google caps this near{" "}
                <strong>2,000 recipients a day</strong>, and a run of spam complaints
                would damage cotonex.com itself — the domain your live customer mail
                uses.
              </ProviderOption>

              <ProviderOption
                id="resend"
                icon={<Globe2 size={18} strokeWidth={2} />}
                title="Through the sending subdomain"
                chosen={broadcast.provider === "resend"}
                configured={available.resend}
                disabled={sending || starting}
                onChoose={() => onChange({ provider: "resend" })}
              >
                Sent through Resend on its own verified subdomain. Built for volume, and
                a complaint hurts that subdomain rather than the domain the business runs
                on. Delivery and bounce notifications come back automatically, which is
                how you find out an address has gone bad.
              </ProviderOption>
            </div>

            {broadcast.provider === "gmail" && (
              <div className="field" style={{ marginTop: "var(--s-4)" }}>
                <label className="field__label" htmlFor="bc-mailbox">
                  Sent as
                </label>
                <input
                  id="bc-mailbox"
                  className="field__input"
                  type="email"
                  placeholder="reyvanth@cotonex.com"
                  value={broadcast.sendingMailbox ?? broadcast.fromEmail ?? ""}
                  disabled={sending || starting}
                  onChange={(event) =>
                    onChange({ sendingMailbox: event.target.value, fromEmail: event.target.value })
                  }
                />
                <span className="field__hint">
                  Any cotonex.com mailbox. Google sends as the mailbox it impersonates
                  whatever the header says, so this is also the from address.
                </span>
              </div>
            )}
          </Card>
        )}

        <Card title="Sending options">
          <label className="toggle">
            <input
              type="checkbox"
              checked={broadcast.respectSendWindow}
              disabled={sending}
              onChange={(event) => onChange({ respectSendWindow: event.target.checked })}
            />
            <span>
              <span className="toggle__label">Send inside each market&rsquo;s working hours</span>
              <span className="toggle__hint">
                A message arriving at 3am local time is read, if at all, on a crowded
                morning inbox. With this on, each country gets it at a sensible local
                hour instead of everyone at once.
              </span>
            </span>
          </label>

          <label className="toggle">
            <input
              type="checkbox"
              checked={broadcast.trackOpens}
              disabled={sending}
              onChange={(event) => onChange({ trackOpens: event.target.checked })}
            />
            <span>
              <span className="toggle__label">Track opens</span>
              <span className="toggle__hint">
                Counted with a tracking pixel. Many business mail clients block images,
                so the real open rate is always somewhat higher than the measured one.
              </span>
            </span>
          </label>

          <label className="toggle">
            <input
              type="checkbox"
              checked={broadcast.trackClicks}
              disabled={sending}
              onChange={(event) => onChange({ trackClicks: event.target.checked })}
            />
            <span>
              <span className="toggle__label">Track clicks</span>
              <span className="toggle__hint">
                Links are rewritten so each click is attributed to a recipient. This is
                the reliable engagement signal — treat it ahead of opens.
              </span>
            </span>
          </label>
        </Card>

        {sending ? (
          <Card title="Sending">
            <div className="sending">
              <div className="sending__bar">
                <div className="sending__fill" style={{ width: `${percent}%` }} />
              </div>
              <div className="sending__line">
                <span>
                  {progress.attempted.toLocaleString()} of {progress.total.toLocaleString()}
                  {progress.current ? ` · ${progress.current}` : ""}
                </span>
                <span>
                  {progress.sent.toLocaleString()} sent
                  {progress.failed > 0 && ` · ${progress.failed.toLocaleString()} failed`}
                </span>
              </div>
            </div>
          </Card>
        ) : (
          <>
            {problems.length > 0 && (
              <div className="notice notice--stop">
                <AlertTriangle size={16} strokeWidth={2} />
                <span>
                  <strong>Not ready to send:</strong>
                  <ul style={{ margin: "var(--s-2) 0 0", paddingLeft: "1.1em", listStyle: "disc" }}>
                    {problems.map((problem) => (
                      <li key={problem}>{problem}</li>
                    ))}
                  </ul>
                </span>
              </div>
            )}

            <Card title="Send it">
              <div className="field-stack">
                <div className="field-row">
                  <div className="field">
                    <label className="field__label" htmlFor="bc-when">
                      Or schedule it for
                    </label>
                    <input
                      id="bc-when"
                      className="field__input"
                      type="datetime-local"
                      value={broadcast.scheduledAt ? broadcast.scheduledAt.slice(0, 16) : ""}
                      onChange={(event) =>
                        onChange({
                          scheduledAt: event.target.value
                            ? new Date(event.target.value).toISOString()
                            : undefined,
                        })
                      }
                    />
                    <span className="field__hint">
                      A scheduled broadcast is queued with its recipients frozen, and
                      goes out when the send worker next runs — which it does every
                      minute, on the server, whether or not anyone is logged in.
                    </span>
                  </div>
                </div>

                {serverSide && (
                  <p className="field__hint">
                    Sending happens on the server, a batch at a time, and keeps going on
                    its own. You can close this tab — the report shows progress whenever
                    you come back to it.
                  </p>
                )}

                <div style={{ display: "flex", gap: "var(--s-3)", flexWrap: "wrap" }}>
                  <Button
                    variant="primary"
                    onClick={() => void sendNow()}
                    disabled={!ready || starting}
                  >
                    <Send size={16} strokeWidth={2} />
                    {starting
                      ? "Starting…"
                      : `Send to ${recipients.length.toLocaleString()} buyers`}
                  </Button>
                  <Button
                    onClick={() => void schedule()}
                    disabled={!ready || !broadcast.scheduledAt || scheduling || starting}
                  >
                    <CalendarClock size={16} strokeWidth={2} />
                    {scheduling ? "Scheduling…" : "Schedule"}
                  </Button>
                  <Button variant="ghost" onClick={onBack} disabled={sending}>
                    <ArrowLeft size={16} strokeWidth={2} />
                    Back
                  </Button>
                </div>
              </div>
            </Card>
          </>
        )}
      </div>

      <div className="stack">
        <Card title="Audience">
          <div className="kv">
            <span className="kv__k">Recipients</span>
            <span className="kv__v">{recipients.length.toLocaleString()}</span>
          </div>
          <div className="kv">
            <span className="kv__k">Countries</span>
            <span className="kv__v">{audience.byCountry.length}</span>
          </div>
          <div className="kv">
            <span className="kv__k">Held back</span>
            <span className="kv__v">
              {(audience.matched - recipients.length).toLocaleString()}
            </span>
          </div>
          <p className="field__hint" style={{ marginTop: "var(--s-3)" }}>
            {describeFilter(broadcast.audience)}
          </p>
        </Card>

        {windowSpread && (
          <Card title="When it lands">
            <div className="kv">
              <span className="kv__k">
                <span className="flag">
                  <Clock size={14} strokeWidth={2} color="var(--c-text-muted)" />
                  First ({windowSpread.first.code})
                </span>
              </span>
              <span className="kv__v">
                {formatInZone(windowSpread.first.code, windowSpread.first.at)}
              </span>
            </div>
            <div className="kv">
              <span className="kv__k">
                <span className="flag">
                  <Clock size={14} strokeWidth={2} color="var(--c-text-muted)" />
                  Last ({windowSpread.last.code})
                </span>
              </span>
              <span className="kv__v">
                {formatInZone(windowSpread.last.code, windowSpread.last.at)}
              </span>
            </div>
            <p className="field__hint" style={{ marginTop: "var(--s-3)" }}>
              Each time is local to that market
              {COUNTRY_BY_CODE.get(windowSpread.first.code)?.timeZone
                ? ` (${COUNTRY_BY_CODE.get(windowSpread.first.code)?.timeZone} and others)`
                : ""}
              .
            </p>
          </Card>
        )}

        <Card title="Breakdown">
          {audience.byCountry.map((country) => (
            <div className="kv" key={country.code}>
              <span className="kv__k">
                <span className="flag">
                  <span className="flag__code">{country.code}</span>
                  {country.name}
                </span>
              </span>
              <span className="kv__v">{country.count.toLocaleString()}</span>
            </div>
          ))}
        </Card>

        <Card title="Guardrails">
          <p className="notice notice--stop" style={{ padding: "var(--s-3) var(--s-4)" }}>
            <ShieldCheck size={16} strokeWidth={2} />
            <span>
              Anyone who has replied, unsubscribed, bounced or been marked do-not-contact
              was removed from this audience automatically and cannot be ticked back in.
            </span>
          </p>
          <div style={{ marginTop: "var(--s-3)", display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
            <Badge tone={broadcast.trackOpens ? "violet" : "neutral"}>
              {broadcast.trackOpens ? "Opens tracked" : "Opens not tracked"}
            </Badge>
            <Badge tone={broadcast.trackClicks ? "teal" : "neutral"}>
              {broadcast.trackClicks ? "Clicks tracked" : "Clicks not tracked"}
            </Badge>
          </div>
        </Card>
      </div>
    </div>
  );
}

/**
 * One of the two routes out, as a card you pick rather than a line in a
 * dropdown.
 *
 * A dropdown would be smaller and would hide the only thing that matters:
 * that these two choices put different reputations at risk. Each says what it
 * costs, and says plainly when it is not configured — an option that looks
 * available but silently simulates is worse than one that admits it.
 */
function ProviderOption({
  icon,
  title,
  chosen,
  configured,
  disabled,
  onChoose,
  children,
}: {
  id: SendProvider;
  icon: React.ReactNode;
  title: string;
  chosen: boolean;
  configured: boolean;
  disabled: boolean;
  onChoose: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className={`route${chosen ? " route--chosen" : ""}`}
      onClick={onChoose}
      disabled={disabled}
      aria-pressed={chosen}
    >
      <span className="route__head">
        <span className="route__icon">{icon}</span>
        <span className="route__title">{title}</span>
        <Badge tone={configured ? "teal" : "neutral"}>
          {configured ? "Ready" : "Not configured"}
        </Badge>
      </span>
      <span className="route__body">{children}</span>
    </button>
  );
}
