"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { DOMSerializer } from "@tiptap/pm/model";
import {
  AlignLeft,
  AlertTriangle,
  BookOpenCheck,
  ChevronDown,
  FileSearch,
  HelpCircle,
  ListTree,
  Maximize2,
  Minimize2,
  PenLine,
  RefreshCw,
  Search,
  SpellCheck,
  Sparkles,
  Type,
  Wand2,
} from "lucide-react";
import type { AiAction, AiArticle, AiBrief, AiConfig, AiFaq, AiResponse, AiTransformAction, AiUsage } from "@/lib/ai-types";
import { splitAiBlocks } from "@/lib/ai-types";
import { countWords, htmlToText } from "@/lib/blog";
import { Dialog, MenuItem, MenuLabel, MenuSep } from "../editor/menu";

const btnPrimary = "admin-btn-primary inline-flex h-10 items-center gap-2 px-4 text-[15px] font-semibold disabled:opacity-50";
const btnGhost = "admin-btn-ghost inline-flex h-10 items-center gap-2 px-4 text-[15px] font-medium disabled:opacity-50";

// ---------- request hook: one request at a time, cancellable ----------

function useAi() {
  const [busy, setBusy] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const ctrl = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!busy) return;
    const start = Date.now();
    const t = setInterval(() => setElapsed(Math.round((Date.now() - start) / 1000)), 1000);
    return () => {
      clearInterval(t);
      setElapsed(0);
    };
  }, [busy]);

  const run = useCallback(async (label: string, body: Record<string, unknown> & { action: AiAction }): Promise<AiResponse> => {
    if (ctrl.current) return { error: "Another AI request is still running." };
    const c = new AbortController();
    ctrl.current = c;
    setBusy(label);
    try {
      const res = await fetch("/api/admin/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: c.signal });
      const json = (await res.json().catch(() => ({ error: `Request failed (${res.status}).` }))) as AiResponse;
      if (!res.ok && !json.error) json.error = `Request failed (${res.status}).`;
      return json;
    } catch (e) {
      return { error: (e as Error).name === "AbortError" ? "Cancelled." : "Network error. Check your connection and try again." };
    } finally {
      ctrl.current = null;
      setBusy(null);
    }
  }, []);

  const cancel = useCallback(() => ctrl.current?.abort(), []);
  useEffect(() => () => ctrl.current?.abort(), []);
  return { busy, elapsed, run, cancel };
}

function Progress({ label, elapsed, onCancel }: { label: string; elapsed: number; onCancel: () => void }) {
  return (
    <div role="status" className="flex items-center gap-3 rounded-xl bg-[#f1f2f4] px-4 py-3 text-sm text-[#3c4149]">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#c4c8ce] border-t-[#0b6bde]" />
      <span>
        {label}… {elapsed}s{elapsed > 25 ? " · full articles can take up to a minute or two" : ""}
      </span>
      <button type="button" onClick={onCancel} className="ml-auto font-medium text-[#b42318] hover:underline">
        Cancel
      </button>
    </div>
  );
}

const UsageLine = ({ usage }: { usage?: AiUsage }) =>
  usage ? (
    <p className="text-xs text-[#8a9099]">
      {usage.model} · {(usage.inputTokens + usage.outputTokens).toLocaleString()} tokens ({usage.inputTokens.toLocaleString()} in / {usage.outputTokens.toLocaleString()} out)
      {usage.costUsd !== null ? ` · est. $${usage.costUsd.toFixed(4)}` : ""}
    </p>
  ) : null;

const ErrorNote = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="rounded-xl bg-[#fdecea] px-4 py-3 text-sm text-[#b42318]">
    {children}
  </p>
);

// ---------- selection helpers ----------

type Captured = { from: number; to: number; html: string; text: string; inline: boolean };

