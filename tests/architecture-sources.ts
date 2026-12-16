import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

/**
 * The source files under a folder, each named by its path from the repository root with "/" between the
 * parts on every system (path.relative gives backslashes on Windows): the rules compare and join these
 * names as POSIX paths.
 */
export function sources(dir: string, kind = /\.tsx?$/): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !kind.test(entry.name)) continue;
    const full = path.join(entry.parentPath, entry.name);
    const file = path.relative(ROOT, full).split(path.sep).join("/");
    if (/\/(node_modules|build|\.react-router)\//.test(file)) continue;
    out.push({ file, text: readFileSync(full, "utf8") });
  }
  return out;
}

/** The site's modules (modules/<name>/), their tests and local tools left out. */
export const modules = (kind?: RegExp) => (existsSync(path.join(ROOT, "modules")) ? sources("modules", kind).filter(({ file }) => !/\/(tests|scripts)\//.test(file)) : []);
