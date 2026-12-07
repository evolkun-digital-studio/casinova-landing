"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { setArticleStatus } from "@/app/admin/article-actions";
import { Dialog } from "@/components/admin/editor/menu";
import { fmtDateTime, StatusBadge } from "@/components/admin/ui";
import { formatDate, isLive, postId, type Post } from "@/lib/blog";

export function ArticleTable({ posts, canPublish, canDelete }: { posts: Post[]; canPublish: boolean; canDelete: boolean }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [confirmIds, setConfirmIds] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const allRef = useRef<HTMLInputElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const visible = posts.filter((post) => !removed.has(postId(post)));
  const chosen = visible.filter((post) => confirmIds?.includes(postId(post)));
  const live = chosen.filter((post) => isLive(post)).length;
  useEffect(() => { if (allRef.current) allRef.current.indeterminate = selected.size > 0 && selected.size < visible.length; }, [selected, visible.length]);
  const openDelete = (ids: string[]) => { setMessage(""); setSelected(new Set(ids)); setConfirmIds(ids); };
  const close = () => { if (busy) return; setConfirmIds(null); requestAnimationFrame(() => actionRef.current?.focus()); };
  const deleteSelected = async () => {
    if (!confirmIds || busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/blog/articles/bulk-delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: confirmIds }) });
      const data: { deleted?: string[]; failed?: { id: string; error: string }[]; error?: string } = await response.json();
      const deleted = data.deleted ?? [];
      const failed = data.failed ?? (data.error ? confirmIds.map((id) => ({ id, error: data.error! })) : []);
      setRemoved((current) => new Set([...current, ...deleted]));
      setSelected(new Set(failed.map((failure) => failure.id)));
      setConfirmIds(null);
      setMessage(failed.length ? failed.map((failure) => `${posts.find((p) => postId(p) === failure.id)?.title ?? failure.id}: ${failure.error}`).join("; ") : `${deleted.length} ${deleted.length === 1 ? "article" : "articles"} deleted`);
      requestAnimationFrame(() => actionRef.current?.focus());
    } catch { setConfirmIds(null); setMessage("Deletion failed. Please try again."); requestAnimationFrame(() => actionRef.current?.focus()); }
    finally { setBusy(false); }
  };
  return <>
    {selected.size > 0 && <div className="sticky top-2 z-30 mt-6 flex flex-wrap items-center gap-4 rounded-xl border border-line bg-panel px-4 py-3 text-sm text-text"><span>{selected.size} selected</span><button ref={actionRef} type="button" className="rounded-lg bg-red-700 px-3 py-1.5 text-white hover:bg-red-600" onClick={() => openDelete([...selected])}>Delete</button><button type="button" onClick={() => setSelected(new Set())}>Clear selection</button></div>}
    {message && <p role="status" className="mt-4 rounded-xl border border-line bg-panel p-3 text-sm text-text">{message}</p>}
      <div className="mt-6 overflow-x-auto rounded-2xl border border-line">
        <table className="w-full text-left text-sm">
          <thead className="bg-panel text-xs uppercase tracking-wider text-subtle">
            <tr>
              {canDelete && <th className="px-4 py-3"><input ref={allRef} type="checkbox" aria-label="Select all articles" checked={visible.length > 0 && visible.every((p) => selected.has(postId(p)))} onChange={(e) => setSelected(e.target.checked ? new Set(visible.map(postId)) : new Set())} /></th>}
              <th className="px-4 py-3">Title</th>
              <th className="px-4 py-3">Category</th>
              <th className="px-4 py-3">Date</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((p) => {
              const id = postId(p);
              const s = p.status ?? "published";
              return (
                <tr key={id} className={`border-t border-line align-top ${selected.has(id) ? "bg-sky-500/10" : ""}`}>
                  {canDelete && <td className="px-4 py-3"><input type="checkbox" aria-label={`Select article: ${p.title}`} checked={selected.has(id)} onClick={(event) => event.stopPropagation()} onChange={(event) => setSelected((current) => { const next = new Set(current); if (event.target.checked) next.add(id); else next.delete(id); return next; })} /></td>}
                  <td className="px-4 py-3">
                    <Link href={`/admin/articles/${id}`} className="font-medium text-text hover:text-lime">
                      {p.title}
                    </Link>
                    <div className="text-xs text-subtle">
                      /blog/{p.slug} · {p.author ?? "Casinova Team"}
                      {p.type === "news" && " · News"}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-muted">{p.category}</td>
                  <td className="px-4 py-3 text-muted">
                    {formatDate(p.date)}
                    {s === "scheduled" && p.publishAt && <div className="text-xs text-sky-700">→ {fmtDateTime(p.publishAt)}</div>}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={p.status} />
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-3 whitespace-nowrap text-xs">
                      <Link href={`/admin/articles/${id}`} className="text-muted hover:text-text">
                        Edit
                      </Link>
                      <Link href={`/admin/articles/${id}/history`} className="text-muted hover:text-text">
                        History
                      </Link>
                      {s === "published" && (
                        <a href={`/blog/${p.slug}`} target="_blank" rel="noreferrer" className="text-muted hover:text-text">
                          View ↗
                        </a>
                      )}
                      {canPublish && s !== "published" && s !== "scheduled" && (
                        <form action={setArticleStatus.bind(null, id, "published")}>
                          <button className="text-lime hover:underline">Publish</button>
                        </form>
                      )}
                      {canPublish && s === "published" && (
                        <form action={setArticleStatus.bind(null, id, "draft")}>
                          <button className="text-gold hover:underline">Unpublish</button>
                        </form>
                      )}
                      {canPublish && s !== "archived" && (
                        <form action={setArticleStatus.bind(null, id, "archived")}>
                          <button className="text-subtle hover:text-text">Archive</button>
                        </form>
                      )}
                      {canDelete && <button type="button" className="text-red-400 hover:underline" onClick={() => openDelete([id])}>Delete</button>}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!visible.length && (
              <tr>
                <td colSpan={canDelete ? 6 : 5} className="px-4 py-10 text-center text-muted">
                  No articles match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    {confirmIds && <Dialog title={`Delete ${chosen.length} ${chosen.length === 1 ? "article" : "articles"}?`} onClose={close}>
      <p className="text-sm text-[#50565f]">This permanently removes the selected articles, their history and their URLs. This can&apos;t be undone.</p>
      {live > 0 && <p className="mt-3 text-sm font-medium text-red-700">{live} of these are live. Their /blog/ links will stop working.</p>}
      <ul className="my-4 max-h-48 space-y-1 overflow-y-auto rounded-lg bg-[#f5f6f8] p-3 text-sm text-[#15181d]">{chosen.map((post) => <li key={postId(post)}>{post.title}</li>)}</ul>
      <div className="flex justify-end gap-3"><button type="button" autoFocus disabled={busy} onClick={close} className="rounded-lg px-4 py-2 text-sm text-[#50565f]">Cancel</button><button type="button" disabled={busy} onClick={deleteSelected} className="rounded-lg bg-red-700 px-4 py-2 text-sm text-white disabled:opacity-60">{busy ? "Deleting..." : `Delete ${chosen.length} ${chosen.length === 1 ? "article" : "articles"}`}</button></div>
    </Dialog>}
  </>;
}