function capture(editor: Editor, action: AiTransformAction): Captured | null {
  const { state } = editor;
  const { doc, selection } = state;
  let { from, to } = selection;
  const top: { start: number; end: number; heading: boolean }[] = [];
  doc.forEach((node, offset) => top.push({ start: offset, end: offset + node.nodeSize, heading: node.type.name === "heading" && node.attrs.level === 2 }));
  const idx = top.findIndex((b) => from >= b.start && from < b.end);

  if (action === "regenerate_section") {
    if (idx < 0) return null;
    let s = idx;
    while (s > 0 && !top[s].heading) s--;
    let e = idx + 1;
    while (e < top.length && !top[e].heading) e++;
    from = top[s].start;
    to = top[e - 1].end;
  } else if (selection.empty) {
    if (idx < 0) return null;
    from = top[idx].start;
    to = top[idx].end;
  }
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  const inline = $from.sameParent($to) && $from.parent.isTextblock && $from.depth > 0;
  const frag = DOMSerializer.fromSchema(editor.schema).serializeFragment(doc.slice(from, to).content);
  const div = document.createElement("div");
  div.appendChild(frag);
  const html = inline ? `<p>${div.innerHTML}</p>` : div.innerHTML;
  const text = doc.textBetween(from, to, " ");
  if (text.trim().length < 3) return null;
  return { from, to, html, text, inline };
}

// ---------- AI tools menu + preview ----------

type Ctx = { title: string; focusKeyword: string; html: string };
type Preview =
  | { kind: "transform"; action: AiTransformAction; label: string; cap: Captured; res: AiResponse }
  | { kind: "outline"; res: AiResponse }
  | { kind: "faqs"; res: AiResponse }
  | { kind: "meta"; res: AiResponse }
  | { kind: "seo"; res: AiResponse };

const TOOLS: { action: AiTransformAction; label: string; icon: ReactNode }[] = [
  { action: "rewrite", label: "Rewrite selected text", icon: <PenLine className="h-4 w-4" /> },
  { action: "humanise", label: "Humanise tone", icon: <Wand2 className="h-4 w-4" /> },
  { action: "readability", label: "Improve readability", icon: <BookOpenCheck className="h-4 w-4" /> },
  { action: "grammar", label: "Fix grammar", icon: <SpellCheck className="h-4 w-4" /> },
  { action: "expand", label: "Expand content", icon: <Maximize2 className="h-4 w-4" /> },
  { action: "shorten", label: "Shorten content", icon: <Minimize2 className="h-4 w-4" /> },
  { action: "regenerate_section", label: "Regenerate section", icon: <RefreshCw className="h-4 w-4" /> },
];

export type ApplyArticle = (a: AiArticle, brief: AiBrief, saveDraft: boolean) => void;

