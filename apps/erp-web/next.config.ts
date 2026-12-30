import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@ticketya/erp-api", "@ticketya/erp-db", "@ticketya/shared"],
  redirects: async () => [{ source: "/", destination: "/sales", permanent: false }],
};

export default nextConfig;

// Exposes Cloudflare bindings (the API service binding) to `next dev`.
initOpenNextCloudflareForDev();
