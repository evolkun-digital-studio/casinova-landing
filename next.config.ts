import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // Word/PDF import libraries: load from node_modules at runtime instead of bundling
  serverExternalPackages: ["mammoth", "unpdf"],
  experimental: {
    // Media uploads go through a Server Action (default limit 1 MB). Images may be up to 8 MB
    // (MAX_UPLOAD) and the client sends one file per request, so allow 8 MB + multipart overhead.
    serverActions: { bodySizeLimit: "9mb" },
  },
  images: {
    // game art served by the live Casinova site
    remotePatterns: [new URL("https://csnva-images-329712896.s3.eu-north-1.amazonaws.com/**")],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
