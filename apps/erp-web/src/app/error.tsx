"use client";

import { useEffect } from "react";
import { CrashState } from "@/components/common";

/** The menu itself failed to draw, so there is nothing around the message. */
export default function ShellError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <main className="mx-auto max-w-xl p-6">
      <CrashState onRetry={retry} />
    </main>
  );
}
