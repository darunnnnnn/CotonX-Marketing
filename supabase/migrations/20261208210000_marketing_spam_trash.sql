-- Spam and Trash import is off by default and switched on per mailbox by an
-- administrator (requirements §1). The fetcher reads this flag.
alter table marketing_mailboxes
  add column if not exists include_spam_trash boolean not null default false;
