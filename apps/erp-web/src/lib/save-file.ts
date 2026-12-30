/** Hands a file to the browser as a download. */
export function saveFile(fileName: string, content: BlobPart, type?: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = fileName;
  link.click();
  // Later, or some browsers cancel the download.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
