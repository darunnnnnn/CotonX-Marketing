import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import {
  MERGE_FIELDS_BY_GROUP,
  MERGE_GROUP_LABELS,
} from "../../lib/campaign/mergeFields";
import type { MergeField } from "../../lib/campaign/mergeFields";

type Props = {
  /** Resolved values for the recipient the preview is showing, if there is one. */
  values?: Record<string, string>;
  onInsert: (tag: string) => void;
};

/**
 * The field picker.
 *
 * Grouped and searchable rather than a flat row of buttons, because the
 * catalogue is now fifty fields and a flat row of fifty is not a picker, it
 * is a wall. Groups match the way the buyer record is actually organised —
 * who they are, where they are, what they buy, where the relationship
 * stands — so somebody looking for "what did we last quote them" knows which
 * heading to open without reading all fifty.
 *
 * Each field shows what it resolves to *for the recipient currently in the
 * preview*, which is the thing that decides whether it is worth inserting. A
 * field that reads "— falls back" for the buyer on screen will read that way
 * for most of the send too, and seeing it before insertion is cheaper than
 * discovering it in the preview afterwards.
 */
export function FieldPicker({ values, onInsert }: Props) {
  const [query, setQuery] = useState("");
  const [openGroup, setOpenGroup] = useState<string | null>("contact");

  const needle = query.trim().toLowerCase();

  const groups = useMemo(() => {
    if (!needle) return MERGE_FIELDS_BY_GROUP;
    return MERGE_FIELDS_BY_GROUP.map((entry) => ({
      ...entry,
      fields: entry.fields.filter(
        (item) =>
          item.label.toLowerCase().includes(needle) ||
          item.tag.includes(needle.replace(/\s+/g, "_")),
      ),
    })).filter((entry) => entry.fields.length > 0);
  }, [needle]);

  /* Searching opens everything: hiding a match behind a collapsed heading is
     the one thing a search box must never do. */
  const isOpen = (group: string) => Boolean(needle) || openGroup === group;

  const describe = (item: MergeField): { text: string; filled: boolean } => {
    const resolved = values?.[item.tag];
    if (resolved === undefined) return { text: item.example, filled: true };
    if (resolved === "" || resolved === item.fallback) {
      return {
        text: item.fallback ? `falls back to “${item.fallback}”` : "nothing for this buyer",
        filled: false,
      };
    }
    return { text: resolved, filled: true };
  };

  return (
    <div className="fieldpick">
      <div className="fieldpick__search">
        <Search size={14} strokeWidth={2} />
        <input
          className="fieldpick__input"
          placeholder="Search all buyer fields…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      <div className="fieldpick__groups">
        {groups.map((entry) => (
          <div className="fieldpick__group" key={entry.group}>
            <button
              type="button"
              className="fieldpick__heading"
              aria-expanded={isOpen(entry.group)}
              onClick={() =>
                setOpenGroup((current) => (current === entry.group ? null : entry.group))
              }
            >
              <span>{MERGE_GROUP_LABELS[entry.group]}</span>
              <span className="fieldpick__count">{entry.fields.length}</span>
            </button>

            {isOpen(entry.group) && (
              <div className="fieldpick__list">
                {entry.fields.map((item) => {
                  const shown = describe(item);
                  return (
                    <button
                      key={item.tag}
                      type="button"
                      className="fieldpick__field"
                      onClick={() => onInsert(item.tag)}
                      title={`Inserts {{${item.tag}}}`}
                    >
                      <span className="fieldpick__label">{item.label}</span>
                      <span
                        className={
                          shown.filled
                            ? "fieldpick__value"
                            : "fieldpick__value fieldpick__value--empty"
                        }
                      >
                        {shown.text}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ))}

        {groups.length === 0 && (
          <p className="field__hint">No field matches “{query}”.</p>
        )}
      </div>
    </div>
  );
}
