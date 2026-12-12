import { createClient } from "@supabase/supabase-js";

/* A second Supabase client, for the project that holds the marketing_ tables.
   The buyer extraction had to run against the ERP project, because that is
   where the Gmail refresh tokens live, so the buyers landed there while this
   app's own tables stayed where they were. One app, two databases.

   storageKey is the reason this works at all. Both clients default to the
   same localStorage key, so a session for one project would silently
   overwrite the session for the other and log the user out of the app every
   time they opened this page. */
const url = import.meta.env.VITE_MARKETING_SUPABASE_URL;
const anonKey = import.meta.env.VITE_MARKETING_SUPABASE_ANON_KEY;

/** False when the project is not configured, so the page can say so plainly. */
export const marketingConfigured = Boolean(url && anonKey);

export const marketing = createClient(
  url ?? "http://localhost:54321",
  anonKey ?? "anon-key-not-set",
  {
    auth: {
      storageKey: "cotonex-marketing-auth",
      persistSession: true,
      autoRefreshToken: true,
      /* The app's own login owns the URL. This client must not try to read a
         token out of it, or the two would race over the same hash. */
      detectSessionInUrl: false,
    },
  },
);

/* "permission denied for table marketing_companies" means the signed-in ERP
   account has no SELECT grant on that table. It is a database setting, not a
   fault in this page, and retrying will not fix it, so the message says who
   can fix it and how. */
export function explainBuyerReadError(message: string): string {
  const table = /permission denied for (?:table|view) (\w+)/i.exec(message)?.[1];
  if (!table) return message;
  return (
    `The buyer database would not let your ERP sign-in read ${table}. ` +
    "An admin needs to run erp-deploy/sql/marketing_read_grants.sql in the ERP project's SQL editor; then reload this page."
  );
}
