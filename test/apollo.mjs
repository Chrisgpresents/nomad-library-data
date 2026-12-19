// Apollo (Biblionix) reader against canned catalog answers (shapes recorded from killeen, brownsville, rowlett,
// rosenberg and pflugerville .biblionix.com, 12.2.26). No live catalog is contacted.
//   node --test test/apollo.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { libFromUrl, plan, page, recordTemplate, libraryName } from "../readers/apollo.mjs";

const HTML = `<!DOCTYPE html><html><head><title>Catalog — Test Public Library</title></head><body>
<select id="advanced_type_mattype_1" data-advanced_type="mattype" class="non_display"> <option value="42932763">123 — VG — Video Games</option> <option value="42988739">125 — VGC — Video Game Controller</option> <option value="42808960">2 — AV, Adult &amp; YA</option> </select>
<select id="advanced_type_medium_1" data-advanced_type="medium" class="non_display"> <option value="NONE">Book</option> <option value="100">DVD videorecording</option> <option value="200">Blu-ray videorecording</option> <option value="300">PS5 video games</option> <option value="400">game</option> <option value="500">CD audiobook</option> <option value="600">DVD-Audio book</option> <option value="700">Video Game Controller</option> <option value="800">Kanopy</option> <option value="rda:vd">Videodisc</option> </select>
<script type="text/x-handlebars-template" id="image_url_template">  <a href="https://test-images.biblionix.com/covers{{#if fromCatalog}}/catalog{{/if}}/{{biblio}}.jpg"></a>  </script>
<script>function ApolloCatalog(){}</script></body></html>`;

// one <s> row: a = attributes, copies = [[branch, in]], total copies
const s = (a, copies = [[1, 1]]) => {
  const at = { o: "0", oi: "1", s: "", c: "", k: "is_adults", t: "", a: "", l: "", sl: "Media", m: "DVD videorecording", mr: "100", ms: "", la: "eng", d: "2020-01-01", cp: "2020", mt: "42808960", mt2: "", e: "", u: "", ...a };
  const total = copies.reduce((n, [, i, t = 1]) => n + t, 0);
  return `<s ${Object.entries(at).map(([k, v]) => `${k}="${v}"`).join(" ")}><ol id="0" o="1" t="${total}" b="${at.b}">${copies.map(([br, i, t = 1]) => `<br id="${br}" in="${i}" tot="9" bt="${t}"><hs><h id="9" available="${i ? 1 : 0}" mat_num="1" volume="" slr="1" sl="x" /></hs></br>`).join("")}</ol></s>`;
};
const xml = (cmd, rows) => `<root sort="location" reverse="0" others="0" z3950="0" dumb_z="0" uses_score="0" > <result description="x" matches="${rows.length}" command="${cmd.replace(/&/g, "&amp;")}" filter="" /><null>   </null>${rows.join("")}</root>`;
const ids = (n) => `<root>${Array.from({ length: n }, (_, i) => `<biblio id="${i + 1}"/>`).join("")}</root>`;

const DVD_ROWS = [
  s({ b: "11", t: "Mué\u00advete: Get \u00admov\u00ading", c: "AV-DVD DRAMA MUE", sl: "Media" }, [[1, 0]]),
  s({ b: "11", t: "Mué\u00advete: Get \u00admov\u00ading", c: "J DVD MUE", sl: "Childrens" }, [[1, 1]]),   // 2nd shelf location: same title
  s({ b: "12", l: "The", t: "town: a Warner Bros. Pictures presentation in association with Legendary Pictures", c: "AV-BLURAY ACTION TOW", cp: "2010" }, [[1, 0]]),
  s({ b: "13", t: "Blue chick&#173;en", c: "JVID BLU", cp: "c2015" }),
  s({ b: "14", t: "What&#39;s the furthest place from here? — Volume two, — Safe as houses", c: "AV-DVD SCIFI WHA" }),
  s({ b: "15", t: "Coyote vs Acme", c: "", or: "1" }, []),                         // on order: no copy
  s({ b: "16", t: "Hoopla thing", e: "hoopla", c: "" }),                             // e-resource
];
const GAME_ROWS = [
  s({ b: "21", t: "Clair Obscur: Expedition 33 — PlayStation 5", m: "PS5 video games", mr: "300", c: "AV-VIDEO GAME PS5 CLA" }),
  s({ b: "22", t: "Double 6 basic dominoes", m: "Board Game", mr: "999", c: "Board Game DOU", mt: "42932763" }),   // VG type on a board game
  s({ b: "23", t: "Mario Kart 8 deluxe", m: "", mr: "", c: "VG SWITCH MAR", mt: "42932763" }),                     // game filed only by type
  s({ b: "24", t: "Catan", m: "game", mr: "400", c: "GAME CAT", sl: "Board Games" }),                             // ambiguous medium, no evidence
];

