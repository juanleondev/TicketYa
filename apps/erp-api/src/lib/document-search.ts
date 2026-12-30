import { type Column, or, type SQL, sql } from "drizzle-orm";
import { normalize } from "../services/parties";

/**
 * Finds what has a number and names somebody by the text that a person types: `F001-12`, `F001`, `12`, or words of a
 * name or its document. `letters`: those that its series may start with. `name` and `docNumber`: the copies saved
 * when it was issued. `searchText`: of the same person, as it is now.
 */
export function matchesDocument(
  q: string | undefined,
  letters: string,
  of: { series: Column; number: Column; name: Column; docNumber: Column; searchText: Column },
): SQL | undefined {
  if (!q) return undefined;
  const words = normalize(q).split(" ").filter(Boolean);
  // `strpos`, not `like`: nothing to escape.
  const text = sql`concat_ws(' ', ${of.searchText}, regexp_replace(lower(normalize(${of.name}, NFD)), '[\\u0300-\\u036f.''’]', '', 'g'), ${of.docNumber})`;
  const [, series, number] = q.toUpperCase().match(new RegExp(`^(?:([${letters}][0-9A-Z]{3})-?)?0*(\\d{1,8})?$`)) ?? [];
  const numbered =
    series || number
      ? sql`(${series ? sql`${of.series} = ${series}` : sql`true`} and ${number ? sql`${of.number} = ${Number(number)}` : sql`true`})`
      : undefined;
  // A few digits are a number: they would also be inside of many documents of people.
  const onlyNumber = /^\d{1,4}$/.test(q);
  const named =
    words.length > 0 && !onlyNumber
      ? sql`(${sql.join(
          words.map((word) => sql`strpos(${text}, ${word}) > 0`),
          sql` and `,
        )})`
      : undefined;
  return or(numbered, named) ?? sql`false`;
}
