// CARL reader against canned /search answers. No live catalog is contacted.
//   node --test test/carl.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { libFromUrl, plan, page, recordTemplate } from "../readers/carl.mjs";

const LIB = libFromUrl("https://handleyregional.tlcdelivers.com/#/search/ls?view=list");
test("record links use ?section=, which old and new versions both open", () => {
  assert.equal(recordTemplate(libFromUrl("https://ls2pac.lapl.org/")), "https://ls2pac.lapl.org/?section=resource&resourceid={id}&pageIndex=0&pageSize=10");
});
const res = (id, format, shortTitle, year = "2020") => ({ id, rtype: 1, format, shortTitle, publicationDate: { publicationDate: year }, holdingsInformations: [{ onshelf: true }] });
// recorded from Handley's "video game" search (first hits, trimmed)
const VIDEO_GAME = [
  res(1, "Software", "1-2-Switch [Nintendo Switch electronic game (chip)].", "2017"),
  res(2, "Book", "1:35 A.M."),
  res(3, "DVD", "101 Dalmatians II : Patch's London adventure [electronic resource]"),
  res(4, "Software", "Animal crossing : new horizons [Nintendo Switch electronic game (chip)].", "2020"),
  res(5, "Software", "Halo infinite [Xbox Series X electronic game (disc)].", "2021"),
  res(6, "Software", "Typing tutor [computer program]."),
  res(7, "Book", "25 Scratch 3 games for kids : a playful guide to coding"),
];
function ctxFor() {
  const calls = [];
  return {
    calls, log() {},
    async fetch(url, init) {
      const q = JSON.parse(init.body);
      calls.push(q.searchTerm);
      const body = q.searchTerm === "video game" ? { totalHits: 1771, resources: VIDEO_GAME } : { totalHits: 2, resources: [res(10, "DVD", "Heat"), res(11, "Blu-Ray", "Dune")] };
      return { ok: true, status: 200, async text() { return JSON.stringify(body); } };
    },
  };
}

test("Handley: games filed as 'Software' are found by their [... electronic game] title note", async () => {
  const ctx = ctxFor();
  const tasks = await plan(LIB, ctx);
  assert.deepEqual(tasks.map((t) => [t.f, t.q]), [["d", "dvd"], ["g", "video game"]]);
  const rows = await page(LIB, tasks[1], 1, ctx);
  assert.deepEqual(rows.map((r) => [r.id, r.f, r.title, r.plat]), [
    ["1", "g", "1-2-Switch", "Nintendo Switch electronic game (chip)"],
    ["4", "g", "Animal crossing : new horizons", "Nintendo Switch electronic game (chip)"],
    ["5", "g", "Halo infinite", "Xbox Series X electronic game (disc)"],
  ]);
});

test("discs keep their own format, and software without a game note is not a game", async () => {
  const ctx = ctxFor();
  const tasks = await plan(LIB, ctx);
  const rows = await page(LIB, tasks[0], 1, ctx);
  assert.deepEqual(rows.map((r) => [r.id, r.f]), [["10", "d"], ["11", "b"]]);
  const g = await page(LIB, tasks[1], 1, ctx);
  assert.ok(!g.some((r) => r.id === "6" || r.id === "3"));
});

test("Blu-rays that a search for dvd doesn't find are read from their own list; a catalog that finds them isn't asked twice (#19)", async () => {
  const run = async (hits) => {
    const asked = [];
    const ctx = { log() {}, async fetch(url, init) { const b = JSON.parse(init.body); asked.push(b.searchTerm); const res = b.searchTerm.startsWith("blu-ray") ? [{ id: 1, rtype: 1, shortTitle: "Dune", format: "Blu-Ray" }, { id: 2, rtype: 1, shortTitle: "Dune", format: "DVD" }, { id: 3, rtype: 1, shortTitle: "Dune", format: "Book" }] : [];
      return { ok: true, status: 200, async text() { return JSON.stringify({ totalHits: hits[b.searchTerm] || 0, resources: res }); } }; } };
    const lib = libFromUrl("https://ls2pac.lapl.org/"), p = await plan(lib, ctx);
    return { p, asked, lib, ctx };
  };
  const la = await run({ dvd: 42544, "blu-ray": 196, "blu-ray dvd": 41 });
  const b = la.p.find((t) => t.f === "b");
  assert.equal(b.pages, 4);
  assert.deepEqual((await page(la.lib, b, 1, la.ctx)).map((r) => [r.id, r.f]), [["1", "b"]]);
  const lo = await run({ dvd: 19625, "blu-ray": 2100, "blu-ray dvd": 2100 });
  assert.equal(lo.p.some((t) => t.f === "b"), false);
});

test("discs filed as just \"Video Recording\" are told apart by their shelf (New Braunfels)", async () => {
  const rec = (id, shortTitle, extent, ...shelves) => ({ id, rtype: 1, format: "Video Recording", shortTitle, extent, publicationDate: { publicationDate: "2023" },
    holdingsInformations: shelves.map(([collectionName, shelfLocation]) => ({ collectionName, shelfLocation, hideFromPublic: false })) });
  const resources = [
    rec(1, "Blue bloods. Season 13", "6 videodiscs (902 minutes)", ["DVD SERIES", "DVD SER BLU S13"]),
    rec(2, "Boardwalk empire. Season 5", "3 videodiscs", ["BLU-RAY SERIES", "BLU SER BOA S5"]),
    rec(3, "Bohemian Rhapsody", "1 videodisc", ["DVD", "DVD BOH"], ["DVD", "DVD BOH"], ["BLU-RAY", "BLU BOH"]),
    rec(4, "An old tape", "1 videocassette (VHS)", ["VIDEO", "V OLD"]),
    rec(5, "The hating game [dvd videorecording]", "", ["", "PN1997"]),
    rec(6, "Bombshell", "1 Blu-ray disc (75 minutes)", ["FILM", "F BOM"]),
    rec(7, "Lecture", "1 online resource", ["WEB", ""]),
  ];
  const ctx = { log() {}, async fetch() { return { ok: true, status: 200, async text() { return JSON.stringify({ totalHits: 7, resources }); } }; } };
  const rows = await page(libFromUrl("https://nbpl.tlcdelivers.com/"), { f: "d", q: "dvd" }, 1, ctx);
  assert.deepEqual(rows.map((r) => [r.id, r.f]), [["1", "d"], ["2", "b"], ["3", "d"], ["5", "d"], ["6", "b"]]);
});
