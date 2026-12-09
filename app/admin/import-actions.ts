"use server";

import { randomBytes } from "node:crypto";
import { CATEGORIES, countWords, htmlToText } from "@/lib/blog";
import { assertUser } from "@/lib/server/admin-auth";
import { convertDocument, IMPORT_TYPES, MAX_IMPORT, type ImportKind } from "@/lib/server/doc-import";
import { deleteR2, getR2, presignPutR2 } from "@/lib/server/r2";
import { saveArticle } from "./article-actions";

export type ImportResult = { id?: string; title?: string; excerpt?: string; html?: string; words?: number; images?: number; warnings?: string[]; error?: string };

const KEY_RE = /^imports\/[a-z0-9]+-[a-f0-9]{8}\.(docx|pdf)$/;
const kindOf = (name: string): ImportKind | null => {
  const ext = name.toLowerCase().split(".").pop();
  return ext === "docx" || ext === "pdf" ? ext : null;
};
const unsupported = (name: string) =>
  /\.doc$/i.test(name) ? `${name}: old .doc files aren't supported. Open it in Word and use Save As → .docx.` : `${name}: only Word (.docx) and PDF files can be imported.`;

/** Step 1: presigned URL so the browser uploads the document straight to R2. */
export async function startImport(file: { name: string; size: number }): Promise<{ key?: string; url?: string; mime?: string; error?: string }> {
  try {
    await assertUser("articles.create");
    const name = String(file?.name ?? "");
    const kind = kindOf(name);
    if (!kind) return { error: unsupported(name) };
    const size = Number(file?.size);
    if (!Number.isInteger(size) || size <= 0) return { error: `${name}: the file is empty.` };
    if (size > MAX_IMPORT) return { error: `${name}: max 20 MB.` };
    const key = `imports/${Date.now().toString(36)}-${randomBytes(4).toString("hex")}.${kind}`;
    const mime = IMPORT_TYPES[kind].mime;
    return { key, mime, url: await presignPutR2(key, mime, size) };
  } catch (e) {
    console.error("Import presign failed", e);
    return { error: e instanceof Error && /session|permission/.test(e.message) ? e.message : "Import could not start. Check the R2 configuration." };
  }
}

/** Step 2a: convert a document already uploaded to R2. */
export async function importFromStorage(key: string, name: string, convertOnly = false): Promise<ImportResult> {
  if (typeof key !== "string" || !KEY_RE.test(key)) return { error: "Invalid upload." };
  try {
    await assertUser("articles.create");
    const { data } = await getR2(key);
    return await createDraft(data, kindOf(key)!, String(name).slice(0, 200), convertOnly);
  } catch (e) {
    console.error("Import failed", e);
    return { error: e instanceof Error && /session|permission/.test(e.message) ? e.message : `${name}: the file could not be read. Is it a valid, unprotected document?` };
  } finally {
    await deleteR2(key).catch(() => {});
  }
}

/** Step 2b (fallback when direct upload is unavailable): small files sent through the server. */
export async function importFromForm(fd: FormData, convertOnly = false): Promise<ImportResult> {
  const f = fd.get("file");
  if (!(f instanceof File)) return { error: "No file selected." };
  const kind = kindOf(f.name);
  if (!kind) return { error: unsupported(f.name) };
  if (f.size > 4 * 1024 * 1024) return { error: `${f.name}: too large to upload without direct storage access.` };
  try {
    await assertUser("articles.create");
    return await createDraft(Buffer.from(await f.arrayBuffer()), kind, f.name.slice(0, 200), convertOnly);
  } catch (e) {
    console.error("Import failed", e);
    return { error: e instanceof Error && /session|permission/.test(e.message) ? e.message : `${f.name}: the file could not be read. Is it a valid, unprotected document?` };
  }
}

async function createDraft(buf: Buffer, kind: ImportKind, name: string, convertOnly: boolean): Promise<ImportResult> {
  if (!IMPORT_TYPES[kind].magic(buf)) return { error: `${name}: this doesn't look like a real ${kind === "pdf" ? "PDF" : "Word .docx"} file.` };
  const doc = await convertDocument(buf, kind, name);
  const words = countWords(htmlToText(doc.html));
  if (words < 20) return { error: kind === "pdf" ? `${name}: no text found. Scanned PDFs (images of text) can't be imported.` : `${name}: the document has no text.` };

  // Editor import: return the converted fields; the editor fills them in and the user saves.
  if (convertOnly) return { title: doc.title, excerpt: doc.excerpt, html: doc.html, words, images: doc.images, warnings: doc.warnings };

  const base = doc.title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100) || "imported-article";
  for (let n = 1; n <= 20; n++) {
    const res = await saveArticle(
      {
        id: null,
        title: doc.title,
        slug: n === 1 ? base : `${base}-${n}`,
        excerpt: doc.excerpt,
        type: "blog",
        category: CATEGORIES[0],
        tags: [],
        date: new Date().toISOString().slice(0, 10),
        cover: "",
        content: doc.html,
        seo: { breadcrumbs: true, twitterCard: "summary_large_image" },
        enrichment: { takeaways: [], faq: [] },
      },
      "save", // always a draft
    );
    if (res.field === "slug" && /already used/.test(res.error ?? "")) continue;
    if (res.error) return { error: res.error };
    return { id: res.id, title: doc.title, words, images: doc.images, warnings: doc.warnings };
  }
  return { error: "Couldn't find a free link for this article. Rename the title and try again." };
}
