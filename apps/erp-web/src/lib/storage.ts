/** Preferences of this computer. Browsers that block site data throw: then nothing is remembered. */
export function readSaved(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function save(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered; the choice still works until the page is closed.
  }
}
