// Paid requests: an answer already received is reused, every request actually sent counts against the
// budget (retries of one logical request included), and a lost answer is bought again at most once.
import { gate, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@agidawn/backend/db";
import { assertAccepted, completeReceipt, failureKind, ProviderRejectedError, BudgetExceededError, logicalKeyFor, markStalePendingReceipts, paidRequest, providerStopKey, ReceiptBusyError, ReceiptUnknownError, rejectReceivedResponse } from "@agidawn/backend/providers/receipts";
import { autoReleaseUnknownReceipts } from "@agidawn/backend/operations/recover";

const usage = { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 };
let answer: (hit: number) => string = () => '{"ok":true}';
let sent = 0;
class UnusableAnswer extends Error {}

const ask = async (subject: string) => {
  const receipt = await paidRequest({ service: "jina", purpose: "body_fallback", subject, identity: { subject } }, async () => {
    sent += 1;
    return { response: answer(sent), usage };
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(receipt.response));
  } catch {
    await rejectReceivedResponse(receipt.receiptId, "unusable extractor answer");
    throw new UnusableAnswer();
  }
  if (parsed === null || typeof parsed !== "object" || typeof (parsed as Record<string,unknown>).ok !== "boolean") {
    await rejectReceivedResponse(receipt.receiptId, "unusable extractor answer");
    throw new UnusableAnswer();
  }
  return receipt;
};

after(async () => { await closeDb(); });

test("429 distinguishes spending refusals from request and token rate limits", () => {
  const cases: [string, unknown, "refused" | "outage"][] = [
    ["jina", { message: "Rate limit reached" }, "outage"],
    ["socialdata", { error: { message: "insufficient balance" } }, "refused"],
    ["jina", { error: { message: "quota exceeded" } }, "outage"],
  ];
  for (const [service, response, expected] of cases) {
    assert.throws(() => assertAccepted(service, 429, JSON.stringify(response)), (error: unknown) => {
      assert.ok(error instanceof ProviderRejectedError);
      assert.equal(failureKind(error), expected, `${service}: ${JSON.stringify(response)}`);
      return true;
    });
  }
});

test("the migrations seed a budget for every paid service", async () => {
  const rows = await sql<{ service: string }[]>`SELECT service FROM budgets`;
  const services = new Set(rows.map((r) => r.service));
  for (const s of ["jina", "socialdata", "dajiala"]) assert.ok(services.has(s), `no budget for ${s}`);
});

test("an answer already received is reused instead of bought again", async () => {
  answer = () => '{"ok":true}';
  const subject = `reuse-${tag()}`;
  const before = sent;
  const first = await ask(subject);
  const second = await ask(subject);
  assert.equal(sent - before, 1);
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(second.receiptId, first.receiptId);
});

test("a claim considers old encodings, keeps pending and unknown outcomes blocked and retries only the current format", async () => {
  const old = { service: "upgrade-" + tag(), model: "model", purpose: "translate_body", identity: { v: 2 } };
  const current = { ...old, identity: { v: 3 }, previousIdentities: [old.identity] };
  const waiting = gate(), resume = gate();
  const first = paidRequest(old, async () => {
    waiting.open();
    await resume.promise;
    return { response: "saved" };
  });
  const unexpected = async () => assert.fail("an unresolved or received answer must not be bought again");
  try {
    await waiting.promise;
    await assert.rejects(paidRequest(current, unexpected), ReceiptBusyError);
  } finally { resume.open(); }
  const paid = await first;
  assert.equal((await paidRequest(current, unexpected)).receiptId, paid.receiptId);
  await sql`UPDATE receipts SET status='unknown' WHERE id=${paid.receiptId}`;
  await assert.rejects(paidRequest(current, unexpected), ReceiptUnknownError);
  await sql`UPDATE receipts SET status='failed' WHERE id=${paid.receiptId}`;
  const fresh = await paidRequest(current, async () => ({ response: "current format" }));
  assert.equal(fresh.receiptId, paid.receiptId);
  assert.equal(fresh.reused, false);
  const [saved] = await sql`SELECT logical_key,attempts FROM receipts WHERE id=${fresh.receiptId}`;
  assert.equal(saved!.logical_key, logicalKeyFor(current));
  assert.equal(saved!.attempts, 2);
  assert.equal((await paidRequest({ ...current, model: "different" }, async () => ({ response: "other" }))).reused, false);
  assert.equal((await paidRequest({ ...current, attemptTag: "retry" }, async () => ({ response: "retry" }))).reused, false);
  assert.equal((await paidRequest({ ...old, identity: { v: 3, batch: 2 }, previousIdentities: [{ v: 2, batch: 2 }] },
    async () => ({ response: "next batch" }))).reused, false);
});

test("a failed newer encoding cannot hide an automatic release on an older receipt for the same batch", async () => {
  const previous = { service: "separate-" + tag(), purpose: "translate_body", model: "same", identity: { v: 2, batch: 1 } };
  const current = { ...previous, identity: { v: 3, batch: 1 } };
  const upgraded = { ...current, previousIdentities: [previous.identity] };
  const lost = async () => { throw new Error("connection lost"); };
  const recover = () => autoReleaseUnknownReceipts(Date.now() + 31 * 60_000);
  await assert.rejects(paidRequest(previous, lost), ReceiptUnknownError);
  assert.equal((await recover()).released, 1);
  // Before the compatibility fix, a known rejection could already have created a second ID.
  await assert.rejects(paidRequest(current, async () => {
    throw new ProviderRejectedError("temporary refusal", 503, true);
  }), ProviderRejectedError);
  await assert.rejects(paidRequest(upgraded, lost), ReceiptUnknownError);
  assert.equal((await recover()).released, 0);
  await assert.rejects(paidRequest(upgraded, async () => assert.fail("no third uncertain purchase")), ReceiptUnknownError);
  const rows = await sql`SELECT status, attempts FROM receipts WHERE service=${previous.service} ORDER BY id`;
  assert.deepEqual(rows.map(r => [r.status, r.attempts]), [["unknown", 2], ["failed", 1]]);
});

test("a delayed recovery sweep cannot release a second lost attempt after a prompt upgrade", async () => {
  const old = { service: "recover-" + tag(), purpose: "review_body", model: "same", identity: { v: 2, batch: 1 } };
  const blocker = { ...old, identity: { v: 2, batch: 0 } };
  const upgraded = { ...old, identity: { v: 3, batch: 1 }, previousIdentities: [old.identity] };
  const lost = async () => { throw new Error("connection lost"); };
  await assert.rejects(paidRequest(blocker, lost), ReceiptUnknownError);
  await assert.rejects(paidRequest(old, lost), ReceiptUnknownError);
  await sql`UPDATE receipts SET updated_at=now()-interval '1 hour' WHERE logical_key=${logicalKeyFor(old)}`;
  const work = await sql.begin(async tx => {
    // Hold the first row after recovery has selected both attempts. A second sweep can
    // still release the older request, and the upgrade can retry it before the first resumes.
    await tx`SELECT id FROM receipts WHERE logical_key=${logicalKeyFor(blocker)} FOR UPDATE`;
    const sweep = autoReleaseUnknownReceipts(Date.now() + 31 * 60_000);
    for (let i = 0; i < 500; i++) {
      const [waiting] = await tx`SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`;
      if (waiting) {
        assert.equal((await autoReleaseUnknownReceipts()).released, 1);
        await assert.rejects(paidRequest(upgraded, lost), ReceiptUnknownError);
        return { sweep };
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("recovery never reached the locked receipt");
  });
  assert.equal((await work.sweep).released, 1, "only the blocker is still on its first attempt");
  await assert.rejects(paidRequest(upgraded, async () => assert.fail("no third purchase")), ReceiptUnknownError);
});

test("stale recovery waiting on a response transaction preserves its committed answer and attempt", async () => {
  const request = { service: "invariant-recovery-race", purpose: "invariant_test", identity: { race: tag() } };
  const asked = gate();
  const answer = gate();
  let sent = 0;
  const first = paidRequest(request, async () => {
    sent += 1;
    asked.open();
    await answer.promise;
    return { response: { saved: true } };
  });
  await asked.promise;
  const [row] = await sql<{ id: number }[]>`SELECT id FROM receipts WHERE logical_key = ${logicalKeyFor(request)}`;
  await sql`UPDATE receipts SET updated_at = now() - interval '11 minutes' WHERE id = ${row!.id}`;

  // Hold only the attempt row: paidRequest can write its received response, but cannot commit yet.
  const locked = gate();
  const release = gate();
  const blocker = sql.begin(async (tx) => {
    await tx`SELECT id FROM receipt_attempts WHERE receipt_id = ${row!.id} FOR UPDATE`;
    locked.open();
    await release.promise;
  });
  await locked.promise;
  const waitingOn = async (query: string) => {
    for (let i = 0; i < 500; i++) {
      const waiting = await sql`SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE ${query}`;
      if (waiting.length) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`transaction never waited on ${query}`);
  };
  let sweep: Promise<number> | undefined;
  try {
    answer.open();
    await waitingOn("%UPDATE receipt_attempts SET%");
    sweep = markStalePendingReceipts();
    await waitingOn("%UPDATE receipts SET status =%");
  } finally {
    release.open();
    await blocker;
  }
  await first;
  assert.equal(await sweep, 0, "a completed response no longer counts as stale pending");
  const again = await paidRequest(request, async () => {
    sent += 1;
    return { response: { saved: false } };
  });
  assert.equal(sent, 1);
  assert.equal(again.reused, true);
  assert.deepEqual(again.response, { saved: true });
  const [attempt] = await sql<{ status: string }[]>`SELECT status FROM receipt_attempts WHERE receipt_id = ${row!.id}`;
  assert.equal(attempt!.status, "received");
});

test("retries of unusable answers stop at the budget, and every request sent is counted", async () => {
  answer = () => "sorry, not json";
  const subject = `budget-${tag()}`;
  // Leave room for exactly two more requests in every window.
  const [c] = await sql<{ minute: number; hour: number; day: number }[]>`
    SELECT count(*) FILTER (WHERE started_at > now() - interval '1 minute')::int AS minute,
           count(*) FILTER (WHERE started_at > now() - interval '1 hour')::int AS hour,
           count(*)::int AS day
    FROM receipt_attempts WHERE service = 'jina' AND origin = 'live' AND started_at > now() - interval '1 day'`;
  await sql`UPDATE budgets SET per_minute = ${c!.minute + 2}, per_hour = ${c!.hour + 2}, per_day = ${c!.day + 2} WHERE service = 'jina'`;

  const before = sent;
  const outcomes: string[] = [];
  for (let i = 0; i < 5; i++) {
    // What a job retry does: the same logical request again.
    await ask(subject).then(
      () => outcomes.push("ok"),
      (error: unknown) => outcomes.push(error instanceof UnusableAnswer ? "unusable" : error instanceof BudgetExceededError ? "budget" : String(error)),
    );
  }
  assert.equal(sent - before, 2, "requests sent");
  assert.deepEqual(outcomes, ["unusable", "unusable", "budget", "budget", "budget"]);
  const attempts = await sql<{ status: string; tokens: number }[]>`
    SELECT a.status, (a.usage->>'total_tokens')::int AS tokens
    FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id WHERE r.subject = ${subject} ORDER BY a.attempt`;
  assert.deepEqual(attempts.map((a) => a.tokens), [100, 100], "each attempt keeps its own usage");
});

// Failure mode: two workers can both see the last budget slot before either saves its attempt.
test("concurrent distinct requests cannot both spend the last service budget slot", async () => {
  const service = `invariant-concurrent-budget-${tag()}`;
  await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day) VALUES (${service}, 1, 100, 100)`;
  const locked = gate();
  const release = gate();
  const blocker = sql.begin(async (tx) => {
    // Reads still run, but an attempt cannot commit until both workers reach a database lock.
    await tx`LOCK TABLE receipt_attempts IN SHARE MODE`;
    locked.open();
    await release.promise;
  });
  await locked.promise;
  let sent = 0;
  const send = async () => { sent += 1; return { response: { ok: true } }; };
  const outcomes: Promise<PromiseSettledResult<unknown>>[] = [];
  const request = (identity: string) => {
    outcomes.push(paidRequest({ service, purpose: "invariant_test", identity }, send).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    ));
  };
  const waitForBlocked = async (count: number) => {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const rows = await sql`SELECT pid FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'`;
      if (rows.length === count) return;
      assert.ok(Date.now() < deadline, `expected ${count} requests at the database barrier, saw ${rows.length}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  try {
    request("first");
    await waitForBlocked(1);
    request("second");
    await waitForBlocked(2);
  } finally {
    release.open();
    await blocker;
  }
  const results = await Promise.all(outcomes);
  assert.equal(sent, 1, "only one request may reach the paid provider");
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.ok(results.some((r) => r.status === "rejected" && r.reason instanceof BudgetExceededError));
  const [attempts] = await sql<{ count: number }[]>`SELECT count(*) FROM receipt_attempts WHERE service = ${service}`;
  assert.equal(attempts!.count, 1, "the refused request must not reserve another paid attempt");
});

// Failure modes: checking only the shortest window loses sustained-spend limits; counting expired
// attempts never restores the allowance. Exercise each longer window without exhausting the others.
for (const window of [
  { name: "hour", insideMs: 2 * 60_000, expiredMs: 61 * 60_000, perHour: 1, perDay: 100 },
  { name: "day", insideMs: 2 * 3_600_000, expiredMs: 25 * 3_600_000, perHour: 100, perDay: 1 },
]) test(`the ${window.name} budget independently refuses a paid request until its attempt expires`, async () => {
  const service = `invariant-${window.name}-budget-${tag()}`;
  await sql`INSERT INTO budgets (service, per_minute, per_hour, per_day)
    VALUES (${service}, 100, ${window.perHour}, ${window.perDay})`;
  let sent = 0;
  const send = async () => { sent += 1; return { response: { ok: true } }; };
  const first = await paidRequest({ service, purpose: "invariant_test", identity: "first" }, send);
  await sql`UPDATE receipt_attempts SET started_at = ${new Date(Date.now() - window.insideMs)} WHERE receipt_id = ${first.receiptId}`;

  const next = { service, purpose: "invariant_test", identity: "next" };
  await assert.rejects(paidRequest(next, send), BudgetExceededError);
  assert.equal(sent, 1, "the exhausted window prevents sending, even when the other windows have room");

  await sql`UPDATE receipt_attempts SET started_at = ${new Date(Date.now() - window.expiredMs)} WHERE receipt_id = ${first.receiptId}`;
  const resumed = await paidRequest(next, send);
  assert.equal(resumed.reused, false);
  assert.equal(sent, 2, "an expired attempt no longer consumes the service allowance");
});

test("an unknown outcome is released automatically once, so a lost answer costs at most one repeat", async () => {
  // A service without a budget row: the budget tests above may have used up jina's.
  const req = { service: "invariant-unbudgeted", purpose: "invariant_test", subject: `lost-${tag()}`, identity: { lost: tag() } };
  let sent = 0;
  const lost = () => {
    sent += 1;
    return Promise.reject(new Error("socket hang up after sending"));
  };
  const status = async () => (await sql<{ status: string }[]>`SELECT status FROM receipts WHERE subject = ${req.subject}`)[0]!.status;
  const age = () => sql`UPDATE receipts SET updated_at = now() - interval '31 minutes' WHERE subject = ${req.subject}`;

  await assert.rejects(paidRequest(req, lost));
  assert.equal(await status(), "unknown");
  await autoReleaseUnknownReceipts();
  assert.equal(await status(), "unknown", "not within half an hour");

  await age();
  await autoReleaseUnknownReceipts();
  assert.equal(await status(), "failed");
  await assert.rejects(paidRequest(req, lost));
  assert.equal(sent, 2, "one repeat after the release");

  await age();
  await autoReleaseUnknownReceipts();
  assert.equal(await status(), "unknown", "a second loss waits for the admin");
  await assert.rejects(paidRequest(req, lost), ReceiptUnknownError);
  assert.equal(sent, 2);
});

test("a delayed result remains usable while its attempt is unknown and has not been released", async () => {
  const req = { service: "delay-" + tag(), purpose: "test", identity: "unreleased request" };
  const first = await paidRequest(req, async () => {
    await sql`UPDATE receipts SET updated_at=now()-interval '11 minutes' WHERE service=${req.service}`;
    assert.equal(await markStalePendingReceipts(), 1);
    return { response: "recorded" };
  });
  assert.equal(first.response, "recorded");
  assert.equal((await paidRequest(req, async () => assert.fail("no repeat"))).reused, true);
});

for (const late of ["success", "timeout", "refusal", "success while retrying"]) test(`a late ${late} cannot replace the answer of a newer paid attempt`, async () => {
  const req = { service: "late-" + tag(), purpose: "test", identity: "one logical request" };
  const started = gate(), finish = gate();
  const first = paidRequest(req, async () => {
    started.open();
    await finish.promise;
    if (late === "timeout") throw new Error("timeout");
    if (late === "refusal") throw new ProviderRejectedError(req.service + " HTTP 402: insufficient balance", 402, false);
    return { response: "obsolete", requestId: "old", usage };
  });
  await started.promise;
  try {
    await sql`UPDATE receipts SET updated_at=now()-interval '11 minutes' WHERE service=${req.service}`;
    assert.equal(await markStalePendingReceipts(), 1);
    await sql`UPDATE receipts SET updated_at=now()-interval '31 minutes' WHERE service=${req.service}`;
    assert.equal((await autoReleaseUnknownReceipts()).released, 1);
    const next = await paidRequest(req, async () => {
      if (late === "success while retrying") {
        finish.open();
        await assert.rejects(first, ReceiptBusyError);
        const [waiting] = await sql`SELECT status,attempts,response FROM receipts WHERE service=${req.service}`;
        assert.deepEqual({ ...waiting }, { status: "pending", attempts: 2, response: null });
      }
      return { response: "current", requestId: "new" };
    });
    await completeReceipt(sql, next.receiptId);
  } finally {
    finish.open();
    await Promise.allSettled([first]);
  }
  const [row] = await sql`SELECT status,attempts,response,request_id FROM receipts WHERE service=${req.service}`;
  assert.deepEqual({ ...row }, { status: "completed", attempts: 2, response: "current", request_id: "new" });
  await assert.rejects(first, ReceiptBusyError);
  const attempts = await sql`SELECT status,error,request_id,usage FROM receipt_attempts WHERE service=${req.service} ORDER BY attempt`;
  assert.match(attempts[0]!.error, /自动放行/);
  if (late.startsWith("success")) {
    assert.equal(attempts[0]!.request_id, "old");
    assert.deepEqual(attempts[0]!.usage, usage);
  }
  assert.equal(attempts[1]!.status, "received");
  assert.equal((await sql`SELECT 1 FROM settings WHERE key=${providerStopKey(req.service)}`).length, 0);
  assert.equal((await paidRequest(req, async () => assert.fail("no third request"))).response, "current");
});

// The classification the alert layer already uses: a TPM/RPM throttle may pass; an account, spending or
// access refusal stops new calls, because the same request would be refused again in a minute.
test("an access refusal stops new calls until the cooldown, and a real answer releases the stop", async () => {
  const service = `invariant-stop-${tag()}`;
  let sent = 0;
  const refuse = async () => {
    sent += 1;
    assertAccepted(service, 402, '{"error":{"message":"insufficient balance"}}');
    return { response: null };
  };
  try {
    await assert.rejects(paidRequest({ service, purpose: "invariant_test", identity: "first" }, refuse), ProviderRejectedError);
    assert.equal(sent, 1);
    const [stop] = await sql<{ value: { until: string } }[]>`SELECT value FROM settings WHERE key = ${providerStopKey(service)}`;
    assert.ok(stop, "the refusal records a stop");
    // The attempt keeps the provider's own words, so the refused-provider alert classifies it the same way.
    const [attempt] = await sql<{ error: string }[]>`SELECT error FROM receipt_attempts WHERE service = ${service} ORDER BY id DESC LIMIT 1`;
    assert.match(attempt!.error, /insufficient balance/);

    // The next logical request is stopped before it is sent.
    await assert.rejects(paidRequest({ service, purpose: "invariant_test", identity: "second" }, refuse), BudgetExceededError);
    assert.equal(sent, 1, "no request reaches the provider while the stop holds");

    // A stop, not a verdict: once the cooldown runs out a probe is allowed.
    await sql`UPDATE settings SET value = jsonb_build_object('until', ${new Date(Date.now() - 1000).toISOString()}::text) WHERE key = ${providerStopKey(service)}`;
    const ok = await paidRequest({ service, purpose: "invariant_test", identity: "third" }, async () => { sent += 1; return { response: { ok: true } }; });
    assert.ok(ok.receiptId);
    assert.equal(sent, 2, "calls resume after the cooldown");
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = ${providerStopKey(service)}`).length, 0, "a received answer releases the stop");
  } finally {
    await sql`DELETE FROM receipts WHERE service = ${service}`;
    await sql`DELETE FROM settings WHERE key = ${providerStopKey(service)}`;
  }
});

