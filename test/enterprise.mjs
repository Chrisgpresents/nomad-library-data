// Enterprise reader against canned facet and result pages. No live catalog is contacted.
//   node --test test/enterprise.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { libFromUrl, plan, page, recordTemplate } from "../readers/enterprise.mjs";

// one facet value the way the left-hand navigator shows it
const facet = (name, label, count, code = label) =>
  `<span><a href="/client/en_US/x/search/results.navigatorclick?qf=${encodeURIComponent([name, name, code, label].join("\t")).replace(/%20/g, "+")}&amp;ps=2" title="${label}">${label}</a></span><div class="navigatorCount">(${count.toLocaleString("en-US")})</div>`;
const cell = (i, key, title, year = 2024) => `<div id="results_cell${i}" class="results_cell">
  <input type="hidden" value="ent://SD_ILS/0/SD_ILS:${key}"/>
  <a id="detailLink${i}" href="#">${title}</a>
  <div class="displayElementText text-p highlightMe PUBDATE">${year}</div>
</div>`;
const resultsPage = (hits, cells = "", facets = "") => `<div>${hits.toLocaleString("en-US")} Results Found</div>${facets}${cells}`;

function ctxFor(handler) {
  const calls = [];
  return {
    calls, log() {},
    async fetch(url, init) {
      calls.push(url);
      const body = /loadavailability/.test(url) ? "[]" : handler(new URL(url), init);
      return { ok: true, status: 200, url, async text() { return body; } };
    },
  };
}
const qfOf = (u) => decodeURIComponent((u.searchParams.get("qf") || "").replace(/\+/g, " ")).split("\t");

test("Enterprise keeps the pasted locale in record links and the same library id across locales", () => {
  const origin = "https://librarycatalogue.goldcoast.qld.gov.au";
  const base = origin + "/client/en_AU/default";
  const lib = libFromUrl(base + "/search/detailnonmodal/ent:$002f$002fSD_ILS$002f0$002fSD_ILS:214408/one?qu=test");
  assert.equal(lib.base, base);
  assert.equal(lib.id, libFromUrl(origin + "/client/en_US/default/").id);
  assert.ok(recordTemplate(lib).startsWith(base + "/search/detailnonmodal/"));
  const pt = "https://biblartepac.gulbenkian.pt/client/pt_PT/default";
  assert.equal(libFromUrl(pt + "/default/qu$003dAUTHOR$0026te$003dILS").base, pt);
  assert.equal(libFromUrl(origin).base, origin + "/client/en_US/default");
  assert.equal(libFromUrl(origin + "/client/boone").base, origin + "/client/en_US/boone");
  assert.equal(libFromUrl(origin + "/client/rss/hitlist/FPL/qu=test").base, origin + "/client/en_US/FPL");
});

test("Brisbane uses en_AU and the mixed-case profile for planning, resumed pages and availability", async () => {
  const base = "https://library-brisbane.ent.sirsidynix.net.au/client/en_AU/eLibCat";
  const lib = libFromUrl(base);
  const ctx = ctxFor(u => u.searchParams.has("qf") ? resultsPage(1, cell(0, "42", "Heat")) :
    resultsPage(2, "", facet("FORMAT", "DVD", 1) + facet("FORMAT", "Blu-ray", 1)));
  const [dvd] = await plan(lib, ctx);
  assert.equal(lib.id, "enterprise.library-brisbane.ent.sirsidynix.net.au_elibcat");
  assert.equal(dvd.base, base);
  const resumed = libFromUrl(new URL(base).origin + "/client/eLibCat");
  assert.equal(resumed.id, lib.id);
  const rows = await page(resumed, dvd, 1, ctx);
  assert.equal(rows[0].id, "42");
  assert.equal(ctx.calls.length, 3);
  assert.ok(ctx.calls.every(url => url.startsWith(base + "/search/")));
  assert.match(ctx.calls[2], /loadavailability/);
});

test("a bare address can redirect to a different locale on the same default profile", async () => {
  const origin = "https://catalog.example.org", base = origin + "/client/pt_PT/default";
  const lib = libFromUrl(origin);
  const ctx = { async fetch(url) {
    if (url === origin + "/") return { url: base + "/" };
    return { async text() { return url.startsWith(base + "/") ? facet("FORMAT", "Blu-ray", 5) : ""; } };
  } };
  const [task] = await plan(lib, ctx);
  assert.equal(task.base, base);
  assert.ok(recordTemplate(lib).startsWith(base + "/search/"));
});

