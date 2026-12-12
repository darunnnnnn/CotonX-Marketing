/**
 * From "we are calling these people" to phones ringing.
 *
 * Four steps down one page: choose who, say what the calls are for, check the
 * script the AI wrote, then set limits and start. The audience comes first, so
 * the brief is written knowing who will hear it. Nothing is dialled until the
 * last button.
 */

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { PhoneCall, Sparkles } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { marketingConfigured } from "../../lib/marketing/client";
import { buildCallAudience, EXCLUSION_LABELS, parseManualNumbers } from "../../lib/voice/audience";
import type { CallCandidate, CallTarget, ExclusionReason } from "../../lib/voice/audience";
import { CALL_COUNTRY_BY_CODE } from "../../lib/voice/countries";
import { introduction, templateScript } from "../../lib/voice/script";
import {
  buyersWithPhones,
  doNotCallList,
  draftScript,
  startCampaign,
  testCall,
} from "../../lib/voice/store";
import { CALL_LANGUAGES } from "../../lib/voice/types";
import type { CallBrief, CallScript } from "../../lib/voice/types";
import { SignIn } from "../buyers/buyerUi";
import { useMarketingSession } from "../buyers/buyerFormat";
import { SetupNotice } from "./SetupNotice";
import "../../styles/table.css";
import "../broadcasts/broadcasts.css";
import "../buyers/buyerDatabase.css";
import "./calls.css";

const EMPTY_BRIEF: CallBrief = {
  purpose: "",
  facts: "",
  goal: "",
  questions: "",
  agent_name: "Maya",
  company_name: "Cotonex",
  language: "en",
};

/* Rendering thousands of rows makes the page crawl. "Select all shown" still
   covers every match, not only the rows on screen. */
const ROWS_ON_SCREEN = 200;

const countryName = (code: string) => CALL_COUNTRY_BY_CODE.get(code)?.name ?? code;

