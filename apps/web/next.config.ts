import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@ticketya/shared", "@ticketya/search"],
  // `next dev` only serves its dev resources to localhost. Comma-separated extra hosts, e.g. the
  // computer's LAN IP so a real phone can open `/c` (see "Testing the linked phone" in the README).
  allowedDevOrigins: process.env.DEV_ALLOWED_ORIGINS?.split(",").filter(Boolean),
};

export default nextConfig;

// Exposes Cloudflare bindings (e.g. the API service binding) to `next dev`.
initOpenNextCloudflareForDev();