test("a temporary throttle does not stop the service", async () => {
  const service = `invariant-throttle-${tag()}`;
  let sent = 0;
  try {
    await assert.rejects(paidRequest({ service, purpose: "invariant_test", identity: "throttle" }, async () => {
      sent += 1;
      assertAccepted(service, 429, '{"error":{"code":"rate_limit","message":"Rate limit reached"}}');
      return { response: null };
    }), ProviderRejectedError);
    assert.equal(sent, 1);
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = ${providerStopKey(service)}`).length, 0, "a temporary throttle leaves the service callable");
  } finally {
    await sql`DELETE FROM receipts WHERE service = ${service}`;
  }
});
test("a resource-level 403 (a private account) stops nothing", async () => {
  const service = `invariant-private-${tag()}`;
  try {
    await assert.rejects(paidRequest({ service, purpose: "invariant_test", identity: "private" }, async () => {
      assertAccepted(service, 403, '{"error":{"message":"Forbidden: user privacy settings"}}');
      return { response: null };
    }), ProviderRejectedError);
    assert.equal((await sql`SELECT 1 FROM settings WHERE key = ${providerStopKey(service)}`).length, 0, "one private resource does not stop the service");
  } finally {
    await sql`DELETE FROM receipts WHERE service = ${service}`;
  }
});
