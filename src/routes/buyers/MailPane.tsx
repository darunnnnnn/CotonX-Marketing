/**
 * A buyer's mail: their conversations down the left, the chosen one on the
 * right, the way mail is read everywhere else. The chosen thread lives in
 * the URL (?thread=…), so a link to one conversation can be pasted to a
 * colleague and opens on exactly that conversation.
 */

import { useEffect, useMemo, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { ExternalLink, Inbox, Mail, Search } from "lucide-react";
import { threadMessages } from "../../lib/marketing/buyers";
import type { BuyerAttachment, MarketingMessage, MarketingThread } from "../../lib/marketing/buyers";
import { FileChip } from "./Attachments";
import { initials } from "./buyerFormat";

const day = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";

const stamp = (value: string) =>
  new Date(value).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/* Gmail opens a conversation by its own thread id. The link resolves only
   for someone signed in to that mailbox, so the mailbox is named on the
   button rather than left for them to discover. */
const gmailLink = (mailbox: string, threadId: string) =>
  `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(mailbox)}#all/${threadId}`;

export function MailPane({
  buyerId,
  threads,
  files,
}: {
  buyerId: string;
  threads: MarketingThread[];
  files: BuyerAttachment[];
}) {
  const filesByMessage = useMemo(() => {
    const map = new Map<string, BuyerAttachment[]>();
    for (const f of files) map.set(f.message_id, [...(map.get(f.message_id) ?? []), f]);
    return map;
  }, [files]);

  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const selected = params.get("thread") ?? threads[0]?.thread_id ?? null;

  /* Held with the thread it belongs to, so switching conversation cannot
     flash the previous one's messages, and "loading" is derived rather than
     a second flag kept in step by hand. */
  const [loaded, setLoaded] = useState<{ threadId: string; rows: MarketingMessage[] }>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!selected || loaded?.threadId === selected) return;
    let live = true;
    threadMessages(buyerId, selected)
      .then((rows) => live && setLoaded({ threadId: selected, rows }))
      .catch((cause: unknown) => live && setError((cause as Error).message));
    return () => {
      live = false;
    };
  }, [buyerId, selected, loaded]);

  const messages = loaded?.threadId === selected ? loaded.rows : undefined;

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return threads;
    return threads.filter((t) => (t.subject ?? "").toLowerCase().includes(needle));
  }, [threads, query]);

  const choose = (threadId: string) => {
    const next = new URLSearchParams(params);
    next.set("thread", threadId);
    /* The list's filters ride along in the history state; keep them. */
    setParams(next, { state: location.state });
  };

  const openThread = threads.find((t) => t.thread_id === selected);
  const mailbox = messages?.[0]?.mailbox;

  if (threads.length === 0) {
    return (
      <div className="bp-empty">
        <Inbox size={28} />
        <p>No conversations stored for this buyer.</p>
      </div>
    );
  }

  return (
    <div className="mp">
      <aside className="mp-list">
        <label className="mp-search">
          <Search size={14} />
          <input
            value={query}
            placeholder={`Search ${threads.length} conversations`}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="mp-items">
          {shown.length === 0 && <p className="mp-note">Nothing matches “{query}”.</p>}
          {shown.map((thread) => (
            <button
              key={thread.id}
              type="button"
              className={`mp-item ${thread.thread_id === selected ? "mp-item--on" : ""}`}
              onClick={() => choose(thread.thread_id)}
            >
              <span className="mp-item__top">
                <span className="mp-item__subject">{thread.subject || "(no subject)"}</span>
                <span className="mp-item__date">{day(thread.last_at)}</span>
              </span>
              <span className="mp-item__meta">
                <span className="mp-pill mp-pill--in">{thread.inbound_count ?? 0} in</span>
                <span className="mp-pill">{thread.outbound_count ?? 0} out</span>
                {thread.outcome && <span className="mp-item__outcome">{thread.outcome}</span>}
              </span>
            </button>
          ))}
        </div>
      </aside>

      <section className="mp-read">
        {selected && (
          <header className="mp-read__head">
            <div>
              <h2>{openThread?.subject || "(no subject)"}</h2>
              <p>
                {openThread?.message_count ?? messages?.length ?? 0} messages
                {openThread?.first_at && ` · ${day(openThread.first_at)} – ${day(openThread.last_at)}`}
              </p>
            </div>
            {mailbox && (
              <a
                className="mp-gmail"
                href={gmailLink(mailbox, selected)}
                target="_blank"
                rel="noreferrer"
                title={`Opens in Gmail — you must be signed in as ${mailbox}`}
              >
                <ExternalLink size={13} /> Open in Gmail
              </a>
            )}
          </header>
        )}

        <div className="mp-thread">
          {error && <p className="mp-note mp-note--warn">Could not load this conversation: {error}</p>}
          {!messages && !error && <p className="mp-note">Loading the messages…</p>}
          {messages?.length === 0 && <p className="mp-note">No stored messages for this conversation.</p>}

          {messages?.map((message) => (
            <article key={message.id} className={`mp-msg ${message.inbound ? "mp-msg--in" : "mp-msg--out"}`}>
              <header className="mp-msg__head">
                <span className="mp-msg__avatar" aria-hidden>
                  {initials(message.from_name, message.from_email)}
                </span>
                <div className="mp-msg__who">
                  <span>
                    <b>{message.from_name || message.from_email}</b>
                    <span className={`mp-dir ${message.inbound ? "mp-dir--in" : "mp-dir--out"}`}>
                      {message.inbound ? "Buyer" : "COTONEX"}
                    </span>
                  </span>
                  <span className="mp-msg__addr">
                    {message.from_email}
                    {(message.to_emails?.length ?? 0) > 0 && <> → {message.to_emails?.join(", ")}</>}
                  </span>
                  {(message.cc_emails?.length ?? 0) > 0 && (
                    <span className="mp-msg__addr">Cc {message.cc_emails?.join(", ")}</span>
                  )}
                </div>
                <time>{stamp(message.sent_at)}</time>
              </header>
              {message.body ? (
                <pre className="mp-msg__text">{message.body}</pre>
              ) : (
                /* Said plainly rather than rendered as an empty card: the
                   outgoing bodies are still being downloaded. */
                <p className="mp-note mp-note--warn">
                  <Mail size={12} /> Text not downloaded yet — only the headers. Use “Open in Gmail” to
                  read it.
                </p>
              )}
              {(filesByMessage.get(message.id)?.length ?? 0) > 0 && (
                <div className="mp-files">
                  {filesByMessage.get(message.id)!.map((file) => (
                    <FileChip key={file.id} file={file} />
                  ))}
                </div>
              )}
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
