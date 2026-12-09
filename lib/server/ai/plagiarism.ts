import "server-only";

// Optional external plagiarism check via Originality.ai.
// Env: PLAGIARISM_API_KEY. When unset, the feature is hidden and no score is ever shown.
// Results are only returned when the service responds with a parseable score.

export const plagiarismConfigured = () => !!process.env.PLAGIARISM_API_KEY;

export type PlagiarismResult = { provider: string; score: number; matches: { url: string; score: number }[] };

const ENDPOINT = process.env.PLAGIARISM_API_URL || "https://api.originality.ai/api/v1/scan/plag";

const pct = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
};

export async function checkPlagiarism(text: string, title: string, signal: AbortSignal): Promise<PlagiarismResult> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "X-OAI-API-KEY": process.env.PLAGIARISM_API_KEY! },
    body: JSON.stringify({ content: text.slice(0, 50_000), title: title.slice(0, 200) }),
    signal,
  });
  if (!res.ok) throw new Error(`Plagiarism service returned ${res.status}.`);
  const j = (await res.json()) as Record<string, unknown>;
  const score = pct(j.total_text_score ?? (j.plagiarism as { score?: unknown } | undefined)?.score ?? j.score);
  if (score === null) throw new Error("The plagiarism service returned an unexpected response.");
  const matches: PlagiarismResult["matches"] = [];
  for (const r of Array.isArray(j.results) ? (j.results as { scores?: { url?: string; score?: unknown }[] }[]) : []) {
    for (const s of r.scores ?? []) {
      const sc = pct(s.score);
      if (s.url && sc !== null && !matches.some((m) => m.url === s.url)) matches.push({ url: s.url, score: sc });
    }
  }
  return { provider: "Originality.ai", score, matches: matches.sort((a, b) => b.score - a.score).slice(0, 10) };
}
