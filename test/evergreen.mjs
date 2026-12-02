// Evergreen reader against a fake Evergreen (OpenSRF gateway, IDL, TPAC home page, OpenSearch). No live catalog is contacted.
//   node --test test/evergreen.mjs
import assert from "node:assert/strict";
import test from "node:test";

let k = 0;
const load = () => import("../readers/evergreen.mjs?t=" + k++);   // fresh module per test: org, list caches

const IDL = `<IDL><class id="aou"><fields><field name="children"/><field name="billing_address"/><field name="holds_address"/><field name="id"/>
  <field name="ill_address"/><field name="mailing_address"/><field name="name"/><field name="ou_type"/><field name="parent_ou"/><field name="shortname"/>
  <field name="email"/></fields></class></IDL>`;   // KCLS order: no shipping_hub_ou, so shortname is field 9
const aou = (id, name, short, parent, children = []) => ({ __c: "aou", __p: [children, null, null, id, null, null, name, parent ? 3 : 1, parent, short, null] });
const TREE = aou(1, "Test Consortium", "TC", null, [aou(309, "Alexander County Library", "ALEXANDER", 1, [aou(310, "Alexander Main", "ALEXANDER_MAIN", 309)]), aou(400, "Other Library", "OTHER", 1)]);
const HOME = `<select name="fi:search_format"><option value="">All Formats</option><option value="four-k-blu-ray">4k Blu-ray</option>
  <option value="blu-ray">Blu-ray</option><option value="book">All Books</option><option value="dvd">DVD</option><option value="evideo">E-video</option>
  <option value="equip">Equipment, games, toys</option><option value="software">Software and video games</option><option value="vhs">VHS</option></select>`;

const marc = (r) => `<record xmlns="http://www.loc.gov/MARC21/slim"><leader>00000cgm a2200000Ki 4500</leader>
  <controlfield tag="007">${r.v007 || "vd cvaizq"}</controlfield><controlfield tag="008">150302p${r.year ?? "uuuu"}1978nyu000 e          vleng d</controlfield>
  ${r.upc ? `<datafield tag="024" ind1="1" ind2=" "><subfield code="a">0313982</subfield></datafield>` : ""}
  <datafield tag="245" ind1="1" ind2="0">${r.t245}</datafield>
  ${r.year ? `<datafield tag="264" ind1=" " ind2="1"><subfield code="a">Burbank :</subfield><subfield code="b">Studio,</subfield><subfield code="c">[${r.year}]</subfield></datafield>` : ""}
  <datafield tag="300" ind1=" " ind2=" "><subfield code="a">${r.f === "g" ? "1 computer disc" : "1 videodisc"} ;</subfield></datafield>
  ${r.x538 ? `<datafield tag="538" ind1=" " ind2=" "><subfield code="a">${r.x538}</subfield></datafield>` : ""}
  ${r.f === "g" && r.game !== false ? `<datafield tag="655" ind1=" " ind2="7"><subfield code="a">Video games.</subfield></datafield>` : ""}
  <datafield tag="650" ind1=" " ind2="0"><subfield code="a">Science fiction films.</subfield></datafield>
  <datafield tag="901" ind1=" " ind2=" "><subfield code="c">${r.id}</subfield></datafield></record>`;
const sf = (a, b) => `<subfield code="a">${a}</subfield>` + (b || "");

