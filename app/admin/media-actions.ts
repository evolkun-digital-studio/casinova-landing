"use server";

import { logActivity } from "@/lib/server/activity";
import { assertUser } from "@/lib/server/admin-auth";
import { createDirectUpload, deleteMedia, finishDirectUpload, listMedia, saveUpload, updateMedia, type MediaAsset } from "@/lib/server/media-store";

export async function uploadMedia(fd: FormData): Promise<{ assets: MediaAsset[]; errors: string[] }> {
  let user;
  try {
    user = await assertUser("media.upload");
  } catch (e) {
    return { assets: [], errors: [(e as Error).message] };
  }
  const files = fd.getAll("file").filter((f): f is File => f instanceof File).slice(0, 20);
  const assets: MediaAsset[] = [];
  const errors: string[] = [];
  for (const f of files) {
    try {
      const r = await saveUpload(f);
      if ("error" in r) errors.push(r.error);
      else assets.push(r);
    } catch (error) {
      console.error("Media upload failed", error);
      errors.push(`${f.name}: upload failed. Check the R2 configuration and try again.`);
    }
  }
  if (!files.length) errors.push("No file selected.");
  for (const a of assets) await logActivity(user, { action: "media.upload", targetType: "media", targetId: a.id, targetTitle: a.originalName });
  return { assets, errors };
}

/** Direct-to-R2 upload, step 1: returns a 5-minute presigned PUT URL. */
export async function startDirectUpload(file: { name: string; type: string; size: number }): Promise<{ filename?: string; url?: string; error?: string }> {
  try {
    await assertUser("media.upload");
    const name = String(file?.name ?? "image").slice(0, 200);
    return await createDirectUpload(name, String(file?.type ?? ""), Number(file?.size));
  } catch (e) {
    console.error("Presign failed", e);
    return { error: e instanceof Error && /session|permission/.test(e.message) ? e.message : "Upload could not start. Check the R2 configuration." };
  }
}

/** Direct-to-R2 upload, step 2: verifies the stored file and adds it to the library. */
export async function completeDirectUpload(filename: string, name: string): Promise<{ asset?: MediaAsset; error?: string }> {
  try {
    const user = await assertUser("media.upload");
    const r = await finishDirectUpload(String(filename), String(name).slice(0, 200));
    if ("error" in r) return { error: r.error };
    await logActivity(user, { action: "media.upload", targetType: "media", targetId: r.id, targetTitle: r.originalName });
    return { asset: r };
  } catch (e) {
    console.error("Finishing upload failed", e);
    return { error: `${name}: upload failed. Try again.` };
  }
}

export async function searchMedia(q: string): Promise<MediaAsset[]> {
  await assertUser("media.upload");
  return listMedia(q.slice(0, 100));
}

export async function saveMediaMeta(id: string, meta: { alt?: string; title?: string; caption?: string; description?: string; originalName?: string }) {
  const user = await assertUser("media.upload");
  const s = (v?: string, n = 500) => (v ?? "").trim().slice(0, n);
  await updateMedia(id, { alt: s(meta.alt, 300), title: s(meta.title, 300), caption: s(meta.caption), description: s(meta.description, 2000) });
  await logActivity(user, { action: "media.update", targetType: "media", targetId: id, targetTitle: meta.originalName });
}

export async function removeMedia(id: string, name?: string) {
  const user = await assertUser("media.manage");
  await deleteMedia(id);
  await logActivity(user, { action: "media.delete", targetType: "media", targetId: id, targetTitle: name });
}
