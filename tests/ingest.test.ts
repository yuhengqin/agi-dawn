// A paused external source must not accept new reports or look healthy after a rejected push.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@agidawn/backend/db";
import { IngestError, ingestItems } from "@agidawn/backend/ingest/items";
import { stopBoss } from "@agidawn/backend/jobs/queue";
import { tag } from "./setup.ts";

after(async () => {
  await stopBoss();
  await closeDb();
});

test("a paused external source rejects pushed items without recording a successful fetch", async () => {
  const sourceId = `test-paused-ingest-${tag()}`;
  const lastOkAt = new Date("2026-09-01T00:00:00Z");
  await sql`
    INSERT INTO sources (id, name, kind, config, tier, participation_mode, enabled, health, last_ok_at)
    VALUES (${sourceId}, 'Paused external source', 'external', '{}'::jsonb, 'T2', 'editorial', false, 'paused', ${lastOkAt})`;

  await assert.rejects(
    ingestItems({ sourceId, items: [{ title: "New report", url: `https://example.org/${sourceId}` }] }),
    (error: unknown) => error instanceof IngestError && error.status === 409,
  );

  const [source] = await sql<{ last_ok_at: Date }[]>`SELECT last_ok_at FROM sources WHERE id = ${sourceId}`;
  const [articles] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM articles WHERE source_id = ${sourceId}`;
  assert.equal(source!.last_ok_at.toISOString(), lastOkAt.toISOString());
  assert.equal(articles!.count, 0);

  await sql`UPDATE sources SET enabled = true WHERE id = ${sourceId}`;
  assert.deepEqual(await ingestItems({ sourceId, items: [{ title: "New report", url: `https://example.org/${sourceId}` }] }), { ok: true, created: 1 });
});

test("pausing a report during the second insert rolls it back without recording a successful batch", async () => {
  const sourceId="pause-during-"+tag(), lastOkAt=new Date("2026-09-01T00:00:00Z");
  await sql`INSERT INTO sources(id,name,kind,config,last_ok_at)
    VALUES (${sourceId},'Pause while writing','external','{}',${lastOkAt})`;
  const items=["First","Hold second","Third"].map((title,i)=>({title,url:"https://example.org/"+sourceId+"/"+i}));
  await sql.unsafe(`CREATE FUNCTION hold_second_item() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.title='Hold second' THEN PERFORM pg_advisory_xact_lock(230871); END IF; RETURN NEW; END $$`);
  await sql.unsafe("CREATE TRIGGER hold_second BEFORE INSERT ON articles FOR EACH ROW EXECUTE FUNCTION hold_second_item()");
  let push: ReturnType<typeof ingestItems> | undefined;
  try {
    await sql.begin(async tx=>{
      await tx`SELECT pg_advisory_xact_lock(230871)`;
      await tx`SET LOCAL lock_timeout='3s'`;
      push=ingestItems({sourceId,items});
      for(let i=0;i<300;i++){
        const [blocked]=await tx`SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=230871 AND NOT granted
          AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`;
        if(blocked)break;
        if(i===299)assert.fail("second insert did not reach the gate");
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      await tx`UPDATE sources SET enabled=false,health='paused' WHERE id=${sourceId}`;
    });
    await assert.rejects(push!,e=>e instanceof IngestError && e.status===409);
    const rows=await sql`SELECT title FROM articles WHERE source_id=${sourceId}`;
    assert.deepEqual(rows.map(r=>r.title),["First"]);
    const [source]=await sql`SELECT last_ok_at,last_fetch_at FROM sources WHERE id=${sourceId}`;
    assert.equal(source!.last_ok_at.toISOString(),lastOkAt.toISOString());
    assert.equal(source!.last_fetch_at,null);
    assert.equal((await sql`SELECT 1 FROM ingest_events WHERE summary->>'sourceId'=${sourceId}`).length,0);
    await sql`UPDATE sources SET enabled=true WHERE id=${sourceId}`;
    assert.deepEqual(await ingestItems({sourceId,items}),{ok:true,created:2});
  } finally {
    await sql.unsafe("DROP TRIGGER hold_second ON articles");
    await sql.unsafe("DROP FUNCTION hold_second_item()");
  }
});

test("an externally reported calendar day stays date-only through storage", async () => {
  const sourceId = `test-date-ingest-${tag()}`;
  await ingestItems({ sourceId, items: [{ title: "Calendar day", url: `https://example.org/${sourceId}`, publishedAt: "2026-10-13" }] });
  const [row] = await sql`SELECT publication_time, published_at_claim FROM articles WHERE source_id=${sourceId}`;
  assert.equal(row!.publication_time, "2026-10-13");
  assert.equal(row!.published_at_claim.toISOString(), "2026-10-13T00:00:00.000Z");
});

test("external reports use the new namespace for backfill flags and preserve the raw payload", async () => {
  const sourceId = `test-brand-ingest-${tag()}`;
  for (const [flags, reason] of [[{backfill:true}, "reported-backfill"], [{baseline:true}, "reported-baseline"]] as const) {
    const raw = {_agidawn:flags, payload:"unchanged"};
    const url = `https://example.org/${sourceId}/${reason}`;
    await ingestItems({sourceId,items:[{title:"Imported report",url,raw}]});
    const [row] = await sql`SELECT raw,backfill_reason FROM articles WHERE source_id=${sourceId} AND url=${url}`;
    assert.deepEqual(row!.raw,raw);
    assert.equal(row!.backfill_reason,reason);
  }
});
