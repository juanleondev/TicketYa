/** Spanish names of what the audit log records. Whatever is missing here is shown as it comes. */
export const ENTITIES: Record<string, string> = { company: "Empresa" };

const VERBS: Record<string, string> = { created: "Registró", updated: "Cambió", deleted: "Eliminó" };

const FIELDS: Record<string, string> = { ruc: "RUC", legalName: "Razón social" };

/** Columns that say nothing to the user, or that the list already shows. */
const HIDDEN = new Set(["id", "tenantId", "createdAt", "updatedAt", "deletedAt", "deletedBy"]);

/** `company.updated`: "Cambió · Empresa". */
export function describeAction(action: string, entity: string): string {
  const verb = action.slice(action.lastIndexOf(".") + 1);
  return `${VERBS[verb] ?? verb} · ${ENTITIES[entity] ?? entity}`;
}

export interface Change {
  field: string;
  before: string;
  after: string;
}

const isRow = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function text(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** The fields that changed, in the order of the row. */
export function describeChanges(before: unknown, after: unknown): Change[] {
  const [old, current] = [isRow(before) ? before : {}, isRow(after) ? after : {}];
  return [...new Set([...Object.keys(old), ...Object.keys(current)])]
    .filter((field) => !HIDDEN.has(field))
    .map((field) => ({ field: FIELDS[field] ?? field, before: text(old[field]), after: text(current[field]) }))
    .filter((change) => change.before !== change.after);
}
