-- Let a broadcast's audience come from the buyer database.
--
-- broadcast_recipients.contact_id was a foreign key to this project's
-- contacts table. The buyers now live in the ERP project (marketing_buyers),
-- where the mailbox scan writes them, so a recipient chosen from there
-- carries an id this database has never seen, and saving the audience
-- failed on the constraint before a single message could be sent.
--
-- A foreign key cannot span two databases, so it is dropped rather than
-- redirected. What it protected is still protected:
--
--   * A recipient whose person no longer exists is skipped at send time:
--     broadcast-send looks each one up in contacts, then in
--     marketing_buyers, and skips anyone found in neither.
--   * An opt-out is re-read at send time from marketing_buyers.opted_out,
--     not trusted from when the audience was frozen.
--   * Unsubscribes and complaints still land in suppressions by email
--     address, which the worker checks for every recipient regardless of
--     which database the person came from.
--
-- The cascade that removed a recipient when its contact was deleted goes
-- with the key. A recipient row whose person is gone is now kept, and
-- skipped with a reason, which is the better record of what happened.

alter table broadcast_recipients
  drop constraint if exists broadcast_recipients_contact_id_fkey;
