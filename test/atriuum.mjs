// Atriuum reader against canned answers (shapes recorded from mylpl, rogersplar, narls and brookline .booksys.net,
// 12.2.26). No live catalog is contacted.
//   node --test test/atriuum.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { libFromUrl, plan, page, recordTemplate, libraryName, kindOf } from "../readers/atriuum.mjs";

const ROOT_ONE = `<table id="LibraryTable"><tr><td>Lincoln Parish Library</td><td>&nbsp;</td>
  <td valign="top"><a id="opacdisplaylink0" href="/opac/lpl/index.html">Display</a></td>
  <td valign="top"><a id="librarylogonlink0" href="/libs/lpl/LogOn.html">Log On</a></td></tr></table>`;
const ROOT_MANY = `<table id="LibraryTable"><tr><td>Corning Public Library</td><td></td><td><a href="/opac/corning/index.html">Display</a></td></tr>
  <tr><td>Greene County Library</td><td></td><td><a href="/opac/greene/index.html">Display</a></td></tr></table>`;
const TYPES = [["104", "Audio CD Book"], ["114", "Blu-Ray"], ["1", "Book"], ["102", "DVD"], ["115", "Microfilm"], ["119", "Video"],
  ["109", "Video Game"], ["120", "Board Games"], ["14", "Audiobook/dvd"], ["21", "PS4 Game"], ["124", "Videocassette"]];
const jacket = (url) => url ? { is_generic: false, small: url, medium: url, large: url } : { is_generic: true, medium: "https://x.booksys.net:443/images/dustJackets/Purple.png" };
const bib = (id, mt, title, ext, extra = {}) => ({
  basic: { id, origin: "catalog", title, author: "", material_type: { code: mt, value: TYPES.find((t) => t[0] === mt)[1] }, dust_jacket: jacket(extra.cover) },
  extended_title: ext, aacr2_physical_description: extra.phys || " 1 videodisc (120 min.) : sd., col. ; 4 3/4 in.",
  aacr2_publisher: extra.pub || "", publication_date: extra.pd || "", copyright_date: extra.cd ?? "2013.",
  availability: { available_copies: extra.avail ?? 1, copies: 2 }, sublocations: [{ readable: extra.shelf || "Adult - DVD Shelves" }], call_numbers: [extra.call || "DVD"],
});
const BIBS = {
  b: [bib("77873", "114", "2 guns (Blu-ray)", "2 guns (Blu-ray) [videorecording] / directed by Baltasar Kormákur.", { cover: "https://syndetics.com/index.aspx?isbn=025192167782/MC.GIF&client=x&type=unbound" })],
  d: [
    bib("32870", "102", " Lost Louisiana :  All the small places", "Lost Louisiana [videorecording] : All the small places / hosted by Jeff Duhe.", { cd: "2003.", avail: 0 }),
    bib("101", "102", "Andor.", "Andor. The complete first season / created by Tony Gilroy.", { cd: "c2023." }),
    bib("102", "119", "Castaways", "Castaways [videorecording] / Jeff Duhe.", { phys: " 1 videocassette (41 min.) : sd., col. ; 1/2 in." }),
    bib("103", "102", "John Carter :  Blu ray", "John Carter [videorecording] : Blu ray / Disney.", { phys: "1 Blu-ray disc (132 min.)", cd: "", pub: "Burbank : Disney, [2012]" }),
    bib("104", "102", "Y tu mamÃ¡ tambiÃ©n", "Y tu mamÃ¡ tambiÃ©n / Alfonso CuarÃ³n.", { cd: "" }),
  ],
  g: [
    bib("269198", "109", "007 First light", "007 First light [electronic resource] / IO Interactive.", { phys: "1 computer disc ; 4 3/4 in.", shelf: "Video Games - PS5", cd: "2026" }),
    bib("300", "21", "Madden NFL 25", "Madden NFL 25 / EA Sports.", { phys: "1 computer disc" }),
  ],
};
const fmtOf = (codes) => codes.includes("114") ? "b" : codes.includes("102") ? "d" : "g";