// records: { id, f: format code, year, avail, site, t245, ... }
function catalog(records, { core = 100000, gateway = true, wall = false, osOnly = false } = {}) {
  const calls = [];
  const res = (status, body, type = "application/json") => ({ status, ok: status < 300, headers: { get: (h) => (h.toLowerCase() === "content-type" ? type : null) }, async text() { return body; } });
  const match = (r, query) => {
    const fm = query.match(/search_format\(([^)]*)\)/);
    if (fm && !fm[1].split(",").includes(r.code)) return false;
    const bt = query.match(/(-?)between\((\d+),(\d+)\)/);
    if (bt) { const inside = r.year != null && r.year >= +bt[2] && r.year <= +bt[3]; if (bt[1] ? inside : !inside) return false; }
    const site = query.match(/site\(([^)]*)\)/);
    if (site && !(r.sites || ["ALEXANDER", "OTHER"]).includes(site[1]) && !(site[1] === "ALEXANDER" && (r.sites || []).includes("ALEXANDER_MAIN"))) return false;
    if (/#available/.test(query) && !r.avail) return false;
    return true;
  };
  return {
    calls, log() {},
    async fetch(url, init = {}) {
      calls.push(decodeURIComponent(url));
      const u = new URL(url);
      if (wall) return res(200, `<!doctype html><html><head><title>Making sure you&#39;re not a bot!</title><script id="anubis_challenge">{}</script>`, "text/html");
      if (u.pathname === "/reports/fm_IDL.xml") return res(200, IDL, "application/xml");
      if (u.pathname === "/eg/opac/home") return res(200, HOME, "text/html");
      if (u.pathname === "/osrf-gateway-v1") {
        if (!gateway) return res(404, "<html>not found</html>", "text/html");
        const m = u.searchParams.get("method"), p = u.searchParams.getAll("param").map((x) => JSON.parse(x));
        if (m === "open-ils.actor.org_tree.retrieve") return res(200, JSON.stringify({ payload: [TREE], status: 200 }));
        if (m === "open-ils.search.biblio.multiclass.query") {
          const hits = records.filter((r) => match(r, p[1])).sort((a, b) => b.id - a.id);   // not in id order, like relevance
          const total = Math.min(hits.length, core);
          const ids = hits.slice(0, Math.min(total, p[0].limit)).map((r) => [r.id, null, "0.0"]);
          return res(200, JSON.stringify({ payload: [{ count: String(total), core_limit: core, ids, global_summary: { total, checked: total, visible: String(total) } }], status: 200 }));
        }
        if (m === "open-ils.supercat.record.object.retrieve") {
          const recs = p[0].map((id) => records.find((r) => r.id === id)).filter(Boolean).map((r) => ({ __c: "bre", __p: [null, null, "t", "2015", 1, "f", "2022", 9, "x", r.id, "1.2", marc(r)] }));
          return res(200, JSON.stringify({ payload: [recs], status: 200 }));
        }
        return res(200, JSON.stringify({ status: 404, debug: "method not found" }));
      }
      if (u.pathname.startsWith("/opac/extras/opensearch/")) {
        const terms = u.searchParams.get("searchTerms"), start = +u.searchParams.get("startIndex"), count = +u.searchParams.get("count");
        const hits = records.filter((r) => match(r, terms));
        const page = hits.slice(start - 1, start - 1 + Math.min(count, 25));
        return res(200, `<html><title>Search results for [${terms}] at TC</title><body><p>Results ${start} to ${start + page.length - 1} of ${hits.length.toLocaleString("en-US")}</p><dl>` +
          page.map((r) => `<dt><a href="/opac/extras/supercat/retrieve/atom-full/record/x">${r.plain}</a> <a href="/opac/extras/unapi?id=tag::U2@biblio-record_entry/${r.id}">x</a></dt><dd>Available copies: ${r.avail ? 2 : 0} / Total copies: 3 <img src="/opac/extras/ac/jacket/small/r/${r.id}"/></dd>`).join("") + "</dl></body></html>", "text/html");
      }
      return res(404, "", "text/html");
    },
  };
}

const film = (id, code, year, title, extra = {}) => ({ id, code, f: code === "software" ? "g" : code === "dvd" ? "d" : "b", year, avail: id % 2, upc: true, t245: sf(title), plain: title, ...extra });