export function CallBuilder() {
  const navigate = useNavigate();
  const [session, setSession] = useMarketingSession();

  const [buyers, setBuyers] = useState<CallCandidate[]>();
  const [blocked, setBlocked] = useState<Set<string>>(new Set());
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [countryFilter, setCountryFilter] = useState("");
  const [manual, setManual] = useState("");

  const [brief, setBrief] = useState(EMPTY_BRIEF);
  const [script, setScript] = useState<CallScript>();
  const [note, setNote] = useState<string>();

  const [name, setName] = useState("");
  const [maxMinutes, setMaxMinutes] = useState(4);
  const [concurrency, setConcurrency] = useState(1);
  const [attempts, setAttempts] = useState(2);
  const [testNumber, setTestNumber] = useState("");

  const [busy, setBusy] = useState<"script" | "test" | "start">();
  const [error, setError] = useState<string>();
  const [loadError, setLoadError] = useState<string>();

  useEffect(() => {
    if (!session) return;
    buyersWithPhones()
      .then(setBuyers)
      .catch((problem: Error) => setLoadError(problem.message));
  }, [session]);

  useEffect(() => {
    /* The worker checks this again before every call. */
    doNotCallList()
      .then(setBlocked)
      .catch(() => setBlocked(new Set()));
  }, []);

  /* Everyone in the database who could be rung at all, one row per number. */
  const pool = useMemo(() => buildCallAudience(buyers ?? [], blocked), [buyers, blocked]);

  /* Countries that actually have someone to ring, busiest first. */
  const countries = useMemo(() => {
    const counts = new Map<string, { total: number; picked: number }>();
    for (const target of pool.targets) {
      const entry = counts.get(target.country_code) ?? { total: 0, picked: 0 };
      entry.total += 1;
      if (picked.has(target.buyer_id!)) entry.picked += 1;
      counts.set(target.country_code, entry);
    }
    return [...counts].sort((a, b) => b[1].total - a[1].total);
  }, [pool, picked]);

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return pool.targets.filter((target) => {
      if (countryFilter && target.country_code !== countryFilter) return false;
      if (!needle) return true;
      return [target.name, target.company, target.phone].some((value) => value?.toLowerCase().includes(needle));
    });
  }, [pool, search, countryFilter]);

  const audience = useMemo(() => {
    const chosen = (buyers ?? []).filter((buyer) => buyer.buyerId && picked.has(buyer.buyerId));
    return buildCallAudience([...parseManualNumbers(manual), ...chosen], blocked);
  }, [buyers, picked, manual, blocked]);

  const people = audience.targets.length;
  const allShownPicked = shown.length > 0 && shown.every((target) => picked.has(target.buyer_id!));

  const pick = (targets: CallTarget[], on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      for (const target of targets) {
        if (on) next.add(target.buyer_id!);
        else next.delete(target.buyer_id!);
      }
      return next;
    });

  const toggleCountry = (code: string, allOn: boolean) =>
    pick(pool.targets.filter((target) => target.country_code === code), !allOn);

  const set = (key: keyof CallBrief) => (event: { target: { value: string } }) =>
    setBrief((current) => ({ ...current, [key]: event.target.value }));

  const input = () => ({
    ...brief,
    ...script!,
    name: name.trim() || brief.purpose.slice(0, 60),
    max_minutes: maxMinutes,
    concurrency,
    max_attempts: attempts,
  });

  async function run(kind: "script" | "test" | "start", work: () => Promise<void>) {
    setBusy(kind);
    setError(undefined);
    try {
      await work();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
    setBusy(undefined);
  }

  const write = () =>
    run("script", async () => {
      try {
        const drafted = await draftScript(brief);
        setScript({ opening_line: drafted.opening_line, instructions: drafted.instructions });
        setNote(drafted.source === "ai" ? "Written by AI. Edit anything." : "Basic draft (no GEMINI_API_KEY set). Edit anything.");
      } catch (problem) {
        /* Still usable before anything is deployed. */
        setScript(templateScript(brief));
        setNote(`Basic draft: ${problem instanceof Error ? problem.message : problem}`);
      }
    });

  const test = () =>
    run("test", async () => {
      const result = await testCall(input(), testNumber, "");
      setNote(`Ringing ${result.called} now.`);
    });

  const start = () =>
    run("start", async () => {
      if (!window.confirm(`Start calling ${people} ${people === 1 ? "person" : "people"}?`)) return;
      navigate(`/calls/${await startCampaign(input(), audience.targets)}`);
    });

  const ready = Boolean(script?.opening_line.trim() && script.instructions.trim());
  const leftOut = (Object.entries(audience.excluded) as [ExclusionReason, number][]).filter(([, count]) => count > 0);
  const notCallable = (Object.entries(pool.excluded) as [ExclusionReason, number][]).filter(([, count]) => count > 0);

  return (
    <div className="page">
      <SetupNotice />

      <Card
        title="1. Who to call"
        action={
          <span className="toolbar__count">
            <strong>{people}</strong> {people === 1 ? "person" : "people"} chosen
          </span>
        }
      >
        <div className="field-stack">
          {!marketingConfigured ? (
            <p className="notice notice--warn">The buyer database is not configured; type numbers below.</p>
          ) : session === false ? (
            <SignIn onDone={() => setSession(true)} />
          ) : loadError ? (
            <p className="notice notice--stop" role="alert">{loadError}</p>
          ) : !buyers ? (
            <p className="field__hint">Loading buyers with phone numbers…</p>
          ) : !pool.targets.length ? (
            <p className="notice notice--warn">No buyer in the database has a phone number that can be called.</p>
          ) : (
            <>
              <div className="field">
                <span className="field__label">Quick pick by country: click to add or remove everyone there</span>
                <div className="region-grid">
                  {countries.map(([code, count]) => {
                    const allOn = count.picked === count.total;
                    return (
                      <button
                        type="button"
                        key={code}
                        className={allOn ? "region is-on" : "region"}
                        aria-pressed={allOn}
                        onClick={() => toggleCountry(code, allOn)}
                      >
                        <span className="region__body">
                          <span className="region__name">{countryName(code)}</span>
                          <span className="region__count">
                            {count.picked ? `${count.picked} of ${count.total} chosen` : `${count.total} to call`}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="field">
                <span className="field__label">Or choose people one by one</span>
                <div className="calls-picker__bar">
                  <input
                    className="toolbar__search"
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search name, company or number"
                    aria-label="Search buyers"
                  />
                  <select
                    className="toolbar__select"
                    value={countryFilter}
                    onChange={(event) => setCountryFilter(event.target.value)}
                    aria-label="Show country"
                  >
                    <option value="">All countries ({pool.targets.length})</option>
                    {countries.map(([code, count]) => (
                      <option key={code} value={code}>
                        {countryName(code)} ({count.total})
                      </option>
                    ))}
                  </select>
                  <Button variant="ghost" onClick={() => setPicked(new Set())} disabled={!picked.size}>
                    Clear all
                  </Button>
                </div>
                <div className="table-wrap calls-picker">
                  <table className="table">
                    <thead>
                      <tr>
                        <th className="calls-picker__check">
                          <input
                            type="checkbox"
                            checked={allShownPicked}
                            onChange={() => pick(shown, !allShownPicked)}
                            disabled={!shown.length}
                            aria-label={`Choose all ${shown.length} shown`}
                            title={`Choose all ${shown.length} shown`}
                          />
                        </th>
                        <th>Person</th>
                        <th>Country</th>
                        <th>Number</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.slice(0, ROWS_ON_SCREEN).map((target) => {
                        const on = picked.has(target.buyer_id!);
                        return (
                          <tr key={target.buyer_id} className={on ? "is-picked" : undefined} onClick={() => pick([target], !on)}>
                            <td className="calls-picker__check">
                              <input
                                type="checkbox"
                                checked={on}
                                onChange={() => pick([target], !on)}
                                onClick={(event) => event.stopPropagation()}
                                aria-label={`Call ${target.name ?? target.phone}`}
                              />
                            </td>
                            <td>
                              <div className="table__primary">{target.name ?? "—"}</div>
                              <div className="table__sub">{target.company}</div>
                            </td>
                            <td>{countryName(target.country_code)}</td>
                            <td>{target.phone}</td>
                          </tr>
                        );
                      })}
                      {!shown.length && (
                        <tr>
                          <td colSpan={4} className="table__sub">Nobody matches.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                <span className="field__hint">
                  {shown.length > ROWS_ON_SCREEN
                    ? `Showing ${ROWS_ON_SCREEN} of ${shown.length}. Search to narrow it down; the top checkbox chooses all ${shown.length}.`
                    : `${shown.length} shown.`}
                  {notCallable.length > 0 &&
                    ` Not listed: ${notCallable.map(([reason, count]) => `${count} ${EXCLUSION_LABELS[reason].toLowerCase()}`).join(", ")}.`}
                </span>
              </div>
            </>
          )}

          <label className="field">
            <span className="field__label">Add numbers by hand (one per line)</span>
            <textarea
              className="field__textarea calls-short"
              value={manual}
              onChange={(event) => setManual(event.target.value)}
              placeholder={"Aylin Demir, +90 532 123 45 67\n+45 12 34 56 78"}
            />
            <span className="field__hint">Include the country code. Add only people who expect to hear from you.</span>
          </label>

          <p className="calls-summary">
            <strong>{people}</strong> to call
            {leftOut.map(([reason, count]) => ` · ${count} left out: ${EXCLUSION_LABELS[reason].toLowerCase()}`)}
          </p>
        </div>
      </Card>

      {!people ? (
        <p className="field__hint">Choose at least one person above to write what the agent will say.</p>
      ) : (
        <Card title="2. What are the calls about?">
          <div className="field-stack">
            <label className="field">
              <span className="field__label">We are calling {people === 1 ? "this person" : `these ${people} people`} about…</span>
              <input className="field__input" value={brief.purpose} onChange={set("purpose")} placeholder="our new organic cotton towel range" />
            </label>
            <label className="field">
              <span className="field__label">Facts the agent may state</span>
              <textarea className="field__textarea calls-short" value={brief.facts} onChange={set("facts")} placeholder="GOTS certified. MOQ 500 pieces." />
              <span className="field__hint">Anything not written here, it says a colleague will confirm.</span>
            </label>
            <div className="field-row">
              <label className="field">
                <span className="field__label">A good call ends with…</span>
                <input className="field__input" value={brief.goal} onChange={set("goal")} placeholder="they agree to receive a sample" />
              </label>
              <label className="field">
                <span className="field__label">Agent name</span>
                <input className="field__input" value={brief.agent_name} onChange={set("agent_name")} />
              </label>
              <label className="field">
                <span className="field__label">Calling from</span>
                <input className="field__input" value={brief.company_name} onChange={set("company_name")} />
              </label>
              <label className="field">
                <span className="field__label">Language</span>
                <select className="field__select" value={brief.language} onChange={set("language")}>
                  {CALL_LANGUAGES.map((language) => (
                    <option key={language.code} value={language.code}>{language.label}</option>
                  ))}
                </select>
                {brief.language !== "en" && (
                  <span className="field__hint">The default voice is built for English. Test it first.</span>
                )}
              </label>
            </div>
            <label className="field">
              <span className="field__label">Questions to get answered (one per line)</span>
              <textarea className="field__textarea calls-short" value={brief.questions} onChange={set("questions")} />
            </label>
            <div>
              <Button variant="primary" onClick={write} disabled={!brief.purpose.trim() || Boolean(busy)}>
                <Sparkles size={16} aria-hidden /> {busy === "script" ? "Writing…" : script ? "Write it again" : "Write the script"}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {people > 0 && script && (
        <Card title="3. Check the script">
          <div className="field-stack">
            {note && <p className="notice notice--info">{note}</p>}
            <label className="field">
              <span className="field__label">First words</span>
              <span className="field__hint">Always starts: “{introduction(brief, "Anna")}”</span>
              <textarea className="field__textarea calls-short" value={script.opening_line} onChange={(event) => setScript({ ...script, opening_line: event.target.value })} />
            </label>
            <label className="field">
              <span className="field__label">How the conversation goes</span>
              <textarea className="field__textarea" value={script.instructions} onChange={(event) => setScript({ ...script, instructions: event.target.value })} />
            </label>
            <div className="calls-test">
              <input className="field__input" value={testNumber} onChange={(event) => setTestNumber(event.target.value)} placeholder="Your number, e.g. +91 98765 43210" aria-label="Your number for a test call" />
              <Button onClick={test} disabled={!ready || !testNumber.trim() || Boolean(busy)}>
                <PhoneCall size={16} aria-hidden /> {busy === "test" ? "Dialling…" : "Call me first"}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {people > 0 && script && (
        <Card title="4. Limits and start">
          <div className="field-stack">
            <div className="field-row">
              <label className="field">
                <span className="field__label">Campaign name</span>
                <input className="field__input" value={name} onChange={(event) => setName(event.target.value)} placeholder={brief.purpose.slice(0, 60)} />
              </label>
              <label className="field">
                <span className="field__label">Longest call (minutes)</span>
                <input className="field__input" type="number" min={1} max={15} value={maxMinutes} onChange={(event) => setMaxMinutes(Math.min(15, Math.max(1, Number(event.target.value) || 1)))} />
              </label>
              <label className="field">
                <span className="field__label">Calls at once</span>
                <input className="field__input" type="number" min={1} max={10} value={concurrency} onChange={(event) => setConcurrency(Math.min(10, Math.max(1, Number(event.target.value) || 1)))} />
              </label>
              <label className="field">
                <span className="field__label">Tries if no answer</span>
                <input className="field__input" type="number" min={1} max={4} value={attempts} onChange={(event) => setAttempts(Math.min(4, Math.max(1, Number(event.target.value) || 1)))} />
              </label>
            </div>

            <p className="calls-summary">
              <strong>{people}</strong> to call
            </p>
            <p className="field__hint">
              Calls go out only on working days, 10:00–17:00 where the person is. At roughly $0.10 a
              minute, the most this can cost is about ${(people * maxMinutes * 0.12).toFixed(2)}.
            </p>
            <div>
              <Button variant="primary" onClick={start} disabled={!ready || !people || Boolean(busy)}>
                <PhoneCall size={16} aria-hidden /> {busy === "start" ? "Starting…" : "Start calling"}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {error && <p className="notice notice--stop" role="alert">{error}</p>}
    </div>
  );
}
