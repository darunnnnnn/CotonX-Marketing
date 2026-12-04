import { Database } from "lucide-react";
import { Card } from "../../components/ui/Card";

/**
 * Shown when the broadcast tables are not in the database yet.
 *
 * A screen that fails with nothing but a spinner teaches the person nothing.
 * The migration is written, applying it is one command, and saying so turns a
 * dead end into a next step.
 */
export function MigrationNotice({ detail }: { detail?: string }) {
  return (
    <Card>
      <div className="notice notice--info" style={{ marginBottom: "var(--s-4)" }}>
        <Database size={16} strokeWidth={2} />
        <span>
          <strong>Bulk email needs one database migration.</strong> The tables that hold
          broadcasts and their engagement are not in this project yet.
        </span>
      </div>

      <p className="field__label">Apply it with:</p>
      <pre
        style={{
          margin: "var(--s-2) 0 var(--s-4)",
          padding: "var(--s-3) var(--s-4)",
          background: "var(--c-surface-sunken)",
          border: "1px solid var(--c-border)",
          borderRadius: "var(--r-md)",
          fontSize: "var(--fs-md)",
        }}
      >
        npm run db:push
      </pre>

      <p className="field__hint">
        That applies{" "}
        <code>supabase/migrations/20261112093000_broadcasts.sql</code>, which creates the
        broadcasts, recipients and click tables along with their row-level security
        policies. Nothing else in the app is affected.
      </p>

      {detail && (
        <p className="field__hint" style={{ marginTop: "var(--s-3)" }}>
          The database said: {detail}
        </p>
      )}
    </Card>
  );
}
