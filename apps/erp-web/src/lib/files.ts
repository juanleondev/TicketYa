import type { XlsxSheet } from "@ticketya/shared/xlsx";
import { InputError } from "./api";

/** `data:image/png;base64,…` */
export function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new InputError("No se pudo leer el archivo."));
    reader.readAsDataURL(blob);
  });
}

/** The content of a file in base64, as the API takes it. */
export const readBase64 = async (file: Blob) => (await readDataUrl(file)).split(",")[1] ?? "";

/** Downloads an Excel. `fileName` goes without extension. */
export async function saveXlsx(fileName: string, sheets: XlsxSheet[]) {
  const { buildXlsx, XLSX_CONTENT_TYPE } = await import("@ticketya/shared/xlsx");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([buildXlsx(sheets) as Uint8Array<ArrayBuffer>], { type: XLSX_CONTENT_TYPE }),
  );
  link.download = `${fileName}.xlsx`;
  link.click();
  // Later, or some browsers cancel the download.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
