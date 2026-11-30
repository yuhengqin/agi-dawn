import assert from "node:assert/strict";
import { test } from "node:test";
import { importCycles, runtimeImports, sourceGraph } from "../scripts/source-graph.ts";

test("runtime edges distinguish static imports, re-exports and deferred loading from erased types", () => {
  const edges = runtimeImports("module.tsx", `
    // import "./comment";
    import type { A } from "./types";
    export type { B } from "./types";
    import "./styles.css";
    export { C } from "./public";
    export * from "./all";
    import { type D, run } from "./mixed";
    const Page = () => <button onClick={() => import("./page")} />;
  `);
  assert.deepEqual(edges, [
    { specifier: "./styles.css", lazy: false }, { specifier: "./public", lazy: false },
    { specifier: "./all", lazy: false }, { specifier: "./mixed", lazy: false },
    { specifier: "./page", lazy: true },
  ]);
});

test("first-party runtime imports, including lazy imports, have no cycles", () => {
  assert.deepEqual(importCycles(sourceGraph()), []);
});

test("a lazy template literal and an eager Vite glob can close a runtime cycle", () => {
  const fromA = runtimeImports("scripts/example.ts", 'void import(`./source-graph.ts`);');
  const fromB = runtimeImports("scripts/importer.ts", 'import.meta.glob("./migrate.ts", { eager: true });');
  assert.deepEqual(fromA, [{ specifier: "./source-graph.ts", lazy: true }]);
  assert.deepEqual(fromB, [{ specifier: "./migrate.ts", lazy: false }]);
  assert.deepEqual(importCycles(new Map([
    ["a", fromA.map(edge => ({ ...edge, target: "b" }))],
    ["b", fromB.map(edge => ({ ...edge, target: "a" }))],
  ])), [["a", "b", "a"]]);
});
