import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@ticketya/shared", "@ticketya/search"],
};

export default nextConfig;

// Exposes Cloudflare bindings (e.g. the API service binding) to `next dev`.
initOpenNextCloudflareForDev();
