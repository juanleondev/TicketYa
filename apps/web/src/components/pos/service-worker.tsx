"use client";

import { useEffect } from "react";

/**
 * Registers `public/sw.js` in production builds (in dev it would cache stale
 * chunks). After registration it hands the worker the static files this page
 * already loaded, which were fetched before the worker could see them, so
 * the POS also opens offline right after the first visit.
 */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    let cancelled = false;
    navigator.serviceWorker
      .register("/sw.js")
      .then(() => navigator.serviceWorker.ready)
      .then((registration) => {
        if (cancelled) return;
        const urls = performance
          .getEntriesByType("resource")
          .map((entry) => entry.name)
          .filter((url) => url.startsWith(`${location.origin}/_next/static/`));
        registration.active?.postMessage({ type: "CACHE_URLS", urls: [location.href, ...urls] });
      })
      .catch((error) => console.warn("Service worker registration failed", error));
    return () => {
      cancelled = true;
    };
  }, []);
  return null;
}