function catalog({ kw = { dvd: 100, "blu-ray": 20 }, sample = [], cells = () => [], html = HTML } = {}) {
  const calls = [], searches = new Map();
  let next = 1000;
  return {
    calls, log() {},
    async fetch(url, init = {}) {
      calls.push({ url, body: init.body || "" });
      const u = new URL(url);
      const ok = (body) => ({ ok: true, status: 200, url, headers: new Headers({ "content-type": "text/xml" }), async text() { return body; } });
      if (u.pathname === "/catalog/") return ok(html);
      if (u.pathname.endsWith("/library_info.xml.pl")) return ok(`<root library_id="1809" name="Killeen Public Library" library_username="killeen"><branch id="1"/></root>`);
      if (u.pathname.endsWith("/search_setup.xml.pl")) { const id = next++; searches.set(id, u.searchParams.get("search")); return ok(`<root search_id="${id}"></root>`); }
      if (u.pathname.endsWith("/perform_search.xml.pl")) {
        const b = JSON.parse(init.body), cmd = searches.get(b.search_id);
        assert.ok(cmd.length <= 250, "command too long: " + cmd);
        if (b.biblios_only) return ok(ids(kw[cmd.replace("keyword:", "")] || 0));
        if (/after:\d{4}-\d\d-\d\d$/.test(cmd)) return ok(xml(cmd, sample));
        return ok(xml(cmd, cells(cmd)));
      }
      throw new Error("unexpected " + url);
    },
  };
}

test("links: any page on <library>.biblionix.com, not biblionix.com itself", () => {
  assert.deepEqual(libFromUrl("https://Killeen.biblionix.com/catalog/?search=x"), { id: "apollo.killeen.biblionix.com", host: "killeen.biblionix.com", base: "https://killeen.biblionix.com" });
  assert.equal(libFromUrl("killeen.biblionix.com").id, "apollo.killeen.biblionix.com");
  assert.equal(libFromUrl("https://siloamsprings.biblionix.com/catalog/?search_biblio=740200830#x").id, "apollo.siloamsprings.biblionix.com");
  for (const bad of ["https://biblionix.com/", "https://www.biblionix.com/catalog/", "https://killeen-images.biblionix.com/covers/1.jpg", "https://catalog.example.org/", "ftp://killeen.biblionix.com/", ""]) assert.equal(libFromUrl(bad), null, bad);
  assert.equal(recordTemplate(libFromUrl("killeen.biblionix.com")), "https://killeen.biblionix.com/catalog/?search_biblio={id}");
});

test("library name from library_info", async () => {
  assert.equal(await libraryName(libFromUrl("killeen.biblionix.com"), catalog()), "Killeen Public Library");
});

test("plan, small library: media sorted by name, junk skipped, one search per format", async () => {
  const ctx = catalog();
  const tasks = await plan(libFromUrl("https://test.biblionix.com/catalog/"), ctx);
  assert.deepEqual(tasks.map((t) => [t.f, t.pages, t.cells]), [
    ["b", 1, ["medium:200"]],
    ["d", 1, ["medium:100"]],
    ["g", 1, ["(medium:300 | (medium:400 | mattype:42932763))"]],
  ]);
  assert.deepEqual(Object.keys(tasks[0].media).sort(), ["100", "200", "300", "400"]);   // audiobook, DVD-Audio book, controller, Kanopy, rda: out
  assert.equal(tasks[0].media["400"][1], 0);                                          // "game": rows decide
  assert.equal(tasks[0].cover, "https://test-images.biblionix.com/covers/{id}.jpg");
  assert.equal(ctx.calls.length, 5);   // page + 2 keyword counts (setup + perform)
});

test("page: one row per title, shelf locations merged, Blu-ray by call number, credits and on-order dropped", async () => {
  const ctx = catalog({ cells: (cmd) => (cmd.includes("medium:100") ? DVD_ROWS : GAME_ROWS) });
  const lib = libFromUrl("test.biblionix.com"), tasks = await plan(lib, ctx), d = tasks.find((t) => t.f === "d");
  const rows = await page(lib, d, 1, ctx);
  assert.deepEqual(rows.map((r) => [r.id, r.f, r.title, r.sub, r.disc, r.avail]), [
    ["11", "d", "Muévete", "Get moving", 2020, 1],
    ["12", "b", "The town", "", 2010, 0],
    ["13", "d", "Blue chicken", "", 2015, 1],
    ["14", "d", "What's the furthest place from here?", "Volume two, Safe as houses", 2020, 1],
  ]);
  assert.equal(rows[0].cover, "https://test-images.biblionix.com/covers/11.jpg");
  assert.deepEqual(await page(lib, d, 1, ctx), rows);           // idempotent
  assert.deepEqual(await page(lib, d, 2, ctx), []);             // past the end
  const perform = ctx.calls.filter((c) => c.url.endsWith("perform_search.xml.pl")).at(-1);
  assert.equal(JSON.parse(perform.body).max_results, 100000);
});

