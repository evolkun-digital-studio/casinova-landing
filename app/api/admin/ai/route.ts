import type { AiAction, AiArticle, AiBrief, AiFaq, AiLink, AiResponse } from "@/lib/ai-types";
import { countWords, htmlToText, isLive, type Post } from "@/lib/blog";
import { can, getCurrentUser } from "@/lib/server/admin-auth";
import { acquire, AiError, aiConfigured, aiModel, recordUsage, release, runStructured, type Usage } from "@/lib/server/ai/openai";
import { checkPlagiarism, plagiarismConfigured } from "@/lib/server/ai/plagiarism";
import { ACTION_INSTRUCTIONS, TRANSFORM_ACTIONS, type TransformAction } from "@/lib/server/ai/prompts";
import { checkSimilarity } from "@/lib/server/ai/similarity";
import { listAllPosts } from "@/lib/server/blog-store";
import { sanitizeArticleHtml } from "@/lib/server/sanitize";

export const maxDuration = 180;

const ACTIONS: AiAction[] = ["article", "outline", ...TRANSFORM_ACTIONS, "faqs", "meta", "seo", "similarity", "plagiarism"];
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const fail = (error: string, status: number) => Response.json({ error } satisfies AiResponse, { status });

async function authorize() {
  const user = await getCurrentUser();
  if (!user) return { res: fail("Sign in required.", 401) };
  if (!can(user, "articles.create")) return { res: fail("You don't have permission to use AI tools.", 403) };
  return { user };
}

export async function GET() {
  const { res } = await authorize();
  if (res) return res;
  return Response.json({ configured: aiConfigured(), plagiarism: plagiarismConfigured(), model: aiModel() });
}

// ---------- helpers ----------

function parseBrief(v: unknown): AiBrief | string {
  const b = (v ?? {}) as Record<string, unknown>;
  const brief: AiBrief = {
    topic: str(b.topic, 300),
    primaryKeyword: str(b.primaryKeyword, 100),
    secondaryKeywords: str(b.secondaryKeywords, 500),
    audience: str(b.audience, 200),
    country: str(b.country, 100),
    tone: str(b.tone, 100),
    references: str(b.references, 12_000),
    instructions: str(b.instructions, 2000),
    words: Math.round(Number(b.words) || 900),
  };
  if (brief.topic.length < 3) return "Enter an article topic or title.";
  if (!brief.primaryKeyword) return "Enter a primary keyword.";
  if (brief.words < 800 || brief.words > 1000) return "Word count must be between 800 and 1,000.";
  return brief;
}

const briefText = (b: AiBrief) =>
  [
    `Topic / working title: ${b.topic}`,
    `Primary keyword: ${b.primaryKeyword}`,
    b.secondaryKeywords && `Secondary keywords: ${b.secondaryKeywords}`,
    b.audience && `Target audience: ${b.audience}`,
    b.country && `Target country: ${b.country} (use local spelling and context; flag any country-specific legal or regulatory claim in factChecks)`,
    b.tone && `Writing tone: ${b.tone}`,
    b.instructions && `Additional instructions from the editor: ${b.instructions}`,
    b.references && `Reference material (use for facts only, never copy wording):\n"""\n${b.references}\n"""`,
  ]
    .filter(Boolean)
    .join("\n");

type LinkTarget = { path: string; title: string; excerpt: string };
const linkTargets = (posts: Post[], excludeId: string) =>
  posts
    .filter((p) => isLive(p) && (p.id ?? p.slug) !== excludeId && !p.seo?.noindex)
    .slice(0, 80)
    .map((p): LinkTarget => ({ path: `/blog/${p.slug}`, title: p.title, excerpt: p.excerpt.slice(0, 140) }));
const linksText = (t: LinkTarget[]) =>
  t.length ? `Existing published articles you may link to (use exact paths, only where genuinely relevant):\n${t.map((x) => `- ${x.path} | ${x.title} | ${x.excerpt}`).join("\n")}` : "There are no existing articles to link to. Do not add any links.";

