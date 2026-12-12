import { useCallback, useEffect, useRef } from "react";
import { renderDocument } from "../../../lib/email/render";
import type { EmailDocument } from "../../../lib/email/blocks";
import type { BlockPath } from "../../../lib/email/blocks";

type Props = {
  document: EmailDocument;
  selectedId?: string;
  /** Dark preview. The reader's client decides for real; this shows the plan. */
  dark: boolean;
  /** Phone width, so two-column rows can be seen stacking. */
  mobile: boolean;
  /** Merge values for the previewed recipient, or undefined to show raw tags. */
  values?: Record<string, string>;
  onSelect: (id: string | undefined) => void;
  onDropAt: (path: BlockPath) => void;
  /** True while a block is being dragged, so drop zones show. */
  dragging: boolean;
};

/**
 * The canvas.
 *
 * An iframe, deliberately. The email's own CSS — dark-mode media queries,
 * mobile stacking, table layout — has to apply without the application's
 * stylesheet reaching it, and an iframe is the only honest way to get that
 * in a browser. Rendering the blocks as React components in the page instead
 * would mean a second implementation of the renderer, and the first thing
 * that happens to a second implementation is that it stops matching: the
 * preview says one thing, the inbox shows another, and nobody can tell which
 * is lying.
 *
 * The frame is written with `srcdoc`, so it stays same-origin and the editor
 * can attach listeners to its document directly instead of inventing a
 * message protocol.
 */
export function BlockCanvas({
  document: email,
  selectedId,
  dark,
  mobile,
  values,
  onSelect,
  onDropAt,
  dragging,
}: Props) {
  const frame = useRef<HTMLIFrameElement>(null);

  /* Held in a ref as well as in props: the listeners below are attached once
     per render of the document, and a stale closure would report drops
     against whatever the callbacks were when the frame was last written.
     Written in an effect rather than during render, because a ref is not
     rendering state and React may discard a render that touches one. */
  const handlers = useRef({ onSelect, onDropAt });

  useEffect(() => {
    handlers.current = { onSelect, onDropAt };
  }, [onSelect, onDropAt]);

  const rendered = renderDocument(email, { mode: dark ? "dark" : "light", editing: true, values });

  const srcDoc = buildFrame(rendered.content, rendered.styles, email, dark);

  /** Paints selection, hover and drop zones without rewriting the document. */
  const decorate = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;

    for (const row of doc.querySelectorAll<HTMLElement>("[data-block-id]")) {
      row.classList.toggle("is-selected", row.dataset.blockId === selectedId);
    }
    doc.body.classList.toggle("is-dragging", dragging);
  }, [selectedId, dragging]);

  useEffect(decorate, [decorate]);

  const attach = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;

    const rowFor = (target: EventTarget | null): HTMLElement | undefined => {
      const element = target instanceof Element ? target.closest("[data-block-id]") : null;
      return element instanceof HTMLElement ? element : undefined;
    };

    doc.addEventListener("click", (event) => {
      const row = rowFor(event.target);
      /* A click on a link inside the canvas must not navigate the frame. */
      event.preventDefault();
      handlers.current.onSelect(row?.dataset.blockId);
    });

    /* Drop zones. One thin strip above each row and one after the last,
       created here rather than in the renderer so that nothing about them
       can reach a real email. */
    const rows = [...doc.querySelectorAll<HTMLElement>("[data-block-id]")];

    const zone = (path: BlockPath): HTMLElement => {
      const strip = doc.createElement("div");
      strip.className = "dropzone";
      strip.addEventListener("dragover", (event) => {
        event.preventDefault();
        strip.classList.add("over");
      });
      strip.addEventListener("dragleave", () => strip.classList.remove("over"));
      strip.addEventListener("drop", (event) => {
        event.preventDefault();
        strip.classList.remove("over");
        handlers.current.onDropAt(path);
      });
      return strip;
    };

    /* A zone lives inside its own cell so it spans the content width without
       disturbing the table it sits in. */
    const stripRow = (path: BlockPath): HTMLElement => {
      const tr = doc.createElement("tr");
      tr.className = "dropzone-row";
      const td = doc.createElement("td");
      td.colSpan = 2;
      td.style.padding = "0";
      td.appendChild(zone(path));
      tr.appendChild(td);
      return tr;
    };

    for (const row of rows) {
      const parentCell = row.closest<HTMLElement>("[data-column-of]");
      const path: BlockPath = parentCell
        ? {
            columnOf: parentCell.dataset.columnOf,
            column: Number(parentCell.dataset.column ?? 0),
            index: indexOf(row),
          }
        : { column: 0, index: indexOf(row) };

      row.parentElement?.insertBefore(stripRow(path), row);
    }

    /* The trailing zone, so a block can be dropped at the very end. */
    const last = rows[rows.length - 1];
    const body = last?.closest("table")?.querySelector("tbody") ?? null;
    if (body && last && !last.closest("[data-column-of]")) {
      body.appendChild(stripRow({ column: 0, index: rows.length }));
    } else {
      const table = doc.querySelector(".content tbody");
      table?.appendChild(stripRow({ column: 0, index: email.blocks.length }));
    }

    /* An empty column still needs somewhere to drop into. */
    for (const cell of doc.querySelectorAll<HTMLElement>("[data-column-of]")) {
      if (cell.querySelector("[data-block-id]")) continue;
      cell.innerHTML = "";
      cell.appendChild(
        zone({
          columnOf: cell.dataset.columnOf,
          column: Number(cell.dataset.column ?? 0),
          index: 0,
        }),
      );
    }

    decorate();
  }, [decorate, email.blocks.length]);

  return (
    <div className={mobile ? "canvas canvas--mobile" : "canvas"}>
      <iframe
        ref={frame}
        className="canvas__frame"
        title="Email preview"
        srcDoc={srcDoc}
        onLoad={attach}
        /* No scripts of our own run inside, and nothing the designer types
           should either. allow-same-origin alone lets the editor reach the
           document without letting content in it execute. */
        sandbox="allow-same-origin"
      />
    </div>
  );
}

