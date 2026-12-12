/**
 * Pieces shared by the buyer list and the buyer page: how a stage is
 * coloured, how a date reads, the label/value rows, and the sign-in that
 * both pages sit behind.
 */

import { useState } from "react";
import { Card } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { marketing } from "../../lib/marketing/client";

/** A row of a detail grid: label, value, and nothing when there is nothing. */
export function Field({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value || !value.trim()) return null;
  return (
    <div className="bd-field">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

/** A list field, shown as chips, skipped when empty. */
export function Chips({ label, values }: { label: string; values: string[] | null | undefined }) {
  if (!values?.length) return null;
  return (
    <div className="bd-field">
      <dt>{label}</dt>
      <dd>
        <span className="chips">
          {values.map((value) => (
            <span className="chip" key={value}>
              {value}
            </span>
          ))}
        </span>
      </dd>
    </div>
  );
}

/* The buyers live in the ERP project, and this app's own login is against a
   different one, so a session here is a separate thing. Asked for once per
   browser rather than wired into the main login, because the two projects
   need not share a password and guessing that they do would lock people out
   of the page with no way to tell why. */
export function SignIn({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    const { error: failed } = await marketing.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    setBusy(false);
    if (failed) setError(failed.message);
    else onDone();
  }

  return (
    <Card title="Sign in to the buyer database">
      <form className="bd-signin" onSubmit={submit}>
        <p className="bd-signin__note">
          The extracted buyers are stored in the ERP project, because that is where the mailbox
          connections live. Use your ERP account. You can read everything; corrections you make are
          logged under your name.
        </p>
        <label>
          <span>Email</span>
          <input
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </label>
        <label>
          <span>Password</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
        </label>
        {error && <p className="notice notice--stop">{error}</p>}
        <Button variant="primary" type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </Card>
  );
}
