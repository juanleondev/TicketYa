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

/** Hands a file to the browser as a download. */
export function saveFile(fileName: string, content: BlobPart, type?: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = fileName;
  link.click();
  // Later, or some browsers cancel the download.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** Saves the file of an answer of the API, with the name it says. */
export async function saveResponse(response: Pick<Response, "headers" | "blob">, otherwise: string) {
  const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1];
  saveFile(name ?? otherwise, await response.blob());
}

/** Downloads an Excel. `fileName` goes without extension. */
export async function saveXlsx(fileName: string, sheets: XlsxSheet[]) {
  const { buildXlsx, XLSX_CONTENT_TYPE } = await import("@ticketya/shared/xlsx");
  saveFile(`${fileName}.xlsx`, buildXlsx(sheets) as Uint8Array<ArrayBuffer>, XLSX_CONTENT_TYPE);
}
