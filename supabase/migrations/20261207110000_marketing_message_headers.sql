-- The headers that prove a sender is a machine.
--
-- Whether a correspondent is a newsletter, an autoresponder or a real person
-- is settled by List-Unsubscribe, Precedence and Auto-Submitted, not by the
-- body. The first fetch dropped them, which would have forced every one of
-- those judgements onto the model and paid for an answer the header already
-- gives for nothing.
--
-- `snippet` is Gmail's own preview of the body. It arrives free with the
-- header call, so a sender has some text to judge even before a body is read.

alter table marketing_messages
  add column if not exists unsubscribe     boolean not null default false,
  add column if not exists precedence      text,
  add column if not exists auto_submitted  text,
  add column if not exists return_path     text,
  add column if not exists reply_to        text,
  add column if not exists snippet         text;
