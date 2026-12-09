import "server-only";
import { randomBytes } from "node:crypto";
import { GridFSBucket } from "mongodb";
import { getDb } from "@/lib/server/mongo";
import { deleteR2, getR2, headBytesR2, headR2, presignPutR2, putR2 } from "@/lib/server/r2";

// New uploads live in R2; older uploads remain in MongoDB GridFS. Metadata lives in media_assets.
// Served at /uploads/<filename> by app/uploads/[file]/route.ts.

export type MediaAsset = {
  id: string;
  filename: string; // e.g. mf3k2a-1a2b3c4d.jpg
  storage?: "r2";
  url: string; // /uploads/<filename>
  originalName: string;
  mime: string;
  size: number;
  width?: number;
  height?: number;
  alt?: string;
  title?: string;
  caption?: string;
  description?: string;
  createdAt: string;
};

export const IMAGE_TYPES: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  "image/jpeg": { ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/png": { ext: "png", magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  "image/webp": { ext: "webp", magic: (b) => b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP" },
  "image/gif": { ext: "gif", magic: (b) => b.toString("ascii", 0, 4) === "GIF8" },
};
export const MAX_UPLOAD = 8 * 1024 * 1024;

const assets = async () => (await getDb()).collection<MediaAsset>("media_assets");
const bucket = async () => new GridFSBucket(await getDb(), { bucketName: "media" });
const NO_ID = { projection: { _id: 0 } } as const;

/** Reads pixel size from the file header (JPEG/PNG/WebP/GIF); undefined if unknown. */
function imageSize(b: Buffer, mime: string): { width: number; height: number } | undefined {
  try {
    if (mime === "image/png") return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (mime === "image/gif") return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    if (mime === "image/webp") {
      const chunk = b.toString("ascii", 12, 16);
      if (chunk === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
      if (chunk === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
      if (chunk === "VP8L") {
        const bits = b.readUInt32LE(21);
        return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
      }
    }
    if (mime === "image/jpeg") {
      let i = 2;
      while (i < b.length) {
        if (b[i] !== 0xff) return;
        const marker = b[i + 1];
        const len = b.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
          return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
        i += 2 + len;
      }
    }
  } catch {}
}

export async function saveUpload(file: File): Promise<MediaAsset | { error: string }> {
  if (file.size > MAX_UPLOAD) return { error: `${file.name}: max 8 MB.` };
  return storeImage(Buffer.from(await file.arrayBuffer()), file.type, file.name);
}

/** Validates image bytes, stores them in R2 and records them in the media library. */
export async function storeImage(buf: Buffer, mime: string, name: string, alt = ""): Promise<MediaAsset | { error: string }> {
  const file = { name, type: mime, size: buf.length };
  if (buf.length > MAX_UPLOAD) return { error: `${name}: max 8 MB.` };
  const type = IMAGE_TYPES[mime];
  if (!type || !type.magic(buf)) return { error: `${name}: only JPEG, PNG, WebP or GIF images.` };
  const id = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const filename = `${id}.${type.ext}`;
  await putR2(filename, buf, file.type);
  const asset: MediaAsset = {
    id,
    filename,
    storage: "r2",
    url: `/uploads/${filename}`,
    originalName: file.name.slice(0, 200),
    mime: file.type,
    size: file.size,
    ...imageSize(buf, file.type),
    alt,
    createdAt: new Date().toISOString(),
  };
  try {
    await (await assets()).insertOne({ ...asset });
  } catch (error) {
    await deleteR2(filename).catch((cleanupError) => console.error("Could not clean up R2 upload", cleanupError));
    throw error;
  }
  return asset;
}

// ---------- direct browser -> R2 uploads ----------

const FILE_RE = /^[a-z0-9]+-[a-f0-9]{8}\.(jpg|png|webp|gif)$/;

/** Step 1: validate the file's declared type/size and return a presigned PUT URL. */
export async function createDirectUpload(name: string, mime: string, size: number): Promise<{ filename: string; url: string } | { error: string }> {
  const type = IMAGE_TYPES[mime];
  if (!type) return { error: `${name}: only JPEG, PNG, WebP or GIF images.` };
  if (!Number.isInteger(size) || size <= 0) return { error: `${name}: empty file.` };
  if (size > MAX_UPLOAD) return { error: `${name}: max 8 MB.` };
  const filename = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}.${type.ext}`;
  return { filename, url: await presignPutR2(filename, mime, size) };
}

/** Step 2: after the browser uploaded, verify the stored bytes really are that image, then record it. */
export async function finishDirectUpload(filename: string, name: string): Promise<MediaAsset | { error: string }> {
  if (!FILE_RE.test(filename)) return { error: `${name}: invalid upload.` };
  const head = await headR2(filename);
  if (!head) return { error: `${name}: the file didn't reach storage. Try again.` };
  const type = IMAGE_TYPES[head.mime];
  const bytes = await headBytesR2(filename);
  if (!type || filename.split(".").pop() !== type.ext || head.size > MAX_UPLOAD || !type.magic(bytes)) {
    await deleteR2(filename).catch(() => {});
    return { error: `${name}: only JPEG, PNG, WebP or GIF images up to 8 MB.` };
  }
  const collection = await assets();
  if (await collection.findOne({ filename })) return { error: `${name}: already uploaded.` };
  const asset: MediaAsset = {
    id: filename.slice(0, filename.lastIndexOf(".")),
    filename,
    storage: "r2",
    url: `/uploads/${filename}`,
    originalName: name.slice(0, 200),
    mime: head.mime,
    size: head.size,
    ...imageSize(bytes, head.mime),
    alt: "",
    createdAt: new Date().toISOString(),
  };
  await collection.insertOne({ ...asset });
  return asset;
}

export async function listMedia(q = ""): Promise<MediaAsset[]> {
  const rx = q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
  const filter = rx ? { $or: [{ originalName: rx }, { alt: rx }, { title: rx }, { caption: rx }] } : {};
  return (await assets()).find(filter, NO_ID).sort({ createdAt: -1 }).limit(500).toArray();
}

export async function updateMedia(id: string, meta: Pick<MediaAsset, "alt" | "title" | "caption" | "description">) {
  await (await assets()).updateOne({ id }, { $set: meta });
}

export async function deleteMedia(id: string) {
  const collection = await assets();
  const a = await collection.findOne({ id });
  if (!a) return;
  if (a.storage === "r2") await deleteR2(a.filename);
  else {
    const b = await bucket();
    for await (const f of b.find({ filename: a.filename })) await b.delete(f._id);
  }
  await collection.deleteOne({ id });
}

/** File bytes for the /uploads route, or null. */
export async function readUpload(filename: string): Promise<{ data: Buffer; mime: string } | null> {
  const asset = await (await assets()).findOne({ filename });
  if (asset?.storage === "r2") return getR2(filename);
  const b = await bucket();
  const f = await b.find({ filename }).limit(1).next();
  if (!f) return null;
  const chunks: Buffer[] = [];
  for await (const c of b.openDownloadStream(f._id)) chunks.push(c as Buffer);
  return { data: Buffer.concat(chunks), mime: (f.metadata?.mime as string) ?? "application/octet-stream" };
}
