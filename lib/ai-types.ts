// Shared (client-safe) types for the AI writing assistant.

export type AiBrief = {
  topic: string;
  primaryKeyword: string;
  secondaryKeywords: string;
  audience: string;
  country: string;
  tone: string;
  references: string;
  instructions: string;
  words: number;
};

export type AiUsage = { inputTokens: number; outputTokens: number; costUsd: number | null; model: string };
export type AiLink = { path: string; anchor: string; reason: string };
export type AiFaq = { q: string; a: string };

export type AiArticle = {
  title: string;
  metaTitle: string;
  metaDescription: string;
  slug: string;
  excerpt: string;
  html: string;
  faqs: AiFaq[];
  tags: string[];
  imageKeywords: string[];
  imageAlt: string;
  internalLinks: AiLink[];
  factChecks: string[];
};

export type AiSimilarity = {
  overall: number;
  flagged: { index: number; score: number; matchTitle: string; matchSlug: string }[];
  comparedWith: number;
};

export type AiPlagiarism = { provider: string; score: number; matches: { url: string; score: number }[] };

export type AiTransformAction = "rewrite" | "humanise" | "readability" | "grammar" | "expand" | "shorten" | "regenerate_section";
export type AiAction = "article" | "outline" | AiTransformAction | "faqs" | "meta" | "seo" | "similarity" | "plagiarism";

export type AiResponse = {
  error?: string;
  usage?: AiUsage;
  article?: AiArticle;
  html?: string;
  faqs?: AiFaq[];
  metaTitle?: string;
  metaDescription?: string;
  suggestions?: string[];
  internalLinks?: AiLink[];
  similarity?: AiSimilarity;
  plagiarism?: AiPlagiarism;
  words?: number;
};

export type AiConfig = { configured: boolean; plagiarism: boolean; model: string };

/** Top-level body blocks, in order (same regex the server uses for similarity indexes). */
export const AI_BLOCK_RE = /<(h2|h3|h4|p|ul|ol|blockquote)\b[^>]*>[\s\S]*?<\/\1>/gi;
export const splitAiBlocks = (html: string) => html.match(AI_BLOCK_RE) ?? [];