test("a redirect to the same locale and profile does not repeat the search", async () => {
  const base = "https://catalog.example.org/client/en_GB/default";
  const calls = [];
  const ctx = { async fetch(url) {
    calls.push(url);
    return { url: base + "/", async text() { return ""; } };
  } };
  await assert.rejects(plan(libFromUrl(base), ctx), /no facets found/);
  assert.deepEqual(calls, [base + "/search/results?qu=&ps=2", "https://catalog.example.org/"]);
});

test("Detroit: no format facet, so films come from the 'videorecording' item categories and every electronic game category counts", async () => {
  const lib = libFromUrl("https://detp.ent.sirsi.net/client/en_US/default/");
  const facets = [
    facet("ITEMCAT1", "Nonfiction", 374950), facet("ITEMCAT1", "Feature videorecording", 25879), facet("ITEMCAT1", "Nonfeature videorecording", 5377),
    facet("ITEMCAT1", "Electronic game", 229), facet("ITEMCAT1", "Sony PlayStation 4 Electronic Game", 226), facet("ITEMCAT1", "EGame SW", 154),
    facet("ITEMCAT1", "1:EGAME-SW2", 5), facet("ITEMCAT1", "1:BOARDGAME", 4), facet("ITEMCAT1", "1:CARDGAME", 2), facet("ITEMCAT1", "Electronic reader or tablet", 19),
    facet("LOCATION", "Adult DVD/Bluray Video Collection", 13779),
  ].join("");
  const ctx = ctxFor((u) => {
    const [, , , label] = qfOf(u);
    if (!label) return resultsPage(3000000, "", facets);
    if (u.searchParams.get("qu") === "blu-ray" && u.searchParams.get("ps") === "2") return resultsPage(label === "Feature videorecording" ? 1123 : 32);
    return resultsPage(3, cell(0, "a1", "Juror #2 (DVD) [videorecording].") + cell(1, "a2", "Opera (Blu-ray) [videorecording].") + cell(2, "a3", "Heat [videorecording] / Michael Mann."));
  });
  const tasks = await plan(lib, ctx);
  const by = Object.fromEntries(tasks.map((t) => [t.f, t]));
  assert.deepEqual(Object.keys(by), ["d", "b", "g"]);
  assert.deepEqual(by.d.parts.map((p) => p.label), ["Feature videorecording", "Nonfeature videorecording"]);
  assert.equal(by.d.mixed, true);
  assert.equal(by.d.count, 31256);
  assert.deepEqual(by.b.parts.map((p) => [p.label, p.qu, p.count]), [["Feature videorecording", "blu-ray", 1123], ["Nonfeature videorecording", "blu-ray", 32]]);
  assert.deepEqual(by.g.parts.map((p) => [p.label, p.plat]),
    [["Electronic game", ""], ["Sony PlayStation 4 Electronic Game", "PS4"], ["EGame SW", "Switch"], ["1:EGAME-SW2", "Switch 2"]]);
  const dvd = await page(lib, by.d, 1, ctx);
  assert.deepEqual(dvd.map((r) => [r.id, r.title]), [["a1", "Juror #2"], ["a3", "Heat"]]);   // the Blu-ray is left to the b task
  const blu = await page(lib, by.b, 1, ctx);
  assert.deepEqual(blu.map((r) => [r.id, r.f, r.title]), [["a2", "b", "Opera"]]);
});

test("Pinellas: an ITYPE 'Electronic Game' is the games set, 'Boardgame' and 'Software' are not", async () => {
  const lib = libFromUrl("https://pplc.ent.sirsi.net/client/en_US/default/");
  const facets = [facet("ITYPE", "DVD", 51570), facet("ITYPE", "Blu-ray Disc", 7320), facet("ITYPE", "Electronic Game", 1876),
    facet("ITYPE", "Boardgame", 226), facet("ITYPE", "Software", 62), facet("FORMAT", "DVD", 52222), facet("FORMAT", "Blu-ray", 6990)].join("");
  const ctx = ctxFor(() => resultsPage(3000000, "", facets));
  const tasks = await plan(lib, ctx);
  assert.deepEqual(tasks.find((t) => t.f === "g").parts.map((p) => [p.label, p.count]), [["Electronic Game", 1876]]);
  assert.equal(ctx.calls.length, 1);
});

test("Westminster: games filed as 'Electronic Resource' are read from the 'Video games.' genre term", async () => {
  const lib = libFromUrl("https://westm.ent.sirsi.net/client/en_US/default/");
  const facets = [facet("FORMAT", "DVD", 9473), facet("FORMAT", "Electronic Resource", 1029),
    facet("ICE FP GENRE", "Video games.", 424), facet("ICE FP GENRE", "Educational games.", 150), facet("SUBJECT", "Video games", 90)].join("");
  const ctx = ctxFor(() => resultsPage(3000000, "", facets));
  const tasks = await plan(lib, ctx);
  const g = tasks.find((t) => t.f === "g");
  assert.deepEqual(g.parts.map((p) => [p.label, p.count]), [["Video games.", 424]]);
  assert.match(decodeURIComponent(g.parts[0].qf.replace(/\+/g, " ")), /^ICE FP GENRE\t/);
});

