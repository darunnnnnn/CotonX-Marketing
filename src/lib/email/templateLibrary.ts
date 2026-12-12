/**
 * The team's own email templates — saved from the builder or uploaded.
 *
 * Stored in `email_templates` when the database is connected. Without one
 * (the app's seed-data mode) they live in this browser's localStorage, so
 * the feature still works for a demo; that copy is per-browser and says so
 * nowhere else, which is acceptable only because seed mode is not for real
 * work.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase, supabaseConfigured } from "../supabase";
import { asDocument, createBlock, defaultTheme, duplicateBlock } from "./blocks";
import type { ImportedHtml } from "./html";
import type { EmailDocument } from "./blocks";
import type { StarterTemplate } from "./templates";

export type SavedTemplate = {
  id: string;
  name: string;
  description: string;
  subject: string;
  design: EmailDocument;
  source: "saved" | "imported";
  createdAt: string;
};

export type NewTemplate = Omit<SavedTemplate, "id" | "createdAt">;

/* ------------------------------------------------------------- database -- */

type Row = {
  id: string;
  name: string;
  description: string;
  subject: string;
  design: unknown;
  source: "saved" | "imported";
  created_at: string;
};

/* Declared by hand for the same reason as broadcastRepository: the table is
   newer than the generated types. */
type TemplateDb = {
  public: {
    Tables: {
      email_templates: { Row: Row; Insert: Partial<Row>; Update: Partial<Row>; Relationships: [] };
    };
    Views: Record<never, never>;
    Functions: Record<never, never>;
    Enums: Record<never, never>;
    CompositeTypes: Record<never, never>;
  };
};

const db = supabase as unknown as SupabaseClient<TemplateDb>;

/** A row is skipped, not fatal, if its design no longer parses. */
const toTemplate = (row: Row): SavedTemplate | undefined => {
  const design = asDocument(row.design);
  if (!design) return undefined;
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    subject: row.subject,
    design,
    source: row.source,
    createdAt: row.created_at,
  };
};

/** Turns "relation does not exist" into the one thing to do about it. */
function explain(action: string, message: string): Error {
  if (/email_templates/i.test(message) && /(does not exist|schema cache|could not find)/i.test(message)) {
    return new Error(
      "Your templates aren't set up in the database yet. Run `npm run db:push` once, then try again.",
    );
  }
  return new Error(`Couldn't ${action}: ${message}`);
}

/* --------------------------------------------------------- local store -- */

const LOCAL_KEY = "cotonex.emailTemplates.v1";

function readLocal(): SavedTemplate[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item: Row & { createdAt?: string }) => {
      const template = toTemplate({ ...item, created_at: item.createdAt ?? item.created_at });
      return template ? [template] : [];
    });
  } catch {
    return [];
  }
}

function writeLocal(templates: SavedTemplate[]) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(templates));
  } catch {
    throw new Error("This browser wouldn't store the template (storage is full or blocked).");
  }
}

/* ----------------------------------------------------------------- API -- */

export async function listSavedTemplates(): Promise<SavedTemplate[]> {
  if (!supabaseConfigured) return readLocal();

  const { data, error } = await db
    .from("email_templates")
    .select("id, name, description, subject, design, source, created_at")
    .order("created_at", { ascending: false });
  if (error) throw explain("load your templates", error.message);
  return (data ?? []).flatMap((row) => {
    const template = toTemplate(row);
    return template ? [template] : [];
  });
}

export async function saveTemplate(template: NewTemplate): Promise<SavedTemplate> {
  const name = template.name.trim();
  if (!name) throw new Error("Give the template a name.");

  if (!supabaseConfigured) {
    const saved: SavedTemplate = {
      ...template,
      name,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    writeLocal([saved, ...readLocal()]);
    return saved;
  }

  const { data, error } = await db
    .from("email_templates")
    .insert({
      name,
      description: template.description.trim(),
      subject: template.subject.trim(),
      design: template.design,
      source: template.source,
    })
    .select("id, name, description, subject, design, source, created_at")
    .single();
  if (error) throw explain("save the template", error.message);

  const saved = toTemplate(data);
  if (!saved) throw new Error("The template was saved but couldn't be read back.");
  return saved;
}

export async function deleteSavedTemplate(id: string): Promise<void> {
  if (!supabaseConfigured) {
    writeLocal(readLocal().filter((template) => template.id !== id));
    return;
  }
  const { error } = await db.from("email_templates").delete().eq("id", id);
  if (error) throw explain("delete the template", error.message);
}

/**
 * A saved template in the shape the gallery and builder already use.
 *
 * `build` copies every block with fresh ids: two broadcasts made from one
 * template must not share block ids, or editing either would confuse the
 * builder's selection and undo.
 */
export function asStarter(template: SavedTemplate): StarterTemplate {
  return {
    id: `saved:${template.id}`,
    label: template.name,
    description:
      template.description || (template.source === "imported" ? "Uploaded HTML email." : "Saved from the builder."),
    subject: template.subject || undefined,
    build: () => ({
      ...template.design,
      theme: { ...template.design.theme },
      blocks: template.design.blocks.map(duplicateBlock),
    }),
  };
}

/**
 * An uploaded email as a design: one Custom HTML block holding the file as
 * written, on a page in the file's own colour and at its own width.
 *
 * The content background is made transparent so the file's own wrapper
 * colours show through instead of a white panel of ours behind them.
 */
export function documentFromHtml(imported: ImportedHtml): EmailDocument {
  const theme = defaultTheme();
  const page = imported.pageBackground ?? "#ffffff";
  const block = createBlock("html", theme);
  return {
    version: 1,
    theme: {
      ...theme,
      pageBackground: page,
      contentBackground: "transparent",
      darkContentBackground: "transparent",
      contentWidth: imported.contentWidth ?? 600,
    },
    blocks: [{ ...block, html: imported.html, css: "" } as typeof block],
  };
}
