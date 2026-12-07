import { revalidatePath, revalidateTag } from "next/cache";
import { randomUUID } from "node:crypto";
import { type ObjectId } from "mongodb";
import { getCurrentUser } from "@/lib/server/admin-auth";
import { POSTS_TAG, REDIRECTS_TAG, listAllPosts } from "@/lib/server/blog-store";
import { getDb } from "@/lib/server/mongo";
import type { Post } from "@/lib/blog";
import type { MediaAsset } from "@/lib/server/media-store";

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in required." }, { status: 401 });
  if (user.role !== "admin") return Response.json({ error: "Only admins can delete articles." }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({ error: "Invalid request." }, { status: 400 }); }
  const raw = (body as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 200 || raw.some((id) => typeof id !== "string" || !id || id.length > 200)) {
    return Response.json({ error: "Provide between 1 and 200 article IDs." }, { status: 400 });
  }
  const ids = [...new Set(raw as string[])];
  await listAllPosts(); // Ensure legacy posts have stable IDs before the transaction.
  const db = await getDb();
  const session = db.client.startSession();
  let deleted: Post[] = [];
  try {
    await session.withTransaction(async () => {
      const blogs = db.collection<Post>("blogs");
      const revisions = db.collection<{ postId: string; post: Post }>("blog_revisions");
      deleted = await blogs.find({ id: { $in: ids } }, { session }).toArray();
      if (!deleted.length) return;
      const foundIds = deleted.map((post) => post.id!);
      const removedRevisions = await revisions.find({ postId: { $in: foundIds } }, { session }).toArray();
      const remaining = await blogs.find({ id: { $nin: foundIds } }, { session }).toArray();
      const remainingRevisions = await revisions.find({ postId: { $nin: foundIds } }, { session }).toArray();
      const removedText = JSON.stringify([deleted, removedRevisions]);
      const retainedText = JSON.stringify([remaining, remainingRevisions]);
      const assets = await db.collection<MediaAsset>("media_assets").find({}, { session }).toArray();
      const unused = assets.filter((asset) => asset.storage !== "r2" && asset.url && removedText.includes(asset.url) && !retainedText.includes(asset.url));
      await blogs.deleteMany({ id: { $in: foundIds } }, { session });
      await revisions.deleteMany({ postId: { $in: foundIds } }, { session });
      const slugs = deleted.map((post) => post.slug);
      await db.collection("blog_redirects").deleteMany({ $or: [{ from: { $in: slugs } }, { to: { $in: slugs } }] }, { session });
      if (unused.length) {
        const files = await db.collection<{ _id: ObjectId; filename: string }>("media.files").find({ filename: { $in: unused.map((asset) => asset.filename) } }, { session }).toArray();
        await db.collection("media.chunks").deleteMany({ files_id: { $in: files.map((file) => file._id) } }, { session });
        await db.collection("media.files").deleteMany({ _id: { $in: files.map((file) => file._id) } }, { session });
        await db.collection("media_assets").deleteMany({ id: { $in: unused.map((asset) => asset.id) } }, { session });
      }
      const at = new Date().toISOString();
      await db.collection("activity_logs").insertMany(deleted.map((post) => ({ id: randomUUID(), at, actorId: user.id, actorName: user.name, action: "article.delete", targetType: "article", targetId: post.id, targetTitle: post.title, detail: `Deleted /blog/${post.slug}` })), { session });
    });
  } catch (error) {
    console.error("Bulk article deletion failed", error);
    return Response.json({ deleted: [], failed: ids.map((id) => ({ id, error: "Deletion failed; no articles were removed." })) }, { status: 500 });
  } finally { await session.endSession(); }
  const removedIds = deleted.map((post) => post.id!);
  if (removedIds.length) {
    revalidateTag(POSTS_TAG, { expire: 0 });
    revalidateTag(REDIRECTS_TAG, { expire: 0 });
    revalidatePath("/blog");
    revalidatePath("/sitemap.xml");
    for (const post of deleted) revalidatePath(`/blog/${post.slug}`);
  }
  return Response.json({ deleted: removedIds, failed: ids.filter((id) => !removedIds.includes(id)).map((id) => ({ id, error: "Article not found." })) });
}
