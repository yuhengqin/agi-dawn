// Shared setup for the invariant tests (node --test tests/). They write rows, so they refuse to run
// unless DATABASE_URL names a throwaway database ending in _test or _ci.
// Secrets are test values set here, never real credentials; paid providers are pointed at local stubs
// by the tests that need them, and the push valves stay off. npm test gives each database test file its own copy of
// the database (databases.ts).
import http from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

const database = new URL(process.env.DATABASE_URL ?? "postgres://unset/unset").pathname.slice(1);
if (!/_(test|ci)$/.test(database)) {
  throw new Error(`Invariant tests write rows: point DATABASE_URL at a throwaway database named *_test or *_ci (got "${database}")`);
}
// The runner can remove leftovers from a test file that exits without running its cleanup.
const scratchPrefix = (runner: number) => `agidawn-test-${runner}-`;
export function cleanTestDirectories() {
  for (const entry of readdirSync(tmpdir(), { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith(scratchPrefix(process.pid))) {
      rmSync(path.join(tmpdir(), entry.name), { recursive: true, force: true });
    }
  }
}

// Worker threads already inherit their test file's isolated database, data directory and stubs.
if (isMainThread) {
  // Include the template's commented optional assignments as well as its defaults.
  const template = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  const testInputs = new Set(["DATABASE_URL", "DATABASE_POOL_MAX", "CURL_CFFI_PYTHON"]);
  for (const [, name] of template.matchAll(/^#?\s*([A-Za-z_]\w*)=/gm)) {
    if (!testInputs.has(name!)) delete process.env[name!];
  }
  for (const name of Object.keys(process.env)) {
    if (/^(?:(?:http|https|all|no)_proxy|node_use_env_proxy)$/i.test(name)) delete process.env[name];
  }
  // Compose supplies these listener settings separately from the environment file.
  for (const name of ["API_HOST", "API_PORT", "WEB_HOST", "WEB_PORT"]) delete process.env[name];
  Object.assign(process.env, {
    NODE_ENV: "test",
    AGIDawn_CREDENTIALS_DIR: "/nonexistent-test-credentials",
    SESSION_SECRET: "test-session-secret-0123456789",
    MODEL_CALLS_ENABLED: "false", FEISHU_INTERNAL_ENABLED: "false",
    INDEXNOW_SUBMIT_ENABLED: "false", COLLECT_ENABLED: "false", LOG_LEVEL: "error",
  });
  if (process.env.NODE_TEST_CONTEXT) {
    const scratch = mkdtempSync(path.join(tmpdir(), scratchPrefix(process.ppid)));
    for (const dir of ["data", "tmp"]) mkdirSync(path.join(scratch, dir));
    process.env.AGIDawn_DATA_DIR = path.join(scratch, "data");
    process.env.TMPDIR = path.join(scratch, "tmp");
    process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
  }
}

/** Close the connection after receiving the full request, without sending a response. */
export const disconnect = Symbol('disconnect');

/**
 * A local HTTP stub standing in for a paid provider; `answer` builds every response from the request
 * (it may wait, to hold a request open while a test changes something).
 */
export async function stub(answer: (hit: number, req: { url: string; body: string }) => unknown) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      hits += 1;
      const out = await answer(hits, { url: req.url ?? "/", body: Buffer.concat(chunks).toString("utf8") });
      if (out === disconnect) { res.destroy(); return; }
      const reply = out instanceof Reply ? out : { status: 200, json: out };
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, hits: () => hits, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}


/** A stub answer with its own status (e.g. a provider's 503); anything else is a 200 JSON body. */
export class Reply {
  readonly status: number;
  readonly json: unknown;
  constructor(status: number, json: unknown) {
    this.status = status;
    this.json = json;
  }
}

/** A promise with its resolve function, to hold a stub's answer until a test releases it. */
export function gate<T = void>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (open = resolve));
  return { promise, open };
}

/** A short unique tag for the rows a test creates. */
export const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
