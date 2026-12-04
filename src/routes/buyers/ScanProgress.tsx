import type { MailboxScan } from "../../lib/domain/discovery";

/** "about 14 hours", "about 40 minutes" - rounded, because the figure is a forecast. */
function durationWords(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 2) return "a minute or two";
  if (minutes < 90) return `about ${Math.round(minutes / 5) * 5 || 5} minutes`;
  const hours = seconds / 3600;
  if (hours < 10) return `about ${(Math.round(hours * 2) / 2).toString().replace(".5", "½")} hours`;
  return `about ${Math.round(hours)} hours`;
}

const month = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", year: "numeric" }) : "—";

const ago = (iso: string, now: number) => {
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
};

/** A scan that says it is running but has not reported for this long is not. */
const STALE_MINUTES = 5;


/**
 * The progress of one mailbox scan.
 *
 * Shown on the mailbox's card and again, larger, inside it. The number that
 * matters most is the percentage, and it is exact - the scan reads newest to
 * oldest between two known dates. The time left is not exact, and the panel
 * says so rather than presenting a forecast as a fact.
 */
export function ScanProgress({
  scan,
  now,
  detailed = false,
}: {
  scan: MailboxScan;
  now: number;
  detailed?: boolean;
}) {
  const percent = Math.min(100, Math.max(0, scan.percent));
  const quietMinutes = (now - new Date(scan.updatedAt).getTime()) / 60_000;
  const stale = scan.status !== "complete" && quietMinutes >= STALE_MINUTES;
  const tone = scan.status === "stalled" || stale ? "warn" : scan.status === "complete" ? "done" : "live";

  /* Sorting can run on a part-collected mailbox, so "sorting" does not imply
     the reading finished. Derived from the dates rather than a status of its
     own: the scan reads back towards the target, so having reached it is what
     "done reading" means, and showing "Reading done" above a bar stuck at 95%
     would be the one thing the panel must never do. */
  const readingDone =
    !scan.oldestReached || !scan.targetDate || scan.oldestReached <= scan.targetDate;
  const finishing = scan.status === "processing" && readingDone;

  return (
    <div className={`scan scan--${tone}`}>
      <div className="scan__top">
        <span className="scan__phase">{scan.phase ?? "Scanning"}</span>
        <span className="scan__percent">{finishing ? "Reading done" : `${percent.toFixed(0)}%`}</span>
      </div>

      <div
        className="scan__track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        aria-label={`${scan.mailbox} scan progress`}
      >
        <div className="scan__fill" style={{ width: `${percent}%` }} />
      </div>

      <div className="scan__meta">
        {finishing ? (
          <span>{scan.note ?? "Sorting what was found"}</span>
        ) : scan.etaSeconds ? (
          <span>
            <strong>{durationWords(scan.etaSeconds)}</strong> left
          </span>
        ) : (
          <span>Working out how long this will take…</span>
        )}
        <span>
          back to <strong>{month(scan.oldestReached)}</strong> of {month(scan.targetDate)}
        </span>
      </div>

      {scan.note && !finishing && <p className="scan__note">{scan.note}</p>}

      {stale && !scan.note && (
        <p className="scan__note">
          Progress last updated {ago(scan.updatedAt, now)}. The scan may have stopped.
        </p>
      )}

      {detailed && (
        <>
          <dl className="scan__facts">
            <div>
              <dt>Emails read</dt>
              <dd>{scan.messagesRead.toLocaleString()}</dd>
            </div>
            {scan.estimatedTotal && !finishing && (
              <div>
                <dt>Expected in total</dt>
                <dd>about {(Math.round(scan.estimatedTotal / 1000) * 1000).toLocaleString()}</dd>
              </div>
            )}
            {scan.ratePerSec && !finishing && (
              <div>
                <dt>Speed</dt>
                <dd>{scan.ratePerSec.toFixed(1)} per second</dd>
              </div>
            )}
            <div>
              <dt>Last updated</dt>
              <dd>{ago(scan.updatedAt, now)}</dd>
            </div>
          </dl>

          {!finishing && (
            <p className="scan__fine">
              The percentage is exact. The time left is a forecast: it assumes the older
              emails are about as many per day as the recent ones, so it can move.
              Buyers appear here once the whole scan has finished.
            </p>
          )}
        </>
      )}
    </div>
  );
}