export function AiAssistant({
  editor,
  postId,
  canSaveDraft,
  getContext,
  onApplyArticle,
  onApplyFaqs,
  onApplyMeta,
}: {
  editor: Editor | null;
  postId: string | null;
  canSaveDraft: boolean;
  getContext: () => Ctx;
  onApplyArticle: ApplyArticle;
  onApplyFaqs: (f: AiFaq[]) => void;
  onApplyMeta: (title: string, description: string) => void;
}) {
  const ai = useAi();
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [menu, setMenu] = useState(false);
  const [generator, setGenerator] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch("/api/admin/ai")
      .then((r) => (r.ok ? r.json() : null))
      .then((c: AiConfig | null) => setConfig(c ?? { configured: false, plagiarism: false, model: "" }))
      .catch(() => setConfig({ configured: false, plagiarism: false, model: "" }));
  }, []);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => !menuRef.current?.contains(e.target as Node) && setMenu(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const base = () => {
    const c = getContext();
    return { postId, title: c.title, focusKeyword: c.focusKeyword, html: c.html };
  };

  const transform = async (action: AiTransformAction, label: string, cap?: Captured) => {
    setMenu(false);
    if (!editor) return;
    const c = cap ?? capture(editor, action);
    if (!c) return setError("Place the cursor in a paragraph or select the text you want to change.");
    setPreview({ kind: "transform", action, label, cap: c, res: {} });
    const res = await ai.run(label, { action, ...base(), selection: c.html });
    setPreview({ kind: "transform", action, label, cap: c, res });
  };

  const docAction = async (kind: "outline" | "faqs" | "meta" | "seo", label: string) => {
    setMenu(false);
    setPreview({ kind, res: {} } as Preview);
    const res = await ai.run(label, { action: kind, ...base() });
    setPreview({ kind, res } as Preview);
  };

  const regenerate = () => {
    if (!preview) return;
    if (preview.kind === "transform") transform(preview.action, preview.label, preview.cap);
    else docAction(preview.kind, { outline: "Generating outline", faqs: "Generating FAQs", meta: "Writing meta description", seo: "Reviewing SEO" }[preview.kind]);
  };

  const accept = () => {
    if (!preview || !editor) return;
    const r = preview.res;
    if (preview.kind === "transform" && r.html) {
      const { from, to, text, inline } = preview.cap;
      if (to > editor.state.doc.content.size || editor.state.doc.textBetween(from, to, " ") !== text) return setError("The text changed while the suggestion was generated. Select it again and retry.");
      const html = inline && /^<p>[\s\S]*<\/p>$/.test(r.html.trim()) && (r.html.match(/<p>/g) ?? []).length === 1 ? r.html.trim().slice(3, -4) : r.html;
      editor.chain().focus().insertContentAt({ from, to }, html).run();
    } else if (preview.kind === "outline" && r.html) {
      const empty = htmlToText(editor.getHTML()).length === 0;
      if (empty) editor.chain().focus().setContent(r.html, { emitUpdate: true }).run();
      else editor.chain().focus().insertContent(r.html).run();
    } else if (preview.kind === "faqs" && r.faqs) onApplyFaqs(r.faqs);
    else if ((preview.kind === "meta" || preview.kind === "seo") && r.metaTitle) onApplyMeta(r.metaTitle, r.metaDescription ?? "");
    setPreview(null);
  };

  const closePreview = () => {
    ai.cancel();
    setPreview(null);
  };

  const disabled = !config?.configured;
  const tip = config && !config.configured ? "Add OPENAI_API_KEY to the server environment to enable AI tools" : undefined;

  return (
    <>
      <div ref={menuRef} className="relative flex">
        <button
          type="button"
          disabled={disabled || !!ai.busy}
          title={tip ?? "Generate a full article with AI"}
          onClick={() => setGenerator(true)}
          className="inline-flex h-10 items-center gap-2 rounded-l-xl border border-[#d5d8dd] bg-white pl-3 pr-2.5 text-sm font-medium text-[#15181d] hover:bg-[#f7f8f9] disabled:opacity-45"
        >
          <Sparkles className="h-4 w-4 text-[#0b6bde]" /> <span className="max-md:hidden">Generate with AI</span>
        </button>
        <button
          type="button"
          aria-label="AI editing tools"
          aria-expanded={menu}
          title={tip ?? "AI editing tools"}
          disabled={disabled || !!ai.busy}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setMenu((m) => !m)}
          className="inline-flex h-10 items-center rounded-r-xl border border-l-0 border-[#d5d8dd] bg-white px-2 text-[#3c4149] hover:bg-[#f7f8f9] disabled:opacity-45"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
        {menu && (
          <div role="menu" className="absolute right-0 top-full z-50 mt-2 max-h-[70vh] w-72 overflow-y-auto rounded-2xl border border-[#e4e6ea] bg-white p-1.5 shadow-[0_12px_40px_-8px_rgba(16,24,40,0.18)]">
            <MenuLabel>Whole article</MenuLabel>
            <MenuItem icon={<Sparkles className="h-4 w-4" />} label="Generate full article" onClick={() => (setMenu(false), setGenerator(true))} />
            <MenuItem icon={<ListTree className="h-4 w-4" />} label="Generate outline" onClick={() => docAction("outline", "Generating outline")} />
            <MenuItem icon={<HelpCircle className="h-4 w-4" />} label="Generate FAQs" onClick={() => docAction("faqs", "Generating FAQs")} />
            <MenuItem icon={<Type className="h-4 w-4" />} label="Generate meta description" onClick={() => docAction("meta", "Writing meta description")} />
            <MenuItem icon={<Search className="h-4 w-4" />} label="Improve SEO" onClick={() => docAction("seo", "Reviewing SEO")} />
            <MenuSep />
            <MenuLabel>Selected text (or paragraph at cursor)</MenuLabel>
            {TOOLS.map((t) => (
              <MenuItem key={t.action} icon={t.icon} label={t.label} onClick={() => transform(t.action, t.label)} />
            ))}
          </div>
        )}
      </div>

      {error && (
        <Dialog title="AI tools" onClose={() => setError(null)}>
          <p className="text-[15px] text-[#3c4149]">{error}</p>
          <div className="mt-5 flex justify-end">
            <button type="button" className={btnPrimary} onClick={() => setError(null)}>
              OK
            </button>
          </div>
        </Dialog>
      )}

      {preview && (
        <Dialog title={preview.kind === "transform" ? preview.label : { outline: "Outline", faqs: "Suggested FAQs", meta: "Meta title & description", seo: "SEO review" }[preview.kind]} onClose={closePreview} width="max-w-3xl">
          <div className="max-h-[65vh] space-y-4 overflow-y-auto pr-1">
            {ai.busy && <Progress label={ai.busy} elapsed={ai.elapsed} onCancel={ai.cancel} />}
            {preview.res.error && <ErrorNote>{preview.res.error}</ErrorNote>}
            {preview.kind === "transform" && (
              <div className="grid gap-3 md:grid-cols-2">
                <div>
                  <p className="mb-1 text-xs font-medium uppercase tracking-wide text-[#8a9099]">Original</p>
                  <div className="rt rounded-xl border border-[#eceef1] bg-[#f7f8f9] p-3 text-[15px]" dangerouslySetInnerHTML={{ __html: preview.cap.html }} />
                </div>
                <div>
                  <p className="mb-1 text-xs font-medium uppercase tracking-wide text-[#8a9099]">Suggested</p>
                  <div className="rt min-h-16 rounded-xl border border-[#cfe0f7] bg-white p-3 text-[15px]" dangerouslySetInnerHTML={{ __html: preview.res.html ?? "" }} />
                </div>
              </div>
            )}
            {preview.kind === "outline" && preview.res.html && <div className="rt rounded-xl border border-[#eceef1] p-4 text-[15px]" dangerouslySetInnerHTML={{ __html: preview.res.html }} />}
            {preview.kind === "faqs" && preview.res.faqs && <FaqList faqs={preview.res.faqs} />}
            {(preview.kind === "meta" || preview.kind === "seo") && preview.res.metaTitle && <MetaPreview title={preview.res.metaTitle} description={preview.res.metaDescription ?? ""} />}
            {preview.kind === "seo" && preview.res.suggestions && (
              <div>
                <p className="mb-2 text-sm font-medium">Suggestions</p>
                <ul className="list-disc space-y-1.5 pl-5 text-[15px] text-[#3c4149]">
                  {preview.res.suggestions.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </div>
            )}
            {preview.kind === "seo" && !!preview.res.internalLinks?.length && <LinkList links={preview.res.internalLinks} />}
            {preview.res.similarity && preview.res.similarity.flagged.length > 0 && (
              <p className="flex gap-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
                <AlertTriangle className="h-4 w-4 shrink-0" /> Closely matches “{preview.res.similarity.flagged[0].matchTitle}” ({preview.res.similarity.flagged[0].score}% overlap). Consider regenerating.
              </p>
            )}
            <UsageLine usage={preview.res.usage} />
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button type="button" className={btnGhost} onClick={closePreview}>
              Reject
            </button>
            <button type="button" className={btnGhost} disabled={!!ai.busy} onClick={regenerate}>
              <RefreshCw className="h-4 w-4" /> Regenerate
            </button>
            <button
              type="button"
              className={btnPrimary}
              disabled={!!ai.busy || !!preview.res.error || (preview.kind === "seo" ? !preview.res.metaTitle : !(preview.res.html || preview.res.faqs || preview.res.metaTitle))}
              onClick={accept}
            >
              {preview.kind === "seo" ? "Apply meta suggestions" : preview.kind === "faqs" ? "Add to FAQ" : preview.kind === "meta" ? "Apply" : "Accept"}
            </button>
          </div>
        </Dialog>
      )}

      {generator && (
        <GenerateDialog
          ai={ai}
          postId={postId}
          plagiarism={!!config?.plagiarism}
          canSaveDraft={canSaveDraft}
          hasContent={() => htmlToText(getContext().html).length > 0}
          defaults={{ topic: getContext().title, primaryKeyword: getContext().focusKeyword }}
          onClose={() => (ai.cancel(), setGenerator(false))}
          onApply={(a, b, save) => {
            onApplyArticle(a, b, save);
            setGenerator(false);
          }}
        />
      )}
    </>
  );
}

