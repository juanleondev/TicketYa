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
