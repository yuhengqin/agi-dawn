// Every database test file runs on its own copy of the database, so the files run in parallel
// without sharing rows, paid-service budgets or an order (package.json). DATABASE_URL names the
// template, a throwaway database ending in _test or _ci (setup.ts refuses anything else); it is
// created if missing. As the runner's global setup this module brings the template up to date
// (migrations) and removes the copies and scratch folders of the run; as a preload in each
// file's process it copies the template. Shared setup supplies the data and temporary folders.
// *.standalone.test.ts need no database copy; npm run test:standalone runs them without a database.
import { cleanTestDirectories } from "./setup.ts";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";
import postgres from "postgres";

const template = new URL(process.env.DATABASE_URL!);
const name = decodeURIComponent(template.pathname.slice(1));
const suffix = name.slice(name.lastIndexOf("_") + 1);
const copyPattern = `^${name.replace(/\W/g, "\\$&")}_f[0-9]+_${suffix}$`;

function urlOf(database: string) {
  const url = new URL(template);
  url.pathname = `/${database}`;
  return url.toString();
}

async function onServer(fn: (db: postgres.Sql) => Promise<unknown>) {
  const db = postgres(urlOf("postgres"), { max: 1, onnotice: () => {} });
  try {
    await fn(db);
  } finally {
    await db.end();
  }
}

const dropCopies = () =>
  onServer(async (db) => {
    for (const { datname } of await db<{ datname: string }[]>`SELECT datname FROM pg_database WHERE datname ~ ${copyPattern}`) {
      await db`DROP DATABASE IF EXISTS ${db(datname)} WITH (FORCE)`;
    }
  });

export async function globalSetup() {
  await onServer(async (db) => {
    if ((await db`SELECT 1 FROM pg_database WHERE datname = ${name}`).length === 0) await db`CREATE DATABASE ${db(name)}`;
  });
  execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/migrate.ts", import.meta.url))], { stdio: ["ignore", "ignore", "inherit"] });
  execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/seed-topics.ts", import.meta.url))], { stdio: ["ignore", "ignore", "inherit"] });
  await dropCopies(); // left by an interrupted run
}

export async function globalTeardown() {
  await dropCopies();
  cleanTestDirectories();
}

// Worker threads a file starts inherit the preload and its copy.
if (process.env.NODE_TEST_CONTEXT && isMainThread) {
  if (process.argv[1]?.endsWith(".standalone.test.ts")) {
    await import("./standalone.ts");
  } else {
    const copy = `${name}_f${process.pid}_${suffix}`;
    await onServer((db) => db`CREATE DATABASE ${db(copy)} TEMPLATE ${db(name)}`);
    process.env.DATABASE_URL = urlOf(copy);
  }
}
