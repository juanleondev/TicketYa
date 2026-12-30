import { useMemo } from "react";
import { encode } from "uqr";
import { cn } from "@/lib/utils";

/**
 * QR code drawn locally as SVG (no network), dark modules on white so any camera reads it in both themes.
 * `paper`: for a document, black, level Q and with the wide border that SUNAT asks for.
 */
export function QrCode({
  value,
  label,
  className,
  paper = false,
}: {
  value: string;
  label: string;
  className?: string;
  paper?: boolean;
}) {
  const { size, path } = useMemo(() => {
    const { data } = encode(value, paper ? { ecc: "Q", border: 4 } : { ecc: "M", border: 2 });
    const parts: string[] = [];
    data.forEach((row, y) => {
      row.forEach((dark, x) => {
        if (dark) parts.push(`M${x} ${y}h1v1h-1z`);
      });
    });
    return { size: data.length, path: parts.join("") };
  }, [value, paper]);

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className={cn("bg-white", !paper && "rounded-lg", className)}
    >
      <path d={path} fill={paper ? "#000" : "#111827"} />
    </svg>
  );
}
