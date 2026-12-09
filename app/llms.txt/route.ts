import { getPublishedPosts } from "@/lib/server/blog-store";
import { SITE_URL } from "@/lib/content";

// Only canonical, indexable public articles are included in this discovery document.
export async function GET() {
  const posts = (await getPublishedPosts()).filter((post) =>
    !post.seo?.noindex && (!post.seo?.canonical || post.seo.canonical === `/blog/${post.slug}` || post.seo.canonical === `${SITE_URL}/blog/${post.slug}`),
  );
  const clean = (value: string) => value.replace(/[\r\n\[\]]+/g, " ").trim();
  const categories = [...new Set(posts.map((post) => clean(post.category)).filter(Boolean))];
  const lines = [
    "# Casinova",
    "",
    "> Casinova provides gaming information, casino guides and sports content.",
    "",
    "## Public pages",
    "",
    `- [Home](${SITE_URL}/): Casinova website`,
    `- [Blog](${SITE_URL}/blog): Guides, news and articles`,
    "",
    `## Articles${categories.length ? ` (${categories.join(", ")})` : ""}`,
    "",
    ...posts.map((post) => `- [${clean(post.title)}](${SITE_URL}/blog/${encodeURIComponent(post.slug)}): ${clean(post.excerpt || post.category)}`),
    "",
  ];
  return new Response(lines.join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
