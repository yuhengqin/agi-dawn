import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@agidawn/backend/db";
import { modules, sources } from "./architecture-sources.ts";

after(closeDb);

// Nothing kept that nothing uses. Stored state and settings outlive the code that used them, and an
// unread field still costs a query; each check names what to delete. They compare names, so a column
// whose name its table's code also uses for something else slips through. Tests, fixtures and local
// tools do not make anything used.
const words = (text: string) => new Set(text.match(/[A-Za-z_][A-Za-z0-9_]*/g));

test("every table and column is used by the code that reads and writes the database", async () => {
  const files = [...["packages/backend/src", "apps/api/src", "apps/worker/src"].flatMap((dir) => sources(dir)), ...modules()].map(({ text }) => words(text));
  const columns = await sql<{ table_name: string; column_name: string }[]>`
    SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> 'schema_migrations'`;
  const unused = new Set<string>();
  for (const { table_name: table, column_name: column } of columns) {
    const users = files.filter((names) => names.has(table));
    if (users.length === 0) unused.add(`table ${table}`);
    // created_at is the row's own timestamp, kept on every table for operations.
    else if (column !== "created_at" && !users.some((names) => names.has(column))) unused.add(`${table}.${column}`);
  }
  assert.deepEqual([...unused], [], "drop it with a migration in the same change");
});
