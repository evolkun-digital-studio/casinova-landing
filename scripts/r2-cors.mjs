// Allows the admin panel to upload images straight from the browser to R2.
// Usage: node --env-file=.env.local scripts/r2-cors.mjs https://thecasinova.com [http://localhost:3000]
import { PutBucketCorsCommand, S3Client } from "@aws-sdk/client-s3";

const origins = process.argv.slice(2);
if (!origins.length) throw new Error("Pass the site origin(s), e.g. https://thecasinova.com");
const { R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = process.env;
const client = new S3Client({
  region: "auto",
  endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
});
await client.send(
  new PutBucketCorsCommand({
    Bucket: R2_BUCKET,
    CORSConfiguration: {
      CORSRules: [{ AllowedOrigins: origins, AllowedMethods: ["PUT", "GET", "HEAD"], AllowedHeaders: ["content-type"], MaxAgeSeconds: 3600 }],
    },
  }),
);
console.log(`R2 CORS set for ${R2_BUCKET}: ${origins.join(", ")}`);