/** Sanitize model HTML and drop any link that isn't a real published article. */
function cleanHtml(html: string, valid: Set<string>) {
  const unlinked = html
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, "<h2>$1</h2>")
    .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (m, href: string, text: string) => (valid.has(href.replace(/\/$/, "")) ? `<a href="${href.replace(/\/$/, "")}">${text}</a>` : text));
  return sanitizeArticleHtml(unlinked).replace(/\s(style|class)="[^"]*"/g, "");
}
const cleanLinks = (links: AiLink[], valid: Set<string>) => links.filter((l) => valid.has(l.path.replace(/\/$/, ""))).slice(0, 8);
const cleanList = (a: string[], max: number, len = 80) => [...new Set(a.map((x) => x.trim().slice(0, len)).filter(Boolean))].slice(0, max);
const cleanFaqs = (f: AiFaq[]) => f.filter((x) => x.q.trim() && x.a.trim()).slice(0, 10).map((x) => ({ q: x.q.trim().slice(0, 300), a: x.a.trim().slice(0, 1500) }));
const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);

// ---------- POST ----------

export async function POST(request: Request) {
  const { user, res } = await authorize();
  if (res) return res;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail("Invalid request.", 400);
  }
  const action = body.action as AiAction;
  if (!ACTIONS.includes(action)) return fail("Unknown AI action.", 400);
  const postId = str(body.postId, 200);
  const html = str(body.html, 200_000);
  const title = str(body.title, 300);
  const focusKeyword = str(body.focusKeyword, 100);

  // Local similarity check needs no API call.
  if (action === "similarity") {
    if (!html) return fail("Nothing to check.", 400);
    return Response.json({ similarity: checkSimilarity(html, await listAllPosts(), postId) } satisfies AiResponse);
  }

  if (action === "plagiarism") {
    if (!plagiarismConfigured()) return fail("No plagiarism-checking service is configured.", 503);
    const text = htmlToText(html);
    if (countWords(text) < 50) return fail("Need at least 50 words to check.", 400);
    try {
      return Response.json({ plagiarism: await checkPlagiarism(text, title, request.signal) } satisfies AiResponse);
    } catch (e) {
      console.error("plagiarism check failed", e);
      return fail(request.signal.aborted ? "Check cancelled." : `Plagiarism check failed: ${(e as Error).message}`, 502);
    }
  }

  const busy = acquire(user.id);
  if (busy) return fail(busy, 429);
  let usage: Usage | undefined;
  try {
    const posts = await listAllPosts();
    const targets = linkTargets(posts, postId);
    const valid = new Set(targets.map((t) => t.path));
    const context = [title && `Article title: ${title}`, focusKeyword && `Primary keyword: ${focusKeyword}`].filter(Boolean).join("\n");
    let out: AiResponse;

    if (action === "article") {
      const brief = parseBrief(body.brief);
      if (typeof brief === "string") return fail(brief, 400);
      const r = await runStructured<AiArticle>(
        "article",
        `Write a complete, original article.\n\n${briefText(brief)}\n\nRequirements:
- Main body (the "html" field) must be ${brief.words - 50} to ${brief.words + 50} words, and in every case between 800 and 1,000 words. FAQs are separate and do not count.
- Engaging introduction (no heading before it), clear H2 sections with H3 only where useful, practical examples where they help, and a closing section with a natural heading (never "Conclusion" or "In conclusion").
- "faqs": 4 to 6 genuinely useful questions readers search for, each answered in 2 to 4 sentences.
- "metaTitle" at most 60 characters with the primary keyword; "metaDescription" 140 to 155 characters; "slug" short, lowercase, hyphenated; "excerpt" 1 to 2 sentences under 200 characters.
- "tags" 3 to 6; "imageKeywords" 3 to 6 stock-photo search phrases; "imageAlt" descriptive alt text for a cover image.
- "internalLinks": up to 4 from the list below, only if relevant. You may also link them inside the body.
- "factChecks": list every time-sensitive, legal, regulatory or numerical claim an editor must verify. Empty array if none.

${linksText(targets)}`,
        request.signal,
        16_000,
      );
      usage = r.usage;
      const a = r.data;
      const cleaned = cleanHtml(a.html, valid);
      const article: AiArticle = {
        ...a,
        title: a.title.trim().slice(0, 200),
        metaTitle: a.metaTitle.trim().slice(0, 70),
        metaDescription: a.metaDescription.trim().slice(0, 170),
        slug: slugify(a.slug || a.title),
        excerpt: a.excerpt.trim().slice(0, 300),
        html: cleaned,
        faqs: cleanFaqs(a.faqs),
        tags: cleanList(a.tags, 8, 40),
        imageKeywords: cleanList(a.imageKeywords, 8),
        imageAlt: a.imageAlt.trim().slice(0, 200),
        internalLinks: cleanLinks(a.internalLinks, valid),
        factChecks: cleanList(a.factChecks, 20, 300),
      };
      out = { article, words: countWords(htmlToText(cleaned)), similarity: checkSimilarity(cleaned, posts, postId) };
    } else if (action === "outline") {
      const brief = body.brief ? parseBrief(body.brief) : null;
      if (typeof brief === "string") return fail(brief, 400);
      if (!brief && !title) return fail("Add a title first, or fill in the brief.", 400);
      const r = await runStructured<{ html: string }>(
        "outline",
        `Create a detailed article outline as HTML: H2 section headings, optional H3 sub-points, and under each heading one short <p> describing what that section should cover. Plan for an 800 to 1,000 word article plus an FAQ.\n\n${brief ? briefText(brief) : context}`,
        request.signal,
      );
      usage = r.usage;
      out = { html: cleanHtml(r.data.html, valid) };
    } else if (TRANSFORM_ACTIONS.includes(action as TransformAction)) {
      const selection = str(body.selection, 30_000);
      if (htmlToText(selection).length < 3) return fail("Select some text in the editor first.", 400);
      const r = await runStructured<{ html: string }>(
        "transform",
        `${ACTION_INSTRUCTIONS[action as TransformAction]}\nReturn only the replacement HTML for the passage, using the same kinds of block elements as the input. Keep existing links unchanged.\n\n${context}\n\nPassage:\n"""\n${selection}\n"""\n\nSurrounding article (for context only, do not repeat it):\n"""\n${htmlToText(html).slice(0, 6000)}\n"""`,
        request.signal,
        8000,
      );
      usage = r.usage;
      const valid2 = new Set([...valid, ...[...selection.matchAll(/href="([^"]+)"/g)].map((m) => m[1])]);
      out = { html: cleanHtml(r.data.html, valid2), similarity: checkSimilarity(r.data.html, posts, postId) };
    } else {
      const text = htmlToText(html);
      if (countWords(text) < 80) return fail("Write or generate at least 80 words of content first.", 400);
      const article = `${context}\n\nArticle text:\n"""\n${text.slice(0, 20_000)}\n"""`;
      if (action === "faqs") {
        const r = await runStructured<{ faqs: AiFaq[] }>("faqs", `Write 4 to 6 FAQs for this article that answer real follow-up questions not already fully covered. Answers 2 to 4 sentences, factual, no invented numbers.\n\n${article}`, request.signal);
        usage = r.usage;
        out = { faqs: cleanFaqs(r.data.faqs) };
      } else if (action === "meta") {
        const r = await runStructured<{ metaTitle: string; metaDescription: string }>("meta", `Write a unique meta title (max 60 characters, includes the primary keyword) and meta description (140 to 155 characters, compelling, accurate, no clickbait) for this article.\n\n${article}`, request.signal, 3000);
        usage = r.usage;
        out = { metaTitle: r.data.metaTitle.trim().slice(0, 70), metaDescription: r.data.metaDescription.trim().slice(0, 170) };
      } else {
        const r = await runStructured<{ suggestions: string[]; metaTitle: string; metaDescription: string; internalLinks: AiLink[] }>(
          "seo",
          `Review this article for SEO and people-first quality. Give 4 to 8 specific, actionable suggestions (search intent match, keyword placement, heading hierarchy, missing subtopics, readability, E-E-A-T, claims that need verification). Avoid generic advice. Also propose an improved meta title and description, and up to 4 internal links from the list.\n\n${article}\n\n${linksText(targets)}`,
          request.signal,
        );
        usage = r.usage;
        out = { suggestions: cleanList(r.data.suggestions, 10, 400), metaTitle: r.data.metaTitle.trim().slice(0, 70), metaDescription: r.data.metaDescription.trim().slice(0, 170), internalLinks: cleanLinks(r.data.internalLinks, valid) };
      }
    }

    await recordUsage(user.id, action, usage!);
    return Response.json({ ...out, usage } satisfies AiResponse);
  } catch (e) {
    if (usage) await recordUsage(user.id, action, usage);
    if (e instanceof AiError) return fail(e.message, e.status);
    console.error("AI request failed", e);
    return fail("Something went wrong while generating. Try again.", 500);
  } finally {
    release(user.id);
  }
}
