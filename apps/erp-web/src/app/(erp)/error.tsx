"use client";

import { useEffect } from "react";
import { ErrorState } from "@/components/common";

/** A screen failed to draw: the menu stays, so the user can go on working elsewhere. */
export default function ScreenError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  return <ErrorState error={error} onRetry={retry} />;
}
