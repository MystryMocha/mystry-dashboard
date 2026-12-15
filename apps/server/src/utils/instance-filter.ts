/**
 * A condition for a table with an `instance_id` column that keeps the rows of the listed instances; null keeps every row, rows
 * of no instance included. Spread `params` where the condition stands among the query's parameters.
 */
export function inInstances(instanceIds: readonly string[] | null | undefined): {
  sql: string;
  params: [string | null, string | null];
} {
  const list = instanceIds == null ? null : JSON.stringify(instanceIds);
  return { sql: '(? IS NULL OR instance_id IN (SELECT value FROM json_each(?)))', params: [list, list] };
}