// ---------- small views ----------

const FaqList = ({ faqs }: { faqs: AiFaq[] }) => (
  <div className="space-y-3">
    {faqs.map((f, i) => (
      <div key={i} className="rounded-xl border border-[#eceef1] p-3">
        <p className="font-medium">{f.q}</p>
        <p className="mt-1 text-[15px] text-[#3c4149]">{f.a}</p>
      </div>
    ))}
  </div>
);

const MetaPreview = ({ title, description }: { title: string; description: string }) => (
  <div className="rounded-xl border border-[#eceef1] p-3">
    <p className="text-lg leading-snug text-[#1a0dab]">{title}</p>
    <p className="mt-1 text-sm text-[#4d5156]">{description}</p>
    <p className="mt-2 text-xs text-[#8a9099]">
      Title {title.length}/60 · Description {description.length}/155
    </p>
  </div>
);

const LinkList = ({ links }: { links: { path: string; anchor: string; reason: string }[] }) => (
  <div>
    <p className="mb-2 text-sm font-medium">Suggested internal links (existing published articles)</p>
    <ul className="space-y-1.5 text-sm text-[#3c4149]">
      {links.map((l) => (
        <li key={l.path}>
          <a href={l.path} target="_blank" rel="noreferrer" className="text-[#0b6bde] hover:underline">
            {l.path}
          </a>{" "}
          · “{l.anchor}” · {l.reason}
        </li>
      ))}
    </ul>
  </div>
);

