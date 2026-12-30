const UNITS =
  "CERO UNO DOS TRES CUATRO CINCO SEIS SIETE OCHO NUEVE DIEZ ONCE DOCE TRECE CATORCE QUINCE DIECISEIS DIECISIETE DIECIOCHO DIECINUEVE VEINTE VEINTIUNO VEINTIDOS VEINTITRES VEINTICUATRO VEINTICINCO VEINTISEIS VEINTISIETE VEINTIOCHO VEINTINUEVE".split(
    " ",
  );
const TENS = "- - - TREINTA CUARENTA CINCUENTA SESENTA SETENTA OCHENTA NOVENTA".split(" ");
const HUNDREDS =
  "- CIENTO DOSCIENTOS TRESCIENTOS CUATROCIENTOS QUINIENTOS SEISCIENTOS SETECIENTOS OCHOCIENTOS NOVECIENTOS".split(" ");

function below100(n: number): string {
  if (n < 30) return UNITS[n] ?? "";
  const ten = TENS[Math.floor(n / 10)] ?? "";
  return n % 10 ? `${ten} Y ${UNITS[n % 10]}` : ten;
}

function below1000(n: number): string {
  if (n === 100) return "CIEN";
  if (n < 100) return below100(n);
  const hundred = HUNDREDS[Math.floor(n / 100)] ?? "";
  return n % 100 ? `${hundred} ${below100(n % 100)}` : hundred;
}

/** "UNO" becomes "UN" before MIL and MILLONES. */
const short = (words: string) => words.replace(/UNO$/, "UN");

function belowMillion(n: number): string {
  const thousands = Math.floor(n / 1000);
  const rest = n % 1000;
  if (!thousands) return below1000(rest);
  const words = thousands === 1 ? "MIL" : `${short(below1000(thousands))} MIL`;
  return rest ? `${words} ${below1000(rest)}` : words;
}

const CURRENCIES = { PEN: "SOLES", USD: "DOLARES AMERICANOS" } as const;

/** The amount as every document must spell it: `"118.50"` → `"SON CIENTO DIECIOCHO CON 50/100 SOLES"`. */
export function amountInWords(amount: string, currency: keyof typeof CURRENCIES): string {
  const [whole = "0", cents = "00"] = amount.split(".");
  const n = Number(whole);
  const millions = Math.floor(n / 1_000_000);
  const rest = n % 1_000_000;
  const parts = [
    millions === 1 && "UN MILLON",
    millions > 1 && `${short(belowMillion(millions))} MILLONES`,
    (rest > 0 || millions === 0) && belowMillion(rest),
  ];
  return `SON ${parts.filter(Boolean).join(" ")} CON ${cents}/100 ${CURRENCIES[currency]}`;
}
