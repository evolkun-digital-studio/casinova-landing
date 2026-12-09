import "server-only";
import { splitAiBlocks as splitBlocks, type AiSimilarity } from "@/lib/ai-types";
import { htmlToText, postText, type Post } from "@/lib/blog";

// Internal duplicate detection: compares generated text against every article in the CMS
// using 6-word shingles. This is not an external plagiarism check.

const N = 6;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
function shingles(text: string): Set<string> {
  const w = norm(text);
  const out = new Set<string>();
  for (let i = 0; i + N <= w.length; i++) out.add(w.slice(i, i + N).join(" "));
  return out;
}

type SimilarityReport = AiSimilarity;

export function checkSimilarity(html: string, posts: Post[], excludeId?: string | null): SimilarityReport {
  const corpus = posts
    .filter((p) => (p.id ?? p.slug) !== excludeId)
    .map((p) => ({ title: p.title, slug: p.slug, sh: shingles(postText(p)) }));
  const blocks = splitBlocks(html);
  const all = shingles(htmlToText(html));
  let hit = 0;
  for (const s of all) if (corpus.some((c) => c.sh.has(s))) hit++;

  const flagged: SimilarityReport["flagged"] = [];
  blocks.forEach((b, index) => {
    const sh = shingles(htmlToText(b));
    if (sh.size < 4) return;
    let best = { score: 0, title: "", slug: "" };
    for (const c of corpus) {
      let n = 0;
      for (const s of sh) if (c.sh.has(s)) n++;
      const score = n / sh.size;
      if (score > best.score) best = { score, title: c.title, slug: c.slug };
    }
    if (best.score >= 0.25) flagged.push({ index, score: Math.round(best.score * 100), matchTitle: best.title, matchSlug: best.slug });
  });
  return { overall: all.size ? Math.round((hit / all.size) * 100) : 0, flagged, comparedWith: corpus.length };
}
