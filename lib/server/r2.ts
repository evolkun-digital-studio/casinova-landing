import "server-only";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

let client: S3Client | undefined;
function config() {
  const account = process.env.R2_ACCOUNT_ID?.trim();
  const bucket = process.env.R2_BUCKET?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  if (!account || !bucket || !accessKeyId || !secretAccessKey) throw new Error("R2 storage is not configured. Set R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY.");
  client ??= new S3Client({ region: "auto", endpoint: `https://${account}.r2.cloudflarestorage.com`, credentials: { accessKeyId, secretAccessKey } });
  return { client, bucket };
}

export async function putR2(filename: string, data: Buffer, mime: string) {
  const { client, bucket } = config();
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: filename, Body: data, ContentType: mime, CacheControl: "public, max-age=31536000, immutable" }));
}

export async function getR2(filename: string): Promise<{ data: Buffer; mime: string }> {
  const { client, bucket } = config();
  const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: filename }));
  if (!object.Body) throw new Error("The R2 object has no body.");
  return { data: Buffer.from(await object.Body.transformToByteArray()), mime: object.ContentType ?? "application/octet-stream" };
}

export async function deleteR2(filename: string) {
  const { client, bucket } = config();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: filename }));
}

/** Short-lived URL the browser can PUT one file to directly (bypasses the app server's body limits). */
export async function presignPutR2(filename: string, mime: string, size: number) {
  const { client, bucket } = config();
  return getSignedUrl(
    client,
    new PutObjectCommand({ Bucket: bucket, Key: filename, ContentType: mime, ContentLength: size, CacheControl: "public, max-age=31536000, immutable" }),
    { expiresIn: 300, signableHeaders: new Set(["content-type", "content-length"]) },
  );
}

/** Size + type of a stored object, or null if it doesn't exist. */
export async function headR2(filename: string): Promise<{ size: number; mime: string } | null> {
  const { client, bucket } = config();
  try {
    const h = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: filename }));
    return { size: h.ContentLength ?? 0, mime: h.ContentType ?? "" };
  } catch (e) {
    if ((e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
    throw e;
  }
}

/** First bytes of an object (for type sniffing and image dimensions). */
export async function headBytesR2(filename: string, bytes = 256 * 1024): Promise<Buffer> {
  const { client, bucket } = config();
  const o = await client.send(new GetObjectCommand({ Bucket: bucket, Key: filename, Range: `bytes=0-${bytes - 1}` }));
  return Buffer.from((await o.Body?.transformToByteArray()) ?? []);
}