test("page: games by medium or type, board games out, platforms", async () => {
  const ctx = catalog({ cells: () => GAME_ROWS });
  const lib = libFromUrl("test.biblionix.com"), g = (await plan(lib, ctx)).find((t) => t.f === "g");
  const rows = await page(lib, g, 1, ctx);
  assert.deepEqual(rows.map((r) => [r.id, r.f, r.title, r.sub, r.plat]), [
    ["21", "g", "Clair Obscur", "Expedition 33, PlayStation 5", "PS5"],
    ["23", "g", "Mario Kart 8 deluxe", "", "Switch"],
  ]);
});

test("plan, big library: a medium is cut into call-number prefixes that cover every call number", async () => {
  // sample: 300 recent DVDs "AV-DVD <GENRE> ..." and 10 Blu-rays; keyword counts say ~9,000 titles
  const genres = ["ACTION", "COMEDY", "DRAMA", "HORROR", "CLASSIC", "DOCUMENTARY", "FAMILY", "SCIFI", "TEEN", "MUSICAL"];
  const sample = [];
  for (let i = 0; i < 300; i++) sample.push(s({ b: String(1000 + i), t: "T" + i, c: `AV-DVD ${genres[i % 10]} ${String.fromCharCode(65 + (i % 26))}` }));
  for (let i = 0; i < 10; i++) sample.push(s({ b: String(2000 + i), t: "B" + i, m: "Blu-ray videorecording", mr: "200", c: "AV-BLURAY X" }));
  const ctx = catalog({ kw: { dvd: 8000, "blu-ray": 1000 }, sample });
  const tasks = await plan(libFromUrl("test.biblionix.com"), ctx);
  const d = tasks.find((t) => t.f === "d"), b = tasks.find((t) => t.f === "b");
  assert.ok(d.pages > 3 && d.pages === d.cells.length);
  assert.deepEqual(b.cells, ["medium:200"]);   // small: one search
  for (const c of d.cells) { assert.ok(c.length <= 240, c); assert.match(c, /^medium:100 & /); }
  const prefixes = d.cells.flatMap((c) => [...c.matchAll(/call:([^ )|]+)/g)].map((m) => m[1].replace(/_/g, " ")));
  const covered = (call) => prefixes.some((p) => call.toUpperCase().startsWith(p));
  for (const call of ["AV-DVD DRAMA X", "AV-DVD WESTERN Y", "AV-BLURAY Z", "DVD J 613.7", "J DVD MUE", "9 TO 5", "AV-DVD/2", "AV.DVD"]) assert.ok(covered(call), call);
  assert.ok(!prefixes.includes("AV-DVD"), "a prefix that would match the whole medium");
});

test("plan: a big medium without call numbers is a permanent error (one request would pass the 60 s timeout)", async () => {
  const sample = Array.from({ length: 200 }, (_, i) => s({ b: String(i + 1), t: "T" + i, c: "" }));
  const ctx = catalog({ kw: { dvd: 13000, "blu-ray": 900 }, sample });
  await assert.rejects(plan(libFromUrl("test.biblionix.com"), ctx), (e) => e.permanent && /without call numbers/.test(e.message));
});

test("not an Apollo page (moved away): permanent error", async () => {
  const ctx = catalog();
  const f = ctx.fetch;
  ctx.fetch = async (url, init) => (new URL(url).pathname === "/catalog/" ? { ok: true, status: 200, async text() { return "<html>Welcome to our new catalog</html>"; } } : f(url, init));
  await assert.rejects(plan(libFromUrl("test.biblionix.com"), ctx), (e) => e.permanent);
});

test("a library that files its discs by material type only (Edgewood, Brenham)", async () => {
  const html = `<select id="advanced_type_mattype_1"> <option value="501">14 — DVD</option> <option value="502">7 — Juv DVD</option> <option value="503">2 — Audiobook</option> <option value="504">9 — Video Game Controller</option></select>
<select id="advanced_type_medium_1"> <option value="NONE">Book</option> <option value="900">Libby</option> <option value="rda:vd">Videodisc</option></select><script>function ApolloCatalog(){}</script>`;
  const rows = [s({ b: "31", l: "The", t: "Gospel of John", c: "DVD Gos", m: "Videodisc", mr: "rda:vd", mt: "501", cp: "" }), s({ b: "32", t: "Heat", c: "BLU-RAY HEA", m: "", mr: "", mt: "501" }),
    s({ b: "33", t: "Old tape", c: "V OLD", m: "Videocassette", mr: "rda:vf", mt: "501" })];
  const ctx = catalog({ html, cells: () => rows }), lib = libFromUrl("edgewood.biblionix.com"), p = await plan(lib, ctx);
  assert.deepEqual(p.map((t) => [t.f, t.cells]), [["d", ["(mattype:501 | mattype:502)"]]]);
  assert.deepEqual((await page(lib, p[0], 1, ctx)).map((r) => [r.id, r.f, r.title]), [["31", "d", "The Gospel of John"], ["32", "b", "Heat"]]);
  await assert.rejects(plan(libFromUrl("big.biblionix.com"), catalog({ html, kw: { dvd: 9000, "blu-ray": 1 } })), (e) => e.permanent && /too many/.test(e.message));
});
