import { useState } from "react";
import { useNavigate } from "react-router";
import { AlertTriangle, ArrowLeft, CalendarClock, Clock, Send, ShieldCheck } from "lucide-react";
import { Card } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { repo } from "../../lib/domain/repository";
import { buildRecipients, readinessProblems, renderMessage } from "../../lib/campaign/broadcast";
import { describeFilter } from "../../lib/campaign/audience";
import type { Audience } from "../../lib/campaign/audience";
import { sendBroadcast } from "../../lib/sending/broadcastSender";
import type { SendProgress } from "../../lib/sending/broadcastSender";
import { activeProvider, sendingBlockers } from "../../lib/sending/provider";
import { COUNTRY_BY_CODE, formatInZone, nextSendSlot } from "../../lib/domain/countries";
import type { Broadcast, Company, Contact } from "../../lib/domain/types";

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

  const recipients = audience.recipients;
  const problems = readinessProblems(broadcast, recipients.length);
  const blockers = sendingBlockers();
  const configured = activeProvider.configured();

  const sample = recipients[0];
  const preview = sample
    ? renderMessage(broadcast, sample.contact, sample.company)
    : { subject: broadcast.subject, body: broadcast.body };

  /* Freezing the audience into recipient rows is the same operation whether
     the send happens now or later, so both paths go through it. */
  const persist = async (status: Broadcast["status"], scheduledAt?: string) => {
    const saved: Broadcast = { ...broadcast, status, scheduledAt };
    await repo.saveBroadcast(saved);
    const rows = buildRecipients(saved, audience);
    await repo.replaceRecipients(saved.id, rows);
    return saved;
  };

  const sendNow = async () => {
    setError(null);
    setProgress({ total: recipients.length, attempted: 0, sent: 0, failed: 0 });

    try {
      /* Saved as a draft first: if the send dies halfway, the broadcast and
         its recipient list still exist and the report shows what went out. */
      const saved = await persist("draft");
      await sendBroadcast(saved, contacts, companies, setProgress);
      navigate(`/broadcasts/${saved.id}`);
    } catch (problem: unknown) {
      setError(problem instanceof Error ? problem.message : String(problem));
      setProgress(null);
    }
  };

  const schedule = async () => {
    setError(null);
    setScheduling(true);
    try {
      await persist("scheduled", broadcast.scheduledAt);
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
        {!configured && (
          <div className="notice notice--warn">
            <AlertTriangle size={16} strokeWidth={2} />
            <span>
              <strong>No email provider is configured, so nothing will actually be
              delivered.</strong> The send runs end to end and the report records every
              recipient, but it is marked as a simulation and no message leaves the
              building. Configure a provider in Channels to send for real.
            </span>
          </div>
        )}

        {configured && blockers.length > 0 && (
          <div className="notice notice--warn">
            <AlertTriangle size={16} strokeWidth={2} />
            <span>
              <strong>Check before sending:</strong>
              <ul style={{ margin: "var(--s-2) 0 0", paddingLeft: "1.1em", listStyle: "disc" }}>
                {blockers.map((blocker) => (
                  <li key={blocker}>{blocker}</li>
                ))}
              </ul>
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
                      goes out when the send worker next runs.
                    </span>
                  </div>
                </div>

                <div style={{ display: "flex", gap: "var(--s-3)", flexWrap: "wrap" }}>
                  <Button variant="primary" onClick={() => void sendNow()} disabled={!ready}>
                    <Send size={16} strokeWidth={2} />
                    Send to {recipients.length.toLocaleString()} buyers
                  </Button>
                  <Button
                    onClick={() => void schedule()}
                    disabled={!ready || !broadcast.scheduledAt || scheduling}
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
