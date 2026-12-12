// Populate derived public text, card metrics and link targets. Never republish or capture private material.
import { parseArgs } from "node:util";
import { sql, closeDb } from "@agidawn/backend/db";
import { installModules } from "@agidawn/backend/modules";
import { SERVER_MODULES } from "@agidawn/site/modules/server";
import { READER_FROM, readerBodyAllowed, readerVisible } from "@agidawn/backend/publication/access";
import { refreshReading } from "@agidawn/backend/publication/reading-projection";

export async function refreshPublishedReading(database: string) {
  const [target] = await sql`SELECT current_database() AS name`;
  if (database !== target!.name) throw new Error("database name must match --database");
  let after = "", checked = 0, refreshed = 0;
  for (;;) {
    const rows = await sql<{id: string}[]>`SELECT p.article_id AS id ${READER_FROM}
      WHERE p.article_id > ${after} AND ${readerVisible} AND ${readerBodyAllowed} AND a.body_html IS NOT NULL
      ORDER BY p.article_id LIMIT 100`;
    if (!rows.length) return {checked, refreshed};
    for (const {id} of rows) {
      const changed = await sql.begin(async tx => {
        await tx`SELECT id FROM articles WHERE id=${id} FOR UPDATE`;
        return refreshReading(tx, id);
      });
      if (changed) refreshed++;
      checked++;
      after = id;
    }
  }
}

if (import.meta.main) {
  const {values} = parseArgs({ options: { database: { type: "string" } } });
  if (!values.database) throw new Error("请用 --database 指定要更新的数据库名");
  installModules(SERVER_MODULES);
  try { console.log(JSON.stringify(await refreshPublishedReading(values.database))); }
  finally { await closeDb(); }
}
