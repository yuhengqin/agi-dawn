// Attribute one legacy reply after verifying the last paid attempt. Billing is a separate decision.
import { parseArgs } from "node:util";
import { closeDb, sql } from "@agidawn/backend/db";
import { confirmMpReceipt } from "@agidawn/backend/providers/receipts";

const {values} = parseArgs({options:{
  database:{type:"string"}, receipt:{type:"string"}, attempts:{type:"string"}, article:{type:"string"}, reason:{type:"string"},
}});
const receiptId = Number(values.receipt), attempts = Number(values.attempts);
if (!values.database || !Number.isSafeInteger(receiptId) || receiptId < 1 || !Number.isSafeInteger(attempts) ||
    attempts < 2 || !values.article || !values.reason?.trim()) {
  throw new Error("usage: node scripts/confirm-mp-receipt.ts --database <name> --receipt <id> --attempts <count> --article <id> --reason <verification>");
}
try {
  if (!process.env.DATABASE_URL) throw new Error("请明确指定 DATABASE_URL");
  const [db] = await sql`SELECT current_database() AS name`;
  if (values.database !== db!.name) throw new Error("数据库名称不匹配");
  console.log(await confirmMpReceipt({receiptId, attempts, articleId:values.article, reason:values.reason}));
} finally {
  await closeDb();
}
