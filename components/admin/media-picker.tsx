"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Upload, X } from "lucide-react";
import { completeDirectUpload, searchMedia, startDirectUpload, uploadMedia } from "@/app/admin/media-actions";
import type { MediaAsset } from "@/lib/server/media-store";

const MAX = 8 * 1024 * 1024;
const FALLBACK_MAX = 4 * 1024 * 1024; // stays under typical host request limits

/** Uploads files one request at a time so each stays under the Server Action body limit; never throws. */
export async function uploadEach(files: FileList | File[]): Promise<{ assets: MediaAsset[]; errors: string[] }> {
  const assets: MediaAsset[] = [];
  const errors: string[] = [];
  for (const f of Array.from(files).slice(0, 20)) {
    if (f.size > MAX) {
      errors.push(`${f.name}: max 8 MB.`);
      continue;
    }
    try {
      // 1) browser -> R2 directly via a presigned URL (no app-server size limit)
      const start = await startDirectUpload({ name: f.name, type: f.type, size: f.size });
      if (start.error) {
        errors.push(start.error);
        continue;
      }
      let put: Response | null = null;
      try {
        put = await fetch(start.url!, { method: "PUT", body: f, headers: { "Content-Type": f.type } });
      } catch {
        put = null; // network/CORS failure
      }
      if (put?.ok) {
        const done = await completeDirectUpload(start.filename!, f.name);
        if (done.asset) assets.push(done.asset);
        else errors.push(done.error ?? `${f.name}: upload failed.`);
        continue;
      }
      // 2) fallback: through the app server (works for smaller files even if bucket CORS isn't set up)
      if (f.size > FALLBACK_MAX) {
        errors.push(`${f.name}: direct upload to storage failed${put ? ` (${put.status})` : ""}. Check the R2 bucket CORS settings.`);
        continue;
      }
      const fd = new FormData();
      fd.append("file", f);
      const r = await uploadMedia(fd);
      assets.push(...r.assets);
      errors.push(...r.errors);
    } catch {
      errors.push(`${f.name}: upload failed. Check your connection, or reload if your session expired.`);
    }
  }
  return { assets, errors };
}

/** Modal for choosing (or uploading) an image from the media library. */
export function MediaPicker({ onSelect, onClose }: { onSelect: (a: MediaAsset) => void; onClose: () => void }) {
  const [items, setItems] = useState<MediaAsset[] | null>(null);
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setTimeout(
      () =>
        searchMedia(q)
          .then(setItems)
          .catch(() => {
            setItems((cur) => cur ?? []);
            setErr("Couldn't load the media library. Your session may have expired; reload and sign in again.");
          }),
      q ? 250 : 0,
    );
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const upload = (files: FileList) =>
    start(async () => {
      const r = await uploadEach(files);
      setErr(r.errors.join(" "));
      if (r.assets.length === 1) onSelect(r.assets[0]);
      else setItems((cur) => [...r.assets, ...(cur ?? [])]);
    });

  return (
    <div className="fixed inset-0 z-[60] grid place-items-center bg-black/70 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Choose an image"
        className="flex max-h-[85dvh] w-full max-w-4xl flex-col rounded-2xl border border-line bg-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-line p-4">
          <h2 className="font-medium text-text">Media library</h2>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className="admin-input ml-auto max-w-xs" />
          <input ref={fileRef} type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={(e) => e.target.files?.length && upload(e.target.files)} />
          <button type="button" disabled={pending} onClick={() => fileRef.current?.click()} className="admin-btn gap-2">
            <Upload className="h-4 w-4" /> {pending ? "Uploading…" : "Upload"}
          </button>
          <button type="button" onClick={onClose} aria-label="Close" className="text-muted hover:text-text">
            <X className="h-5 w-5" />
          </button>
        </div>
        {err && <p className="px-4 pt-3 text-sm text-orange">{err}</p>}
        <div className="grid grid-cols-2 gap-3 overflow-y-auto p-4 sm:grid-cols-4">
          {items === null && <p className="col-span-full text-sm text-muted">Loading…</p>}
          {items?.length === 0 && <p className="col-span-full text-sm text-muted">No images yet. Upload one to get started.</p>}
          {items?.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => onSelect(a)}
              className="group overflow-hidden rounded-xl border border-line text-left transition hover:border-lime"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={a.url} alt={a.alt ?? ""} className="aspect-[4/3] w-full object-cover" loading="lazy" />
              <p className="truncate px-2 py-1.5 text-xs text-muted group-hover:text-text">{a.title || a.originalName}</p>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