test("links: home, results, record, eg2, locg scope, shortname scope, www and the consortium root", async () => {
  const R = await load();
  assert.deepEqual(R.libFromUrl("https://evgcatalog.kcls.org/eg/opac/record/535851"), { id: "evergreen.evgcatalog.kcls.org", host: "evgcatalog.kcls.org", base: "https://evgcatalog.kcls.org", scope: "" });
  assert.equal(R.libFromUrl("https://nccardinal.org/eg/opac/results?query=dune&qtype=keyword&locg=309").id, "evergreen.nccardinal.org_309");
  assert.equal(R.libFromUrl("https://nccardinal.org/eg/opac/home?locg=309:12").id, "evergreen.nccardinal.org_309");
  assert.equal(R.libFromUrl("https://nccardinal.org/eg/opac/home?locg=1").id, "evergreen.nccardinal.org");
  assert.equal(R.libFromUrl("https://WWW.Example.org/eg2/en-US/catalog/search?org=ALEXANDER").id, "evergreen.example.org_alexander");
  assert.equal(R.libFromUrl("https://example.org/opac/extras/opensearch/1.1/BR1/html-full/keyword?searchTerms=x").id, "evergreen.example.org_br1");
  assert.equal(R.libFromUrl("gapines.org").id, "evergreen.gapines.org");
  assert.equal(R.libFromUrl("https://www.example.org/").base, "https://www.example.org");
  assert.equal(R.libFromUrl("mailto:x@y.org"), null);
  const lib = R.libFromUrl("https://evgcatalog.kcls.org/eg/opac/home?locg=1505");
  assert.equal(R.recordTemplate(lib), "https://evgcatalog.kcls.org/eg/opac/record/{id}?locg=1505");
  assert.equal(R.recordTemplate(R.libFromUrl("https://evgcatalog.kcls.org/")), "https://evgcatalog.kcls.org/eg/opac/record/{id}");
});

test("formats from the catalog's own menu: search_format (4K + Blu-ray as one search) and KCLS-style mattype", async () => {
  const R = await load();
  assert.deepEqual(R.formatsFrom(HOME), { name: "search_format", codes: { b: ["four-k-blu-ray", "blu-ray"], d: ["dvd"], g: ["software"] } });
  const kcls = `<select name='fi:mattype'><option value=''>All Formats</option><option value='8'>Blu-ray</option><option value='h8'>Blu-Ray/DVD Combo Pack</option>
    <option value='h'>DVD</option><option value='y'>Download video</option><option value='m'>Software</option><option value='g'>Video</option><option value='f'>Films</option></select>`;
  assert.deepEqual(R.formatsFrom(kcls), { name: "mattype", codes: { b: ["8", "h8"], d: ["h"], g: [] } });
});

