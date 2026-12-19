// Vega reader against canned answers. No live catalog is contacted.
//   node --test test/vega.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { libFromUrl, plan, page } from "../readers/vega.mjs";
const LIB = libFromUrl("https://x.na2.iiivega.com/");
const ctx = { log() {}, async fetch(url, init = {}) {
  if (/material-types/.test(url)) return Response.json([{ code: "g", description: "DVD" }, { code: "sw", description: "Nintendo Switch Game" }, { code: "v", description: "Video Game" }, { code: "bg", description: "Board game" }, { code: "a", description: "Book" }]);
  const b = JSON.parse(init.body), game = b.materialTypeIds.includes("sw");
  return Response.json({ totalResults: 2, data: b.pageSize === 1 ? [] : [{ id: "1", title: game ? "Dinkum" : "Heat", materialTabs: [{ materialTypes: [game ? "sw" : "g"], availability: { status: { general: "Available" } } }] }] });
} };
test("a library's own type name says which console a game is for (nomad-library #78)", async () => {
  const p = await plan(LIB, ctx), g = p.find((t) => t.f === "g");
  assert.deepEqual(g.codes, ["sw", "v"]);
  const [r] = await page(LIB, g, 1, ctx);
  assert.match(r.plat, /nintendo switch/);
  assert.equal((await page(LIB, p.find((t) => t.f === "d"), 1, ctx))[0].plat, "");
});
