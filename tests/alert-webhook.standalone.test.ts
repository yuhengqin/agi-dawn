import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { sendAlert } from "@agidawn/backend/notify/feishu";

test("并发告警在定时器晚醒和发送失败后仍按实际发出时间限流", async (t) => {
  const url = "https://open.feishu.cn/open-apis/bot/v2/hook/fixture";
  process.env.FEISHU_INTERNAL_ENABLED = "true";
  process.env.FEISHU_ALERT_WEBHOOK_URL = url;
  t.after(() => {
    process.env.FEISHU_INTERNAL_ENABLED = "false";
    delete process.env.FEISHU_ALERT_WEBHOOK_URL;
  });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  t.mock.method(performance, "now", () => Date.now());
  const starts: number[] = [];
  const firstReply = Promise.withResolvers<Response>();
  t.mock.method(globalThis, "fetch", async (input: string) => {
    assert.equal(input, url);
    starts.push(performance.now());
    if (starts.length === 1) return firstReply.promise;
    if (starts.length === 2) throw new Error("模拟网络中断");
    return Response.json({ code: 0 });
  });

  const first = sendAlert("第一条", []);
  const failed = assert.rejects(sendAlert("第二条", []), /模拟网络中断/);
  const third = sendAlert("第三条", []);
  await setImmediate();
  assert.deepEqual(starts, [0]);
  // 第一条还在等待响应。事件循环停顿超过两个间隔，恢复时只能再放行一条。
  t.mock.timers.tick(1250);
  await setImmediate();
  assert.deepEqual(starts, [0, 1250]);
  t.mock.timers.tick(599);
  await setImmediate();
  assert.deepEqual(starts, [0, 1250]);
  t.mock.timers.tick(1);
  await Promise.all([failed, third]);
  assert.deepEqual(starts, [0, 1250, 1850]);
  firstReply.resolve(Response.json({ code: 0 }));
  assert.equal(await first, "sent");
});