test("small catalog: one search per format, MARC rows, availability from #available, games filtered, last page out of order", async () => {
  const R = await load();
  const recs = [];
  for (let i = 1; i <= 450; i++) recs.push(film(1000 + i, "dvd", 2000 + (i % 20), "Movie " + i));
  recs.push(film(5001, "blu-ray", 2017, "Alien", { t245: sf("Alien.", `<subfield code="p">Covenant</subfield><subfield code="h">[videorecording] /</subfield><subfield code="c">directed by Ridley Scott.</subfield>`) }));
  recs.push(film(5002, "four-k-blu-ray", 2024, "Dune", { t245: sf("Dune :", `<subfield code="b">part two /</subfield><subfield code="c">Legendary.</subfield>`), avail: 1 }));
  recs.push(film(5003, "dvd", 2019, "Heat", { x538: "Blu-ray disc; widescreen.", t245: sf("Heat [videorecording] /") }));   // a Blu-ray filed under DVD
  recs.push(film(6001, "software", 2023, "Zelda", { t245: sf("The legend of Zelda :", `<subfield code="b">tears of the kingdom.</subfield>`), x538: "Nintendo Switch.", f: "g" }));
  recs.push(film(6002, "software", 2005, "Tax CD", { t245: sf("Small business tax workshop"), f: "g", game: false, x538: "Windows CD-ROM." }));
  const ctx = catalog(recs);
  const lib = R.libFromUrl("https://cat.example.org/eg/opac/home");
  const plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => [t.f, t.count, t.pages, t.parts.length]), [["b", 2, 1, 1], ["d", 451, 3, 1], ["g", 2, 1, 1]]);
  assert.match(plan[0].parts[0].filter, /^search_format\(four-k-blu-ray,blu-ray\)$/);
  assert.equal(plan[0].parts[0].anchor, "videodisc");
  assert.ok(!ctx.calls.some((c) => /mattype|between/.test(c)), "no slicing for a small catalog");
  const b = await R.page(lib, plan[0], 1, ctx);
  assert.deepEqual(b.map((r) => [r.id, r.title, r.sub, r.f, r.disc, r.avail]), [["5001", "Alien", "Covenant", "b", 2017, 1], ["5002", "Dune", "part two", "b", 2024, 1]]);
  assert.equal(b[0].cover, "https://cat.example.org/opac/extras/ac/jacket/medium/r/5001");
  assert.equal(b[0].subj, "Science fiction films");
  // last page first: ids in record-number order, the tail of the slice
  const before = ctx.calls.length;
  const d3 = await R.page(lib, plan[1], 3, ctx);
  assert.deepEqual(d3.map((r) => r.id), ["1401", "1402", "1403", "1404", "1405", "1406", "1407", "1408", "1409", "1410", "1411", "1412", "1413", "1414", "1415", "1416", "1417", "1418", "1419", "1420", "1421", "1422", "1423", "1424", "1425", "1426", "1427", "1428", "1429", "1430", "1431", "1432", "1433", "1434", "1435", "1436", "1437", "1438", "1439", "1440", "1441", "1442", "1443", "1444", "1445", "1446", "1447", "1448", "1449", "1450", "5003"]);
  assert.equal(d3.find((r) => r.id === "5003").f, "b", "a DVD-coded record whose 538 says Blu-ray moves to Blu-ray");
  assert.equal(d3.find((r) => r.id === "5003").title, "Heat");
  assert.equal(ctx.calls.length - before, 3, "id list, #available list, one MARC call");
  const d1 = await R.page(lib, plan[1], 1, ctx), d1again = await R.page(lib, plan[1], 1, ctx);
  assert.equal(d1.length, 200);
  assert.deepEqual(d1.map((r) => r.id), d1again.map((r) => r.id), "idempotent");
  assert.equal(d1[0].id, "1001");
  assert.equal(d1.filter((r) => r.avail).length, 100);
  const g = await R.page(lib, plan[2], 1, ctx);
  assert.deepEqual(g.map((r) => [r.title, r.sub, r.plat]), [["The legend of Zelda", "tears of the kingdom", "Switch"]], "the tax CD-ROM is not a game");
});

test("result limit (KCLS core_limit 6000): a format is cut into year slices plus an undated slice, every record once", async () => {
  const R = await load();
  const recs = [];
  let id = 1;
  for (const [year, n] of [[null, 30], [1985, 200], [2004, 2500], [2005, 2500], [2012, 3000], [2023, 1900]]) for (let i = 0; i < n; i++) recs.push(film(id++, "dvd", year, "T" + id));
  const ctx = catalog(recs, { core: 6000 });
  const lib = R.libFromUrl("https://evgcatalog.kcls.org/");
  const plan = await R.plan(lib, ctx);
  const d = plan.find((t) => t.f === "d");
  assert.equal(d.count, recs.length);
  assert.ok(d.parts.every((p) => p.n < 6000));
  assert.equal(d.parts[0].date, "-between(1,9999)");
  assert.equal(d.pages, d.parts.reduce((a, p) => a + Math.ceil(p.n / 200), 0));
  const seen = new Set();
  for (let n = d.pages; n >= 1; n--) for (const r of await R.page(lib, d, n, ctx)) { assert.ok(!seen.has(r.id), "no duplicates " + r.id); seen.add(r.id); }
  assert.equal(seen.size, recs.length, "deep paging reaches every record, last page included");
});

