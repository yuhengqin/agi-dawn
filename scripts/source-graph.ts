// Runtime imports in first-party code. Each path is relative to the checkout, including workspace packages.
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync, Visitor } from "rolldown/utils";

const root = path.resolve(import.meta.dirname, "..");
export interface ImportEdge { specifier: string; lazy: boolean; target?: string }
export type SourceGraph = Map<string, ImportEdge[]>;

export function sourceImports(file: string, source: string, mode: "runtime" | "all" = "runtime"): ImportEdge[] {
  const edges: ImportEdge[] = [];
  const parsed = parseSync(file, source);
  if (parsed.errors.length) throw new Error(`${file}: ${parsed.errors[0]!.message}`);
  new Visitor({
    ImportDeclaration(node) {
      if (mode === "all" || node.importKind !== "type") edges.push({ specifier: node.source.value, lazy: false });
    },
    ExportNamedDeclaration(node) {
      if (node.source && (mode === "all" || node.exportKind !== "type")) edges.push({ specifier: node.source.value, lazy: false });
    },
    ExportAllDeclaration(node) {
      if (mode === "all" || node.exportKind !== "type") edges.push({ specifier: node.source.value, lazy: false });
    },
    TSImportType(node) {
      if (mode === "all") edges.push({ specifier: node.source.value, lazy: false });
    },
    ImportExpression(node) {
      const source = node.source;
      if (source.type === "Literal" && typeof source.value === "string") {
        edges.push({ specifier: source.value, lazy: true });
      } else if (source.type === "TemplateLiteral" && source.expressions.length === 0) {
        edges.push({ specifier: source.quasis[0]!.value.cooked!, lazy: true });
      } else if (mode === "all") {
        // A computed target has no resolved graph edge. Its known prefix can still cross a layer.
        let first: typeof node.source = source;
        while (first.type === "BinaryExpression" && first.operator === "+") first = first.left;
        const prefix = first.type === "Literal" && typeof first.value === "string" ? first.value
          : first.type === "TemplateLiteral" ? first.quasis[0]?.value.cooked : null;
        if (prefix) edges.push({ specifier: prefix + "…", lazy: true });
      }
    },
    CallExpression(node) {
      const callee = node.callee;
      if (callee.type !== "MemberExpression" || callee.object.type !== "MetaProperty"
        || callee.object.meta.name !== "import" || callee.property.type !== "Identifier" || callee.property.name !== "glob") return;
      const [pattern, options] = node.arguments;
      if (pattern?.type !== "Literal" || typeof pattern.value !== "string" || !pattern.value.startsWith(".")) return;
      const eager = options?.type === "ObjectExpression" && options.properties.some(p => p.type === "Property"
        && p.key.type === "Identifier" && p.key.name === "eager" && p.value.type === "Literal" && p.value.value === true);
      for (const match of globSync(pattern.value, { cwd: path.resolve(root, path.dirname(file)) })) {
        const relative = match.split(path.sep).join("/");
        edges.push({ specifier: relative.startsWith(".") ? relative : "./" + relative, lazy: !eager });
      }
    },
  }).visit(parsed.program);
  return edges;
}

function targetOf(file: string, specifier: string): string | undefined {
  const name = specifier.split("?")[0]!;
  let base: string;
  if (name.startsWith(".")) base = path.resolve(root, path.dirname(file), name);
  else if (name.startsWith("@agidawn/")) base = fileURLToPath(import.meta.resolve(name));
  else return undefined;
  // The web alias accepts both .ts and .tsx under app/. Its Node export pattern uses .ts.
  if (!existsSync(base) && name.startsWith("@agidawn/web/") && base.endsWith(".ts")) base = base.slice(0, -3);
  for (const candidate of [base, base + ".ts", base + ".tsx", path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (path.extname(candidate) && existsSync(candidate)) {
      return path.relative(root, realpathSync(candidate)).split(path.sep).join("/");
    }
  }
  throw new Error(`${file}: cannot resolve ${specifier}`);
}

export function sourceGraph(): SourceGraph {
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--",
    "apps", "packages", "modules", "site", "industry", "scripts"], { cwd: root, encoding: "utf8" }).split("\0");
  const graph: SourceGraph = new Map();
  for (const file of files) {
    if (!/\.(?:tsx?|m?js)$/.test(file) || /\/tests\/|\.d\.m?ts$/.test(file) || !existsSync(path.join(root, file))) continue;
    const edges = sourceImports(file, readFileSync(path.join(root, file), "utf8"));
    for (const edge of edges) edge.target = targetOf(file, edge.specifier);
    graph.set(file, edges);
  }
  return graph;
}

// The recursion stack gives the actual import chain responsible for a cycle.
export function importCycles(graph: SourceGraph): string[][] {
  const visited = new Set<string>();
  const stack = new Set<string>();
  const cycles: string[][] = [];
  function visit(file: string) {
    if (stack.has(file)) {
      const chain = [...stack];
      cycles.push([...chain.slice(chain.indexOf(file)), file]);
      return;
    }
    if (visited.has(file)) return;
    visited.add(file);
    stack.add(file);
    for (const { target } of graph.get(file) ?? []) if (target) visit(target);
    stack.delete(file);
  }
  for (const file of graph.keys()) visit(file);
  return cycles;
}

if (import.meta.main) console.log(JSON.stringify(Object.fromEntries(sourceGraph()), null, 2));