test("a library with a real game format does not fall back to the genre term", async () => {
  const lib = libFromUrl("https://x.ent.sirsi.net/client/en_US/default/");
  const facets = [facet("FORMAT", "DVD", 900), facet("FORMAT", "Video Game", 80), facet("GENRE", "Video games.", 70)].join("");
  const tasks = await plan(lib, ctxFor(() => resultsPage(10000, "", facets)));
  assert.deepEqual(tasks.find((t) => t.f === "g").parts.map((p) => p.label), ["Video Game"]);
});

// a catalog of 650 DVDs: how many requests, and does every title arrive with its shelf status?
function shelf(total, cap = 1000) {
  const calls = [];
  return { calls, log() {}, async fetch(url) {
    calls.push(url);
    const u = new URL(url);
    if (/loadavailability/.test(url)) { const ids = JSON.parse(decodeURIComponent(u.pathname.split("any_0:loadavailability/")[1].replace(/\$00/g, "%"))).ILS.map((x) => x.split(":").pop()); assert.ok(ids.length <= 100); return { ok: true, async text() { return JSON.stringify(ids.map((id) => ({ titleId: id, availableCount: "1", holdCount: "2" }))); } }; }
    const rw = +(u.searchParams.get("rw") || 0), n = Math.max(0, Math.min(+u.searchParams.get("ps"), cap, total - rw));
    return { ok: true, async text() { return resultsPage(total, Array.from({ length: n }, (_, i) => cell(i, "k" + (rw + i), "Film " + (rw + i))).join("")); } };
  } };
}
const task = (total, ps) => ({ f: "d", parts: [{ qf: "x", count: total, start: 0, pages: Math.ceil(total / (ps || 100)) }], ...(ps ? { ps } : {}) });
const readAll = async (t, ctx) => { const out = []; for (let n = 1; n <= t.parts[0].pages; n++) out.push(...await page(libFromUrl("https://x.ent.sirsi.net/client/en_US/default/"), t, n, ctx)); return out; };
test("300 titles a page: 650 titles in 3 list pages and 7 shelf calls, nothing missing", async () => {
  const ctx = shelf(650), rows = await readAll(task(650, 300), ctx);
  assert.equal(new Set(rows.map((r) => r.id)).size, 650);
  assert.ok(rows.every((r) => r.avail === 1 && r.holds === 2 && !("key" in r)));
  assert.equal(ctx.calls.length, 10);
});
test("a server that only hands out 100 a page is read on from where it stopped", async () => {
  const ctx = shelf(650, 100), rows = await readAll(task(650, 300), ctx);
  assert.equal(new Set(rows.map((r) => r.id)).size, 650);
});
test("a plan saved before the bigger page still lines up", async () => {
  assert.equal(new Set((await readAll(task(650), shelf(650))).map((r) => r.id)).size, 650);
});
test("titles already copied under another format are not asked about again", async () => {
  const ctx = Object.assign(shelf(300), { have: () => true });
  assert.equal((await readAll(task(300, 300), ctx)).length, 0);
  assert.equal(ctx.calls.length, 1);
});

test("a profile that shows no shelf status is asked 3 times, then left alone", async () => {
  const ctx = shelf(1500), real = ctx.fetch; let asked = 0;
  ctx.fetch = async (u) => { if (!/loadavailability/.test(u)) return real(u); asked++; return { ok: true, async text() { return JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ titleId: "k" + i, availableCount: "Not Available", holdCount: "Not Available" }))); } }; };
  const t = task(1500, 300), lib = libFromUrl("https://silent.ent.sirsi.net/client/en_US/default/"); let n = 0;
  for (let i = 1; i <= 5; i++) n += (await page(lib, t, i, ctx)).length;
  assert.equal(n, 1500); assert.equal(asked, 3);
});

test("a shelf question that fails once is asked again, not saved as 'all checked out' (Staffordshire)", async () => {
  const ctx = shelf(100), real = ctx.fetch; let asked = 0;
  ctx.fetch = async (u) => {
    if (!/loadavailability/.test(u)) return real(u);
    if (!asked++) throw new Error("fetch failed");
    return { ok: true, async text() { return JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ titleId: "k" + i, availableCount: "2", holdCount: "0" }))); } };
  };
  const rows = await page(libFromUrl("https://again.ent.sirsi.net/client/en_US/default/"), task(100, 300), 1, ctx);
  assert.equal(asked, 2); assert.equal(rows.filter((r) => r.avail).length, 100);
});
