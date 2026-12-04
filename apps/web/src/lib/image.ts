/** Longest side of a voucher photo after resizing: enough to read an operation number. */
export const PHOTO_MAX_SIDE = 1600;
const JPEG_QUALITY = 0.82;

/** Size that fits `width`×`height` inside `max` on its longest side, keeping the aspect ratio. Never upscales. */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Re-encodes a camera photo as a JPEG of at most `PHOTO_MAX_SIDE` pixels (a few
 * hundred KB instead of several MB), applying the EXIF orientation.
 */
export async function compressPhoto(file: Blob): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("No se pudo leer la foto. Usa una imagen JPEG o PNG.");
  }
  try {
    const size = fitWithin(bitmap.width, bitmap.height, PHOTO_MAX_SIDE);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No se pudo procesar la foto.");
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("No se pudo procesar la foto."))),
        "image/jpeg",
        JPEG_QUALITY,
      ),
    );
  } finally {
    bitmap.close();
  }
}

/** The photo as a `File`, as the upload form expects. */
export function photoFile(blob: Blob, id: string): File {
  return new File([blob], `${id}.jpg`, { type: blob.type || "image/jpeg" });
}