// ---------- full article generator ----------

const TONES = ["Conversational and informative", "Friendly and casual", "Professional and authoritative", "Practical how-to"];
const STORE = "casinova-ai-brief";

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-[#3c4149]">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-[#8a9099]">{hint}</span>}
    </label>
  );
}

function GenerateDialog({
  ai,
  postId,
  plagiarism,
  canSaveDraft,
  hasContent,
  defaults,
  onClose,
  onApply,
}: {
  ai: ReturnType<typeof useAi>;
  postId: string | null;
  plagiarism: boolean;
  canSaveDraft: boolean;
  hasContent: () => boolean;
  defaults: Partial<AiBrief>;
  onClose: () => void;
  onApply: ApplyArticle;
}) {
  const [brief, setBrief] = useState<AiBrief>(() => {
    let saved: Partial<AiBrief> = {};
    try {
      saved = JSON.parse(sessionStorage.getItem(STORE) ?? "{}");
    } catch {}
    return {
      topic: "",
      primaryKeyword: "",
      secondaryKeywords: "",
      audience: "Adult casino and sports betting players",
      country: "",
      tone: TONES[0],
      references: "",
      instructions: "",
      words: 900,
      ...saved,
      ...Object.fromEntries(Object.entries(defaults).filter(([, v]) => v)),
    };
  });
  const [res, setRes] = useState<AiResponse | null>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const b = (k: keyof AiBrief) => (e: { target: { value: string } }) => setBrief((s) => ({ ...s, [k]: k === "words" ? Number(e.target.value) : e.target.value }));

  const generate = async () => {
    setErr(null);
    if (brief.topic.trim().length < 3) return setErr("Enter an article topic or title.");
    if (!brief.primaryKeyword.trim()) return setErr("Enter a primary keyword.");
    try {
      sessionStorage.setItem(STORE, JSON.stringify({ ...brief, references: "", instructions: "" }));
    } catch {}
    setRes(null);
    const r = await ai.run("Writing article", { action: "article", brief, postId });
    if (r.error) setErr(r.error);
    else setRes(r);
  };

  const article = res?.article;
  const blocks = article ? splitAiBlocks(article.html) : [];
  const words = article ? countWords(htmlToText(article.html)) : 0;
  const flagged = new Map((res?.similarity?.flagged ?? []).map((f) => [f.index, f]));

  const regenBlock = async (i: number) => {
    if (!article) return;
    setErr(null);
    const r = await ai.run("Regenerating section", { action: "regenerate_section", postId, title: article.title, focusKeyword: brief.primaryKeyword, html: article.html, selection: blocks[i] });
    if (r.error || !r.html) return setErr(r.error ?? "No text returned.");
    const html = blocks.map((x, j) => (j === i ? r.html : x)).join("\n");
    const sim = await fetch("/api/admin/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "similarity", html, postId }) })
      .then((x) => x.json() as Promise<AiResponse>)
      .catch(() => ({}) as AiResponse);
    setRes((s) => s && { ...s, article: { ...s.article!, html }, similarity: sim.similarity ?? s.similarity, plagiarism: undefined, usage: r.usage });
  };

  const runPlagiarism = async () => {
    if (!article) return;
    setChecking(true);
    setErr(null);
    const r = await fetch("/api/admin/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "plagiarism", html: article.html, title: article.title }) })
      .then((x) => x.json() as Promise<AiResponse>)
      .catch(() => ({ error: "Network error." }) as AiResponse);
    setChecking(false);
    if (r.error) setErr(r.error);
    else setRes((s) => s && { ...s, plagiarism: r.plagiarism });
  };

  const apply = (save: boolean) => {
    if (!article) return;
    if (hasContent() && !window.confirm("Replace the current article content, title, summary, tags, SEO fields and FAQ with the generated version?")) return;
    onApply(article, brief, save);
  };

  const outOfRange = words < 800 || words > 1000;

  return (
    <Dialog title="Generate article with AI" onClose={onClose} width="max-w-4xl">
      <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
        {!article && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field label="Article topic or title *">
                <input value={brief.topic} onChange={b("topic")} maxLength={300} placeholder="e.g. How live blackjack works" className="admin-input h-11 w-full" />
              </Field>
            </div>
            <Field label="Primary keyword *">
              <input value={brief.primaryKeyword} onChange={b("primaryKeyword")} maxLength={100} placeholder="e.g. live blackjack" className="admin-input h-11 w-full" />
            </Field>
            <Field label="Secondary keywords" hint="Comma separated, optional">
              <input value={brief.secondaryKeywords} onChange={b("secondaryKeywords")} maxLength={500} className="admin-input h-11 w-full" />
            </Field>
            <Field label="Target audience">
              <input value={brief.audience} onChange={b("audience")} maxLength={200} className="admin-input h-11 w-full" />
            </Field>
            <Field label="Target country">
              <input value={brief.country} onChange={b("country")} maxLength={100} placeholder="e.g. India" className="admin-input h-11 w-full" />
            </Field>
            <Field label="Writing tone">
              <input list="ai-tones" value={brief.tone} onChange={b("tone")} maxLength={100} className="admin-input h-11 w-full" />
              <datalist id="ai-tones">
                {TONES.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </Field>
            <Field label="Word count" hint="Main article body, 800–1,000 words">
              <input type="number" min={800} max={1000} step={50} value={brief.words} onChange={b("words")} className="admin-input h-11 w-full" />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Reference URLs or source material" hint="Optional. Used for facts only; the AI is told not to copy wording. URLs are not fetched, so paste key facts if they matter.">
                <textarea value={brief.references} onChange={b("references")} rows={3} maxLength={12000} className="admin-input w-full resize-y" />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field label="Additional instructions">
                <textarea value={brief.instructions} onChange={b("instructions")} rows={2} maxLength={2000} className="admin-input w-full resize-y" />
              </Field>
            </div>
          </div>
        )}

        {ai.busy && <Progress label={ai.busy} elapsed={ai.elapsed} onCancel={ai.cancel} />}
        {err && <ErrorNote>{err}</ErrorNote>}

        {article && (
          <div className="space-y-5">
            <div className="flex flex-wrap gap-2 text-sm">
              <span className={`rounded-full px-2.5 py-1 ${outOfRange ? "bg-[#fdecea] text-[#b42318]" : "bg-emerald-50 text-emerald-800"}`}>
                {words} words{outOfRange ? " · outside 800–1,000, regenerate or edit before publishing" : ""}
              </span>
              {res?.similarity && (
                <span className={`rounded-full px-2.5 py-1 ${res.similarity.flagged.length ? "bg-amber-50 text-amber-900" : "bg-[#f1f2f4] text-[#3c4149]"}`}>
                  Internal overlap {res.similarity.overall}% vs {res.similarity.comparedWith} CMS articles
                  {res.similarity.flagged.length ? ` · ${res.similarity.flagged.length} section(s) flagged` : ""}
                </span>
              )}
              {res?.plagiarism && (
                <span className={`rounded-full px-2.5 py-1 ${res.plagiarism.score > 10 ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-800"}`}>
                  {res.plagiarism.provider}: {res.plagiarism.score}% matched online
                </span>
              )}
            </div>

            <div>
              <p className="text-2xl font-semibold leading-tight">{article.title}</p>
              <p className="mt-1 text-sm text-[#8a9099]">/blog/{article.slug}</p>
              <p className="mt-2 text-[15px] text-[#3c4149]">{article.excerpt}</p>
            </div>
            <MetaPreview title={article.metaTitle} description={article.metaDescription} />

            <div className="rounded-xl border border-[#eceef1] p-4">
              {blocks.map((h, i) => {
                const f = flagged.get(i);
                return f ? (
                  <div key={i} className="-mx-2 my-2 rounded-lg bg-amber-50 px-2 py-1 ring-1 ring-amber-200">
                    <div className="rt text-[15px]" dangerouslySetInnerHTML={{ __html: h }} />
                    <p className="flex flex-wrap items-center gap-2 pb-1 text-xs text-amber-900">
                      <AlertTriangle className="h-3.5 w-3.5" /> {f.score}% overlap with “{f.matchTitle}”
                      <button type="button" disabled={!!ai.busy} onClick={() => regenBlock(i)} className="font-medium underline disabled:opacity-50">
                        Regenerate this section
                      </button>
                    </p>
                  </div>
                ) : (
                  <div key={i} className="rt text-[15px]" dangerouslySetInnerHTML={{ __html: h }} />
                );
              })}
            </div>

            {article.faqs.length > 0 && (
              <div>
                <p className="mb-2 text-sm font-medium">FAQs (added to the FAQ section)</p>
                <FaqList faqs={article.faqs} />
              </div>
            )}

            <div className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <p className="font-medium">Tags</p>
                <p className="text-[#3c4149]">{article.tags.join(", ") || "-"}</p>
              </div>
              <div>
                <p className="font-medium">Stock image keywords</p>
                <p className="text-[#3c4149]">{article.imageKeywords.join(", ") || "-"}</p>
              </div>
              <div className="sm:col-span-2">
                <p className="font-medium">Suggested image ALT text</p>
                <p className="text-[#3c4149]">{article.imageAlt || "-"}</p>
              </div>
            </div>

            {article.internalLinks.length > 0 && <LinkList links={article.internalLinks} />}

            {article.factChecks.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <p className="flex items-center gap-2 font-medium">
                  <FileSearch className="h-4 w-4" /> Verify with reliable sources before publishing
                </p>
                <ul className="mt-1.5 list-disc space-y-1 pl-5">
                  {article.factChecks.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              </div>
            )}

            <p className="text-xs text-[#8a9099]">
              Internal overlap compares against articles in this CMS only. It is not a web plagiarism check{plagiarism ? "; run the external check for that" : ""}. AI-written text should always be reviewed and edited by a person before publishing.
            </p>
            <UsageLine usage={res?.usage} />
          </div>
        )}
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
        {article && (
          <button type="button" className={`${btnGhost} mr-auto`} disabled={!!ai.busy} onClick={() => setRes(null)}>
            <AlignLeft className="h-4 w-4" /> Edit brief
          </button>
        )}
        {article && plagiarism && (
          <button type="button" className={btnGhost} disabled={!!ai.busy || checking} onClick={runPlagiarism}>
            <FileSearch className="h-4 w-4" /> {checking ? "Checking…" : "Check plagiarism"}
          </button>
        )}
        {article ? (
          <>
            <button type="button" className={btnGhost} disabled={!!ai.busy} onClick={generate}>
              <RefreshCw className="h-4 w-4" /> Regenerate
            </button>
            {canSaveDraft && (
              <button type="button" className={btnGhost} disabled={!!ai.busy} onClick={() => apply(true)}>
                Save as draft
              </button>
            )}
            <button type="button" className={btnPrimary} disabled={!!ai.busy} onClick={() => apply(false)}>
              Insert into editor
            </button>
          </>
        ) : (
          <button type="button" className={btnPrimary} disabled={!!ai.busy} onClick={generate}>
            <Sparkles className="h-4 w-4" /> Generate article
          </button>
        )}
      </div>
    </Dialog>
  );
}