test("one library of a consortium: locg number -> shortname via the org tree, site() in every search, record link keeps locg", async () => {
  const R = await load();
  const recs = [film(1, "dvd", 2010, "Here", { sites: ["ALEXANDER_MAIN"] }), film(2, "dvd", 2011, "Elsewhere", { sites: ["OTHER"] })];
  const ctx = catalog(recs);
  const lib = R.libFromUrl("https://nccardinal.org/eg/opac/results?query=x&locg=309");
  assert.equal(await R.libraryName(lib, ctx), "Alexander County Library");
  const plan = await R.plan(lib, ctx);
  assert.equal(plan[0].parts[0].site, "site(ALEXANDER)");
  assert.deepEqual((await R.page(lib, plan[0], 1, ctx)).map((r) => r.title), ["Here"]);
  assert.ok(ctx.calls.filter((c) => /multiclass/.test(c)).every((c) => /site\(ALEXANDER\)/.test(c)));
  assert.equal(R.recordTemplate(lib), "https://nccardinal.org/eg/opac/record/{id}?locg=309");
  await assert.rejects(R.plan(R.libFromUrl("https://nccardinal.org/eg/opac/home?locg=777"), catalog(recs)), /no library "777"/);
});

test("whole consortium name is the root org unit", async () => {
  const R = await load();
  assert.equal(await R.libraryName(R.libFromUrl("https://nccardinal.org/"), catalog([])), "Test Consortium");
});

test("an Anubis wall fails cleanly and permanently after one request", async () => {
  const R = await load();
  const ctx = catalog([], { wall: true });
  await assert.rejects(R.plan(R.libFromUrl("https://bridgeport.biblio.org/"), ctx), (e) => e.permanent && /bot wall/.test(e.message));
  assert.ok(ctx.calls.length <= 3);
});

test("no gateway: falls back to the OpenSearch html-full feed, 25 a page", async () => {
  const R = await load();
  const recs = [];
  for (let i = 1; i <= 60; i++) recs.push(film(i, "dvd", 2001, "Film " + i, { plain: `Film ${i} : the cut [videorecording] / director` }));
  const ctx = catalog(recs, { gateway: false });
  const lib = R.libFromUrl("https://old.example.org/");
  const plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => [t.f, t.count, t.pages]), [["d", 60, 3]]);
  assert.ok(plan[0].parts[0].os);
  const rows = await R.page(lib, plan[0], 3, ctx);
  assert.deepEqual(rows.map((r) => [r.id, r.title, r.sub, r.avail]), [["51", "Film 51", "the cut", 1], ["52", "Film 52", "the cut", 0], ["53", "Film 53", "the cut", 1], ["54", "Film 54", "the cut", 0], ["55", "Film 55", "the cut", 1], ["56", "Film 56", "the cut", 0], ["57", "Film 57", "the cut", 1], ["58", "Film 58", "the cut", 0], ["59", "Film 59", "the cut", 1], ["60", "Film 60", "the cut", 0]]);
  assert.equal(rows[0].cover, "https://old.example.org/opac/extras/ac/jacket/medium/r/51");
});

test("titles: [videorecording], / statement, $b subtitle, $n/$p parts, ' : ' inside $a", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://x.org/");
  const t = (t245) => { const r = R.rowFromMarc(marc({ id: 9, f: "d", year: 2015, t245 }), "d", lib); return [r.title, r.sub]; };
  assert.deepEqual(t(sf("Mission: impossible.", `<subfield code="p">Ghost protocol</subfield><subfield code="h">[videorecording] /</subfield><subfield code="c">Paramount.</subfield>`)), ["Mission: impossible", "Ghost protocol"]);
  assert.deepEqual(t(sf("Little house on the prairie.", `<subfield code="n">Season five</subfield>`)), ["Little house on the prairie", "Season five"]);
  assert.deepEqual(t(sf("Mission, impossible", `<subfield code="h">[videorecording] /</subfield>`)), ["Mission, impossible", ""]);
  assert.deepEqual(t(sf("Arrival : a film /")), ["Arrival", "a film"]);
  assert.deepEqual(t(sf("Rock &amp; roll &#xE9;t&#xE9; /")), ["Rock & roll été", ""]);
  assert.deepEqual(t(sf("HERE &amp; THERE (DVD)")), ["HERE & THERE", ""], "KCLS on-order brief record");
});