/** A row's position among its siblings that are blocks. */
function indexOf(row: HTMLElement): number {
  let index = 0;
  let previous = row.previousElementSibling;
  while (previous) {
    if (previous instanceof HTMLElement && previous.dataset.blockId !== undefined) index += 1;
    previous = previous.previousElementSibling;
  }
  return index;
}

/**
 * The document inside the frame: the email, plus the editor's own chrome.
 *
 * The chrome is appended after the email's styles and is scoped to classes
 * the renderer never emits, so it cannot change how the email itself draws.
 */
function buildFrame(
  content: string,
  styles: string,
  email: EmailDocument,
  dark: boolean,
): string {
  const page = dark ? email.theme.darkPageBackground : email.theme.pageBackground;

  const chrome = `
    html,body{margin:0;padding:0}
    body{background:${page};padding:20px 0 60px}
    [data-block-id]{position:relative;cursor:pointer}
    [data-block-id] > td{outline:1px solid transparent;outline-offset:-1px;transition:outline-color .12s}
    [data-block-id]:hover > td{outline-color:#9c8ad6}
    [data-block-id].is-selected > td{outline:2px solid #6d5ba6;outline-offset:-2px}
    [data-block-id] a{pointer-events:none}
    .dropzone-row{display:none}
    body.is-dragging .dropzone-row{display:table-row}
    .dropzone{height:14px;margin:-7px 0;border-radius:3px}
    .dropzone.over{background:#6d5ba6;height:4px;margin:-2px 0}
    [data-column-of] > .dropzone{height:40px;margin:0;border:1px dashed #c9c7c2}
    [data-column-of] > .dropzone.over{background:#6d5ba6;border-color:#6d5ba6}
  `;

  return (
    `<!DOCTYPE html><html><head><meta charset="utf-8" />` +
    `<meta name="viewport" content="width=device-width,initial-scale=1" />` +
    `<style>${styles}</style><style>${chrome}</style></head>` +
    `<body class="page">${content}</body></html>`
  );
}
