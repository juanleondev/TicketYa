/** To compare without case or accents: "Jabón " is `jabon`. */
export const plainText = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
