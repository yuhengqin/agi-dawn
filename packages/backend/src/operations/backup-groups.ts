import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const databaseStem = (database: string) => database.toLowerCase().replace(/[^a-z0-9]+/g, "-");

export function backupGroupNames(database: string, stamp: string) {
  const stem = databaseStem(database);
  return { manifest: `${stem}-group-${stamp}.json`, dump: `${stem}-${stamp}.dump`, files: `${stem}-files-${stamp}.tar.gz` };
}

const manifestSchema = z.object({
  formatVersion: z.literal(1), complete: z.literal(true),
  database: z.string(), at: z.iso.datetime(), target: z.enum(["object-store", "local-only"]),
  artifacts: z.array(z.object({ file: z.string(), bytes: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/) })).length(2),
});
export type BackupManifest = z.infer<typeof manifestSchema>;

function missingFile(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null;
  throw error;
}

async function intactPair(dir: string, names: ReturnType<typeof backupGroupNames>, record: BackupManifest) {
  for (const file of [names.dump, names.files]) {
    const artifact = record.artifacts.find(a => a.file === file);
    if (!artifact) return false;
    const info = await lstat(path.join(dir, file)).catch(missingFile);
    if (!info?.isFile() || info.size !== artifact.bytes) return false;
  }
  return true;
}

/** Read only atomically published groups belonging to this database in a shared backup directory. */
export async function localBackupGroups(dir: string, database: string) {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const prefix = databaseStem(database) + "-group-";
  const groups = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith(".json")) continue;
    const handle = await open(path.join(dir, entry.name)).catch(missingFile);
    if (!handle) continue;
    try {
      const bytes = await handle.readFile("utf8");
      let raw: unknown;
      try {
        raw = JSON.parse(bytes);
      } catch {
        process.emitWarning(`Ignoring unreadable backup manifest ${entry.name}`);
        continue;
      }
      if (!raw || typeof raw !== "object" || !("database" in raw) || raw.database !== database) continue;
      const record = manifestSchema.safeParse(raw);
      const names = backupGroupNames(database, entry.name.slice(prefix.length, -".json".length));
      if (!record.success || !await intactPair(dir, names, record.data)) {
        process.emitWarning(`Ignoring incomplete backup group ${entry.name}`);
        continue;
      }
      groups.push({ ...names, at: record.data.at, target: record.data.target, mtime: (await handle.stat()).mtimeMs });
    } finally {
      await handle.close();
    }
  }
  return groups;
}
