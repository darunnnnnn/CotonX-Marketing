import { describe, expect, it } from "vitest";
import { walk } from "./blocks";
import { documentLinks, renderDocument } from "./render";
import { STARTER_TEMPLATES } from "./templates";
import { TEXTILE_TEMPLATES } from "./textileTemplates";
import { emailImageProblem } from "./upload";

const imagesOf = (template: (typeof TEXTILE_TEMPLATES)[number]) =>
  [...walk(template.build().blocks)].flatMap((block) =>
    block.kind === "image" ? [block.src] : block.kind === "product" ? [block.image] : [],
  );

describe("the textile templates", () => {
  it("offers five, all in the builder's starter list", () => {
    expect(TEXTILE_TEMPLATES).toHaveLength(5);
    const ids = STARTER_TEMPLATES.map((template) => template.id);
    for (const template of TEXTILE_TEMPLATES) expect(ids).toContain(template.id);
  });

  it.each(TEXTILE_TEMPLATES.map((t) => [t.label, t] as const))("%s renders as a finished email", (_, template) => {
    const rendered = renderDocument(template.build(), { values: { first_name: "Sofia" } });
    expect(rendered.content).toContain("<table");
    expect(rendered.content).not.toContain("not set yet");
    expect(rendered.content).not.toContain("<script");
    expect(rendered.text).toContain("Sofia");
    expect(template.subject.trim()).not.toBe("");
  });

  it.each(TEXTILE_TEMPLATES.map((t) => [t.label, t] as const))("%s has a picture in every image slot", (_, template) => {
    const images = imagesOf(template);
    expect(images.length).toBeGreaterThan(0);
    for (const src of images) expect(src).toMatch(/^https:\/\//);
  });

  it("gives every block a fresh id on every build", () => {
    for (const template of TEXTILE_TEMPLATES) {
      const first = [...walk(template.build().blocks)].map((block) => block.id);
      const second = [...walk(template.build().blocks)].map((block) => block.id);
      expect(new Set(first).size).toBe(first.length);
      expect(first.some((id) => second.includes(id))).toBe(false);
    }
  });

  it("links only to web addresses", () => {
    for (const template of TEXTILE_TEMPLATES) {
      for (const link of documentLinks(template.build())) expect(link).toMatch(/^https?:\/\//);
    }
  });
});

describe("uploading a picture", () => {
  it("accepts the formats mail clients show", () => {
    expect(emailImageProblem({ type: "image/jpeg", size: 200_000 })).toBeUndefined();
    expect(emailImageProblem({ type: "image/png", size: 200_000 })).toBeUndefined();
  });

  it("refuses SVG and other formats", () => {
    expect(emailImageProblem({ type: "image/svg+xml", size: 2_000 })).toMatch(/JPG, PNG/);
    expect(emailImageProblem({ type: "application/pdf", size: 2_000 })).toMatch(/JPG, PNG/);
  });

  it("refuses anything over 5 MB", () => {
    expect(emailImageProblem({ type: "image/jpeg", size: 6 * 1024 * 1024 })).toMatch(/5 MB/);
  });
});
