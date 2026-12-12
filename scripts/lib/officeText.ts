/**
 * Plain text out of .docx, .xlsx and .pptx, with no dependencies.
 *
 * All three are zip archives of XML. Node ships zlib, and a zip's central
 * directory is a simple table, so reading one needs forty lines rather than a
 * package. The older binary formats (.doc, .xls, .ppt) are not zip files and
 * are not read here; their originals are still kept.
 */

import { inflateRawSync } from "node:zlib";

type Entry = { name: string; method: number; size: number; offset: number };

function entries(zip: Buffer): Entry[] {
  // End of central directory: signature 0x06054b50, within the last 64 KB.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file");

  const count = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  const out: Entry[] = [];
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) break;
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLen = zip.readUInt16LE(at + 28);
    const extraLen = zip.readUInt16LE(at + 30);
    const commentLen = zip.readUInt16LE(at + 32);
    const offset = zip.readUInt32LE(at + 42);
    out.push({ name: zip.toString("utf8", at + 46, at + 46 + nameLen), method, size, offset });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function read(zip: Buffer, entry: Entry): string {
  const nameLen = zip.readUInt16LE(entry.offset + 26);
  const extraLen = zip.readUInt16LE(entry.offset + 28);
  const start = entry.offset + 30 + nameLen + extraLen;
  const raw = zip.subarray(start, start + entry.size);
  const data = entry.method === 8 ? inflateRawSync(raw) : raw;
  return data.toString("utf8");
}

const decode = (xml: string) =>
  xml
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");

function docx(files: Map<string, string>) {
  const xml = files.get("word/document.xml") ?? "";
  return decode(
    xml
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<\/w:tc>/g, "\t")
      .replace(/<\/w:p>|<\/w:tr>|<w:br\/>/g, "\n")
      .replace(/<[^>]+>/g, ""),
  );
}

function pptx(files: Map<string, string>) {
  const slides = [...files.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  return slides
    .map((name, i) => `--- slide ${i + 1} ---\n` + decode(files.get(name)!.replace(/<\/a:p>/g, "\n").replace(/<[^>]+>/g, "")))
    .join("\n");
}

/* A sheet becomes tab-separated rows, in cell order, so a price table keeps
   its columns lined up for the model. */
function xlsx(files: Map<string, string>) {
  const shared: string[] = [];
  const sst = files.get("xl/sharedStrings.xml") ?? "";
  for (const si of sst.match(/<si>[\s\S]*?<\/si>/g) ?? []) {
    shared.push(decode((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join("")));
  }

  const workbook = files.get("xl/workbook.xml") ?? "";
  const names = [...workbook.matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => decode(m[1]));

  const sheets = [...files.keys()]
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));

  const col = (ref: string) => {
    const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
    let n = 0;
    for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  };

  return sheets
    .map((name, i) => {
      const xml = files.get(name)!;
      const lines: string[] = [];
      for (const row of xml.match(/<row[^>]*>[\s\S]*?<\/row>/g) ?? []) {
        const cells: string[] = [];
        for (const c of row.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? []) {
          const ref = /r="([A-Z]+\d+)"/.exec(c)?.[1] ?? "A1";
          const type = /t="(\w+)"/.exec(c)?.[1];
          const v = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1];
          const inline = /<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/.exec(c)?.[1];
          let value = "";
          if (type === "s" && v !== undefined) value = shared[Number(v)] ?? "";
          else if (type === "inlineStr" && inline !== undefined) value = decode(inline);
          else if (v !== undefined) value = decode(v);
          cells[col(ref)] = value.replace(/[\t\n]+/g, " ").trim();
        }
        if (cells.some((v) => v)) lines.push(Array.from(cells, (v) => v ?? "").join("\t"));
      }
      return `--- sheet: ${names[i] ?? i + 1} ---\n${lines.join("\n")}`;
    })
    .join("\n\n");
}

/** Text of an Office file, or null when the format is not one read here. */
export function officeText(buffer: Buffer, filename: string, mimeType: string): string | null {
  const ext = (/\.([a-z0-9]+)$/i.exec(filename)?.[1] ?? "").toLowerCase();
  if (ext === "csv" || ext === "txt" || mimeType === "text/csv" || mimeType === "text/plain") {
    return buffer.toString("utf8");
  }
  const kind = ["docx", "xlsx", "xlsm", "pptx"].includes(ext)
    ? ext
    : /wordprocessingml/.test(mimeType)
      ? "docx"
      : /spreadsheetml/.test(mimeType)
        ? "xlsx"
        : /presentationml/.test(mimeType)
          ? "pptx"
          : null;
  if (!kind) return null;

  const zip = entries(buffer);
  const wanted = zip.filter((e) =>
    kind === "docx"
      ? e.name === "word/document.xml"
      : kind === "pptx"
        ? /^ppt\/slides\/slide\d+\.xml$/.test(e.name)
        : e.name === "xl/sharedStrings.xml" || e.name === "xl/workbook.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name),
  );
  const files = new Map(wanted.map((e) => [e.name, read(buffer, e)]));
  const text = kind === "docx" ? docx(files) : kind === "pptx" ? pptx(files) : xlsx(files);
  return text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