function ctxFor({ root = ROOT_ONE } = {}) {
  const calls = [];
  const res = (status, body, type = "application/json") => ({ ok: status < 400, status, url: "", headers: new Headers({ "content-type": type }),
    async text() { return typeof body === "string" ? body : JSON.stringify(body); } });
  return {
    calls, log() {},
    async fetch(url, init = {}) {
      const u = new URL(url), body = init.body ? JSON.parse(init.body) : null;
      calls.push({ path: u.pathname, method: init.method || "GET", body });
      if (u.pathname === "/") return res(200, root, "text/html");
      const m = u.pathname.match(/^\/api\/v3\/([^/]+)\/(.*)$/);
      if (!m || !["lpl", "greene"].includes(m[1])) return res(404, "<html>Not Found</html>", "text/html");
      if (m[2] === "library_name") return res(200, { library_name: m[1] === "lpl" ? "Lincoln Parish Library" : "Greene County Library" });
      if (m[2] === "item_types/material_types") return res(200, { default_code: "1", material_types: TYPES.map(([code, value]) => ({ code, value, type: "Book" })) });
      if (m[2] === "searches") {
        const all = BIBS[fmtOf(body.material_types)];
        return res(200, { total: all.length * 1000 - 1, display: "Material Type equals", bibs: all.slice(body.offset ? all.length : 0).slice(0, body.limit) });
      }
      return res(404, "", "text/html");
    },
  };
}

test("links: host id for the host, _code when the link names one library, null for booksys.net itself", () => {
  assert.equal(libFromUrl("https://mylpl.booksys.net/").id, "atriuum.mylpl.booksys.net");
  assert.equal(libFromUrl("mylpl.booksys.net").id, "atriuum.mylpl.booksys.net");
  assert.equal(libFromUrl("https://MyLPL.booksys.net/opac/lpl/index.html#/details/32870").id, "atriuum.mylpl.booksys.net_lpl");
  assert.equal(libFromUrl("https://narls.booksys.net/opac/greene/index.html?mode=mobile").id, "atriuum.narls.booksys.net_greene");
  assert.equal(libFromUrl("https://sumnercountypl.booksys.net/libs/hpl/LogOn.html").id, "atriuum.sumnercountypl.booksys.net_hpl");
  assert.equal(libFromUrl("https://sumnercountypl.booksys.net/opac/gpl/FullDisp?itemID=5").id, "atriuum.sumnercountypl.booksys.net_gpl");
  assert.equal(libFromUrl("https://booksys.net/"), null);
  assert.equal(libFromUrl("https://www.booksys.net/opac/x/"), null);
  assert.equal(libFromUrl("not a link"), null);
  assert.equal(recordTemplate(libFromUrl("https://narls.booksys.net/opac/greene/")), "https://narls.booksys.net/opac/greene/#/details/{id}");
});

test("material type names: DVD, Blu-ray and game types kept, tapes, audio, board games and microfilm skipped", () => {
  const got = Object.fromEntries(TYPES.map(([, n]) => [n, kindOf(n)]));
  assert.deepEqual(got, { "Audio CD Book": "", "Blu-Ray": "b", Book: "", DVD: "d", Microfilm: "", Video: "d", "Video Game": "g",
    "Board Games": "", "Audiobook/dvd": "", "PS4 Game": "g", Videocassette: "" });
  for (const n of ["Bluray DVD", "Blu-ray DVD", "Blu Ray"]) assert.equal(kindOf(n), "b");
  for (const n of ["Video Recording", "Juv Videos", "DVD Series", "Non-Fiction DVD"]) assert.equal(kindOf(n), "d");
  for (const n of ["X-Box Series X Game", "XBox One Game", "Video Games"]) assert.equal(kindOf(n), "g");
});

