import { useMutation } from "@tanstack/react-query";
import type { ClientResponse } from "hono/client";
import { DownloadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { saveFile } from "@/lib/files";

/** Saves a file that the API gives, with the name it says. */
export function DownloadFile({
  label,
  name,
  read,
}: {
  label: string;
  /** If the API gives none. */
  name: string;
  read: () => Promise<ClientResponse<unknown>>;
}) {
  const download = useMutation({
    mutationFn: async () => {
      const response = await read();
      // Throws what the API says.
      if (!response.ok) await parseResponse(response);
      saveFile(
        /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? name,
        await response.blob(),
      );
    },
  });
  return (
    <div className="grid gap-1">
      <Button variant="outline" className="h-11 lg:h-8" disabled={download.isPending} onClick={() => download.mutate()}>
        <DownloadIcon /> {label}
      </Button>
      {download.error ? (
        <p role="alert" className="text-destructive">
          {apiErrorMessage(download.error)}
        </p>
      ) : null}
    </div>
  );
}
