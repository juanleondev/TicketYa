import { localDb } from "../local-db";
import { type OfRegister, unsentVouchers } from "./vouchers";

/** What this browser has not sent yet. */
export interface Unsent {
  notes: number;
  movements: number;
  photos: number;
  /** Series of those registers, as far as the notes in this browser tell. */
  series: string[];
}

export async function getUnsent(ofRegister: OfRegister): Promise<Unsent> {
  const [notes, movements, photos] = await Promise.all([
    localDb.saleNotes.where("syncStatus").equals("pending").filter(ofRegister).toArray(),
    localDb.cashMovements.where("syncStatus").equals("pending").filter(ofRegister).toArray(),
    unsentVouchers(ofRegister),
  ]);
  const seriesOf = new Map([...notes, ...photos.map(({ note }) => note)].map((note) => [note.registerId, note.series]));
  // A cash movement does not say its series.
  for (const registerId of new Set(movements.map((movement) => movement.registerId))) {
    if (seriesOf.has(registerId)) continue;
    const note = await localDb.saleNotes.filter((row) => row.registerId === registerId).first();
    if (note) seriesOf.set(registerId, note.series);
  }
  const series = [...seriesOf.values()];
  return {
    notes: notes.length,
    movements: movements.length,
    photos: photos.length,
    series: [...new Set(series)].sort(),
  };
}

export const unsentTotal = ({ notes, movements, photos }: Unsent) => notes + movements + photos;

const countOf = (count: number, one: string, many: string) =>
  count === 0 ? [] : [count === 1 ? `1 ${one}` : `${count} ${many}`];
const list = new Intl.ListFormat("es", { type: "conjunction" });

/** "2 notas, 1 movimiento de caja y 1 foto". */
export function describeUnsent({ notes, movements, photos }: Unsent): string {
  return list.format([
    ...countOf(notes, "nota", "notas"),
    ...countOf(movements, "movimiento de caja", "movimientos de caja"),
    ...countOf(photos, "foto", "fotos"),
  ]);
}
