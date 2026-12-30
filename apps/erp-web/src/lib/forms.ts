/** Text of a field without the spaces around it. */
export const text = (data: FormData, name: string) => String(data.get(name) ?? "").trim();

/** The same for an optional field: empty clears it. */
export const optionalText = (data: FormData, name: string) => text(data, name) || null;

/**
 * Only what the user changed since the form was opened. Sending the rest would undo what someone
 * else saved meanwhile. Null when nothing changed.
 */
export function changesFrom<T extends object>(before: T, values: Partial<T>): Partial<T> | null {
  const changes = Object.entries(values).filter(([key, value]) => value !== before[key as keyof T]);
  return changes.length > 0 ? (Object.fromEntries(changes) as Partial<T>) : null;
}