test("plan: code found on the host root, one search per format with all its types, page counts from the total", async () => {
  const ctx = ctxFor(), lib = libFromUrl("https://mylpl.booksys.net/");
  const tasks = await plan(lib, ctx);
  assert.deepEqual(tasks.map((t) => [t.f, t.mt, t.count, t.pages, t.code]),
    [["b", ["114"], 999, 1, "lpl"], ["d", ["102", "119"], 4999, 5, "lpl"], ["g", ["109", "21"], 1999, 2, "lpl"]]);
  assert.equal(tasks[2].plat["21"], "PS4");
  const s = ctx.calls.find((c) => c.path.endsWith("/searches"));
  assert.equal(s.method, "POST");
  assert.deepEqual([s.body.criteria, s.body.offset, s.body.limit, s.body.sort_by], [[], 0, 1, "title"]);
  assert.equal(recordTemplate(lib), "https://mylpl.booksys.net/opac/lpl/#/details/{id}");
  assert.equal(await libraryName(lib, ctx), "Lincoln Parish Library");
});

test("page: titles from the brief + extended title, VHS skipped, Blu-ray by description, covers, availability, platforms", async () => {
  const ctx = ctxFor(), lib = libFromUrl("https://mylpl.booksys.net/opac/lpl/");
  const [b, d, g] = await plan(lib, ctx);
  const rows = await page(lib, d, 1, ctx);
  assert.deepEqual(rows.map((r) => [r.id, r.f, r.title, r.sub, r.disc, r.avail, r.cover]), [
    ["32870", "d", "Lost Louisiana", "All the small places", 2003, 0, ""],
    ["101", "d", "Andor", "The complete first season", 2023, 1, ""],
    ["103", "b", "John Carter", "", 2012, 1, ""],
    ["104", "d", "Y tu mamá también", "", 0, 1, ""],
  ]);
  const last = ctx.calls.at(-1);
  assert.deepEqual([last.body.offset, last.body.limit, last.body.material_types], [0, 1000, ["102", "119"]]);
  await page(lib, d, 3, ctx);
  assert.equal(ctx.calls.at(-1).body.offset, 2000);
  const [br] = await page(lib, b, 1, ctx);
  assert.deepEqual([br.title, br.f, br.disc], ["2 guns", "b", 2013]);
  assert.match(br.cover, /^https:\/\/syndetics\.com\/index\.aspx\?isbn=025192167782/);
  const games = await page(lib, g, 1, ctx);
  assert.deepEqual(games.map((r) => [r.f, r.title, r.plat, r.disc]), [["g", "007 First light", "PS5", 2026], ["g", "Madden NFL 25", "PS4", 2013]]);
});

test("page is idempotent and works from a saved task without plan()", async () => {
  const ctx = ctxFor(), lib = libFromUrl("https://mylpl.booksys.net/opac/lpl/");
  const task = JSON.parse(JSON.stringify((await plan(lib, ctx))[1]));
  const n = ctx.calls.length;
  const a = await page(lib, task, 1, ctx), b2 = await page(lib, task, 1, ctx);
  assert.deepEqual(a, b2);
  assert.equal(ctx.calls.length - n, 2);   // one request a page, nothing else
});

test("a host with several libraries: the bare host is refused with the choices, a /opac/<code>/ link works", async () => {
  const ctx = ctxFor({ root: ROOT_MANY });
  await assert.rejects(plan(libFromUrl("https://narls.booksys.net/"), ctx), (e) => e.permanent && /2 libraries.*\/opac\/greene\//.test(e.message));
  const tasks = await plan(libFromUrl("https://narls.booksys.net/opac/greene/index.html"), ctx);
  assert.ok(tasks.length && tasks.every((t) => t.code === "greene"));
  assert.ok(!ctx.calls.slice(1).some((c) => c.path === "/"));
});

test("an unknown library code is a permanent error", async () => {
  await assert.rejects(plan(libFromUrl("https://mylpl.booksys.net/opac/nope/"), ctxFor()), (e) => e.permanent && /no Atriuum library "nope"/.test(e.message));
});
