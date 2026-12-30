const soles = new Intl.NumberFormat("es-PE", { style: "currency", currency: "PEN" });

/** Soles kept as text by the API: `"5000.00"`. */
export const formatSoles = (amount: string) => soles.format(amount as Intl.StringNumericLiteral);
