import { sql, type Tx } from "../db.ts";
import type { SourceRow } from "./types.ts";

export type CollectionRun = { source: SourceRow; id: number; version: string };

// A scheduler lease changes next_fetch_at without changing the inputs of an active read.
const version = sql`md5(row(kind, config, enabled, cursor, tier, participation_mode, first_party,
  interval_minutes, name, extract(epoch FROM updated_at))::text)`;

/** Lock members in the same order for single sources and overlapping shards. Never wait for HTTP here. */
export async function claimSources(ids: string[], eligible: (source: SourceRow) => boolean, detail?: {reason: string}) {
  if (!ids.length) return {sources: [], runs: []};
  return sql.begin(async tx => {
    const sources = await tx<(SourceRow & {version: string})[]>`
      SELECT id, name, kind, config, tier, participation_mode, first_party, interval_minutes, enabled, cursor,
        fail_count, ${version} AS version FROM sources WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
    const selected = sources.filter(eligible);
    const runs: CollectionRun[] = [];
    for (const source of selected) {
      await tx`UPDATE fetch_runs SET status='skipped', finished_at=clock_timestamp()
        WHERE source_id=${source.id} AND status='running'`;
      const [row] = await tx<{id: number}[]>`INSERT INTO fetch_runs(source_id, detail)
        VALUES (${source.id}, ${detail ? tx.json(detail) : null}) RETURNING id`;
      runs.push({source, id: row!.id, version: source.version});
    }
    return {sources, runs};
  });
}

/** Re-read ownership after the source lock, including claims committed while we waited for it. */
export async function currentRun(tx: Tx, run: CollectionRun, finishing = false) {
  const [source] = await tx`SELECT ${version} AS version FROM sources WHERE id=${run.source.id}
    ${finishing ? tx`FOR UPDATE` : tx`FOR SHARE`}`;
  if (!source || source.version !== run.version) {
    await tx`UPDATE fetch_runs SET status='skipped',finished_at=clock_timestamp()
      WHERE id=${run.id} AND status='running'`;
    return false;
  }
  return (await tx`SELECT 1 FROM fetch_runs WHERE id=${run.id} AND status='running'`).length === 1;
}

export async function storeCurrent(run: CollectionRun, write: (tx: Tx) => Promise<void>) {
  return sql.begin(async tx => {
    if (!await currentRun(tx, run)) return false;
    await write(tx);
    return true;
  });
}
