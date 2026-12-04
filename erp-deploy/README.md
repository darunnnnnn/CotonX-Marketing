# Functions deployed to the ERP project, not to this one

`marketing-mailbox-scan` runs on the ERP (`nsdycdozdnjdtvlgwrei`) because the
mailbox refresh tokens in `email_integrations` are encrypted with
`TOKEN_ENCRYPTION_KEY`, a secret of that project's function runtime. A token
copied out of the table is unreadable anywhere else.

It is kept in its own tree, outside `supabase/functions/`, so that deploying
Marketing CotonX never deploys it by accident and vice versa.

It reads. It does not write — not to the ERP database, not to Gmail. Results
are returned as JSON to the caller, which stores them in Marketing CotonX.

## Deploy

    cd erp-deploy
    npx supabase functions deploy marketing-mailbox-scan \
      --project-ref nsdycdozdnjdtvlgwrei --no-verify-jwt --use-api

Needs `MARKETING_SCAN_SECRET` set on the ERP project, matching
`secrets/marketing-scan-secret`.
