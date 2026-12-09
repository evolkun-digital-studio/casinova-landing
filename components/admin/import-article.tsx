"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileUp } from "lucide-react";
import { importFromForm, importFromStorage, startImport, type ImportResult } from "@/app/admin/import-actions";
import { Dialog } from "./editor/menu";

const FALLBACK_MAX = 4 * 1024 * 1024;

/** "Import from Word/PDF": uploads the file to R2, converts it and opens the new draft. */
export function ImportArticle({ onConverted, className }: { onConverted?: (r: ImportResult) => void; className?: string } = {}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (f: File) => {
    setError(null);
    setBusy(`Uploading ${f.name}…`);
    try {
      const start = await startImport({ name: f.name, size: f.size });
      if (start.error) return setError(start.error);
      let put: Response | null = null;
      try {
        put = await fetch(start.url!, { method: "PUT", body: f, headers: { "Content-Type": start.mime! } });
      } catch {
        put = null;
      }
      setBusy(`Converting ${f.name}…`);
      let res;
      const convertOnly = !!onConverted;
      if (put?.ok) res = await importFromStorage(start.key!, f.name, convertOnly);
      else if (f.size <= FALLBACK_MAX) {
        const fd = new FormData();
        fd.append("file", f);
        res = await importFromForm(fd, convertOnly);
      } else return setError(`${f.name}: upload to storage failed${put ? ` (${put.status})` : ""}. Check the R2 bucket CORS settings.`);
      if (res.error) return setError(res.error);
      if (onConverted) return onConverted(res);
      if (!res.id) return setError("Import failed.");
      const note = [`Imported “${res.title}” as a draft: ${res.words} words`, res.images ? `${res.images} image(s)` : "", ...(res.warnings ?? [])].filter(Boolean).join(". ");
      try {
        sessionStorage.setItem("casinova-import-note", note);
      } catch {}
      router.push(`/admin/articles/${res.id}`);
    } catch (e) {
      console.error("Import failed", e);
      setError(`Import failed: ${(e as Error)?.message || "check your connection, or reload if your session expired."}`);
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        hidden
        accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        onChange={(e) => e.target.files?.[0] && run(e.target.files[0])}
      />
      <button type="button" disabled={!!busy} onClick={() => fileRef.current?.click()} className={className ?? "admin-btn-ghost inline-flex items-center gap-2"} title="Create a draft from a Word (.docx) or PDF file">
        <FileUp className="h-4 w-4" /> {busy ? "Importing…" : "Import Word/PDF"}
      </button>
      {busy && (
        <Dialog title="Importing article" onClose={() => {}}>
          <p role="status" className="flex items-center gap-3 text-[15px] text-[#3c4149]">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#c4c8ce] border-t-[#0b6bde]" /> {busy}
          </p>
        </Dialog>
      )}
      {error && (
        <Dialog title="Import failed" onClose={() => setError(null)}>
          <p className="text-[15px] text-[#3c4149]">{error}</p>
        </Dialog>
      )}
    </>
  );
}
