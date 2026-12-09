import "server-only";
import mammoth from "mammoth";
import { extractTextItems, getDocumentProxy } from "unpdf";
import { escapeHtml, htmlToText } from "@/lib/blog";
import { storeImage } from "@/lib/server/media-store";
import { sanitizeArticleHtml } from "@/lib/server/sanitize";

// Converts an uploaded Word (.docx) or PDF file into article fields.

export const IMPORT_TYPES = {
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", magic: (b: Buffer) => b.toString("ascii", 0, 4) === "PK\u0003\u0004" },
  pdf: { mime: "application/pdf", magic: (b: Buffer) => b.toString("ascii", 0, 5) === "%PDF-" },
} as const;
export type ImportKind = keyof typeof IMPORT_TYPES;
export const MAX_IMPORT = 20 * 1024 * 1024;

export type Imported = { title: string; excerpt: string; html: string; images: number; warnings: string[] };

const MAX_IMAGES = 30;

async function fromDocx(buf: Buffer, fileName: string): Promise<{ html: string; images: number; warnings: string[] }> {
  let images = 0;
  const warnings: string[] = [];
  const result = await mammoth.convertToHtml(
    { buffer: buf },
    {
      externalFileAccess: false,
      ignoreEmptyParagraphs: true,
      styleMap: ["p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => p:fresh"],
      convertImage: mammoth.images.imgElement(async (image) => {
        if (images >= MAX_IMAGES) return { src: "" };
        try {
          const saved = await storeImage(await image.readAsBuffer(), image.contentType, `${fileName.replace(/\.[^.]+$/, "")}-image-${images + 1}`);
          if ("error" in saved) {
            warnings.push(`An embedded image was skipped (${saved.error.split(": ").pop()}).`);
            return { src: "" };
          }
          images++;
          return { src: saved.url };
        } catch (e) {
          console.error("Import image upload failed", e);
          warnings.push("An embedded image could not be uploaded and was skipped.");
          return { src: "" };
        }
      }),
    },
  );
  return { html: result.value, images, warnings };
}

async function fromPdf(buf: Buffer): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { items } = await extractTextItems(pdf);

  // 1) rebuild lines
  type Line = { text: string; size: number; y: number; page: number };
  const lines: Line[] = [];
  items.forEach((pageItems, page) => {
    let cur: Line | null = null;
    for (const it of pageItems) {
      if (!cur) cur = { text: "", size: 0, y: it.y, page };
      cur.text += it.str;
      if (it.str.trim()) cur.size = Math.max(cur.size, Math.round(it.fontSize * 10) / 10);
      if (it.hasEOL) {
        if (cur.text.trim()) lines.push({ ...cur, text: cur.text.replace(/\s+/g, " ").trim() });
        cur = null;
      }
    }
    if (cur?.text.trim()) lines.push({ ...cur, text: cur.text.replace(/\s+/g, " ").trim() });
  });
  if (!lines.length) return "";

  // 2) body font size = the size covering the most characters
  const bySize = new Map<number, number>();
  for (const l of lines) bySize.set(l.size, (bySize.get(l.size) ?? 0) + l.text.length);
  const body = [...bySize.entries()].sort((a, b) => b[1] - a[1])[0][0] || 12;
  const headingSizes = [...new Set(lines.filter((l) => l.size >= body * 1.12 && l.text.length < 160).map((l) => l.size))].sort((a, b) => b - a);
  const level = (size: number) => (size < body * 1.12 ? 0 : headingSizes.indexOf(size) === 0 && headingSizes.length > 2 ? 1 : headingSizes.indexOf(size) <= 1 ? 2 : 3);

  // 3) group into blocks
  const out: string[] = [];
  let para: string[] = [];
  let list: string[] = [];
  let prev: Line | null = null;
  const flushPara = () => {
    if (para.length) out.push(`<p>${escapeHtml(para.join(" ").replace(/(\w)- (\w)/g, "$1$2"))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list.length) out.push(`<ul>${list.map((li) => `<li>${escapeHtml(li)}</li>`).join("")}</ul>`);
    list = [];
  };
  const BULLET = /^([•●▪◦‣\-–*]|\d{1,2}[.)])\s+/;
  for (const l of lines) {
    if (/^\d{1,4}$/.test(l.text) || /^page \d+( of \d+)?$/i.test(l.text)) continue; // page numbers
    const lv = level(l.size);
    const gap = prev && prev.page === l.page ? Math.abs(prev.y - l.y) : Infinity;
    if (lv) {
      flushPara();
      flushList();
      const tag = lv === 1 ? "h1" : lv === 2 ? "h2" : "h3";
      const last = out[out.length - 1];
      // multi-line heading: merge with the previous heading of the same level
      if (prev && level(prev.size) === lv && gap < l.size * 1.8 && last?.startsWith(`<${tag}>`)) out[out.length - 1] = last.replace(`</${tag}>`, ` ${escapeHtml(l.text)}</${tag}>`);
      else out.push(`<${tag}>${escapeHtml(l.text)}</${tag}>`);
    } else if (BULLET.test(l.text)) {
      flushPara();
      list.push(l.text.replace(BULLET, ""));
    } else if (list.length && gap < body * 1.6 && !/[.!?:]$/.test(list[list.length - 1])) {
      list[list.length - 1] += ` ${l.text}`;
    } else {
      flushList();
      if (para.length && (gap > body * 1.9 || (prev && level(prev.size)))) flushPara();
      para.push(l.text);
    }
    prev = l;
  }
  flushPara();
  flushList();
  return out.join("\n");
}

/** Splits off the document title, normalises headings and sanitises the body. */
function finish(rawHtml: string, fileName: string): { title: string; excerpt: string; html: string } {
  let html = rawHtml;
  let title = "";
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  if (h1) {
    title = htmlToText(h1[1]);
    html = html.replace(h1[0], "");
  } else {
    const first = /^\s*<(h2|h3|p)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(html);
    const text = first ? htmlToText(first[2]) : "";
    if (first && text.length > 3 && text.length <= 150 && !/[.!?]$/.test(text)) {
      title = text;
      html = html.replace(first[0], "");
    }
  }
  html = html
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, "<h2>$1</h2>")
    .replace(/<h[56]\b[^>]*>([\s\S]*?)<\/h[56]>/gi, "<h4>$1</h4>")
    .replace(/<a id="[^"]*"><\/a>/g, "")
    .replace(/<p>\s*<\/p>/g, "");
  html = sanitizeArticleHtml(html);
  if (!title) title = fileName.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim();
  const firstPara = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(html);
  let excerpt = firstPara ? htmlToText(firstPara[1]) : "";
  if (excerpt.length > 200) excerpt = `${excerpt.slice(0, 197).replace(/\s+\S*$/, "")}…`;
  return { title: title.slice(0, 200), excerpt, html };
}

export async function convertDocument(buf: Buffer, kind: ImportKind, fileName: string): Promise<Imported> {
  if (kind === "docx") {
    const r = await fromDocx(buf, fileName);
    return { ...finish(r.html, fileName), images: r.images, warnings: r.warnings };
  }
  const warnings = ["PDF formatting is reconstructed from font sizes. Check headings, lists and paragraph breaks. Images in PDFs are not imported."];
  return { ...finish(await fromPdf(buf), fileName), images: 0, warnings };
}
