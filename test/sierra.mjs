// Sierra WebPAC reader against a fake classic catalog (canned HTML in the skins seen live). No network.
//   node --test test/sierra.mjs
import assert from "node:assert/strict";
import test from "node:test";

let n = 0;
const load = () => import("../readers/sierra.mjs?t=" + n++);   // fresh module: the reader caches the form per library

const menu = (opts, title = "Some Public Library Web Catalog") => `<html><head><title>${title}</title></head><body>
<select name="searchscope" id="searchscope"><option value="1" selected="selected">Entire Collection</option></select>
<select id="m" name="m" size="5" multiple="multiple"><option value="">ANY</option><option value="-">Undefined</option>` +
  opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join("") + `</select>
<select name="SORT" id="SORT"><option value="D" selected="selected">sorted by relevance</option><option value="AX">sorted by title</option></select></body></html>`;

// --- the "Rel 2009B" skin (Cincinnati, Denton, MARINet): div.briefcitRow, copies table with status
const cinRow = (i, id, title, { pub = "New York : Studio, [2019]", call = "DVD Drama S1181", status = "CHECK SHELVES", jacket = true, media = "DVD", loc = "Main - 1st Floor - DVDs" } = {}) => `
<tr><td class="briefcitCell"><div class="briefcitRow"><div class="briefcitLeft"><div class="briefcitEntryNum"><a name='anchor_${i}'></a> ${i}</div>
<div class="briefcitMark"><input type="checkbox" name="save" value="${id}" ></div><div class="briefcitMedia">
 <img src="/screens/media_dvd.gif" alt="${media}"></div></div>
<div class="briefcitJacket">${jacket ? `<a href="x"><img src="https://syndetics.com/index.aspx?isbn=7383292724/SC.GIF&client=513-369-3121&type=hw7" border="0" alt="Book Cover"></a>` : "&nbsp;"}</div>
<div class="briefcitDetail"><div class="briefcitDetailMain"><h2 class="briefcitTitle">
<a href="/search~S1?/X*&m=g&SORT=D/X*&m=g&SORT=D&SUBKEY=*/1%2C9%2C9%2CB/frameset&FF=X*&m=g&SORT=D&${i}%2C${i}%2C">${title}</a></h2><br ><br >
${pub}<br >${call}<br><div class="briefcitRatings"><h2>Rating:</h2></div>
<div class="briefcitRequest"><a href="/search~S1?/X*/requestbrowse~${id}&FF=X*">Request</a></div><span class="briefcitStatus"></span></div>
<div class="briefcitItems"><table class="bibItems"><tr class="bibItemsHeader"><th>Location</th><th>Call No.</th><th>Status</th></tr>
<tr  class="bibItemsEntry"><td width="38%" >&nbsp;${loc} </td><td width="20%" >&nbsp;<a href="/search~S1?/c">${call}</a></td><td width="22%" >&nbsp;${status} </td></tr>
</table></div></div><div class="briefcitClear"></div></div></td></tr>`;

// --- the coolcat skin: td.briefCitRow, checkbox before the entry anchor, year in <b>, no copies
const coolRow = (i, id, title) => `<tr><td class="briefCitRow"><table width="100%"><tr>
<td class="briefCitMark"><input type="checkbox" name="save" value="${id}" ></td>
<td class="briefCitMark"><a name='anchor_${i}'></a> ${i}<br /><a href="x"><img src="https://secure.syndetics.com/index.aspx?isbn=/SC.GIF&client=sprgr&type=unbound&upc=031398350132&oclc=1553678859" border="0"></a></td>
<td align="left" valign="top" width="65%" class="briefCit"><a href="/search~S14?/X*&m=x&SORT=D/X*&m=x&SORT=D&SUBKEY=*/1%2C9%2C9%2CB/frameset&FF=X*&m=x&SORT=D&${i}%2C${i}%2C">${title}</a><br />
1 videodisc (97 min.) : sound, color ; 4 3/4 in.<br /><a href="/search~S14?/X*frameset">View Locations</a>
<td align="left"><a href="/search~S14?/X*/requestbrowse~${id}&FF=X*">req</a></td>
<td align="center" valign="top" width="15%"> <b>
2026</b> <br /><img src="/screens/media_dvd.gif" alt="DVD"></td></tr></table></td></tr>`;

// --- the MARINet variant: no checkbox (save= in an onClick), holds line, stub records with no title
const marRow = (i, id, title, holds = "") => `<tr><td class="briefcitCell"><div class="briefcitRow"><div class="briefcitLeft"><div class="briefcitEntryNum"><a name='anchor_${i}'></a> ${i}</div>
<div class="briefcitMark"><a href="#anchor_${i}" onClick="return replace_or_redraw('/search~S3?/X*&m=h&SORT=D/X*&m=h&SORT=D&SUBKEY=*/1%2C9%2C9%2CB/browse?save=${id}#anchor_${i}')">Add</a></div></div>
<div class="briefcitJacket">&nbsp;</div><div class="briefcitDetail"><div class="briefcitDetailMain"><h2 class="briefcitTitle">
${title ? `<a href="/search~S3?/X*frameset&FF=X*&${i}%2C${i}%2C">${title}</a>` : ""}</h2><br ><br >Burbank : Studio, 2021<br>
<div class="briefcitRatings"></div><div class="briefcitRequest"><a href="/search~S3?/X*/requestbrowse~${id}&FF=X*">Request</a></div>
<span class="briefcitStatus">${holds}</span></div></div></td></tr>`;

const list = (header, rows) => `<html><body><table>${header}${rows.join("")}</table></body></html>`;

// fake WebPAC: formHtml for /search/X; lists(m, da, db) -> { total, header?, row(i) } ; page size 50
function webpac(formHtml, lists) {
  const calls = [];
  const res = (status, body) => ({ status, ok: status < 300, headers: { get: () => null }, async text() { return body; } });
  return {
    calls, notes: [], log(...a) { this.notes.push(a.join(" ")); },
    async fetch(url) {
      calls.push(url);
      const u = new URL(url);
      let q, start = 1;
      if (/^\/search(~S\d+)?\/X$/.test(u.pathname)) {
        if (!u.searchParams.get("SEARCH")) return res(200, formHtml);
        q = { m: u.searchParams.get("m"), da: u.searchParams.get("Da") || "", db: u.searchParams.get("Db") || "" };
      } else if (/^\/search(~S\d+)?$/.test(u.pathname)) {
        const s = decodeURIComponent(u.search);
        const key = s.match(/^\?\/(X\*[^/]*)\//)[1];
        const p = new URLSearchParams(key.replace(/^X\*/, ""));
        q = { m: p.get("m"), da: p.get("Da") || "", db: p.get("Db") || "" };
        start = +s.match(/SUBKEY=\*\/(\d+),/)[1];
      } else return res(404, "not found");
      const L = lists(q.m, q.da, q.db);
      if (!L) return res(200, list("", ["No matches found; nearby KEYWORDS are:"]));
      const rows = [];
      for (let i = start; i < start + 50 && i <= L.total; i++) rows.push(L.row(i));
      return res(200, list(L.header ?? `<tr><td>${Math.min(L.total, 32000).toLocaleString("en-US")} results found</td></tr><tr class="browseSuperEntry"><td>Most relevant titles entries 1-${L.total}</td></tr>`, rows));
    },
  };
}

test("links: id, scope and record link", async () => {
  const R = await load();
  const cases = [
    ["https://classic.cincinnatilibrary.org", "sierra.classic.cincinnatilibrary.org", ""],
    ["https://www.MARINet.lib.ca.us/search~S3/X?SEARCH=jaws&SORT=D", "sierra.marinet.lib.ca.us_s3", "3"],
    ["https://marinet.lib.ca.us/record=b1568102", "sierra.marinet.lib.ca.us", ""],
    ["https://library.cityofdenton.com/record=b1324064~S4", "sierra.library.cityofdenton.com_s4", "4"],
    ["https://coolcat.org/search/X", "sierra.coolcat.org", ""],
    ["coolcat.org/patroninfo~S1/0/redirect=/search", "sierra.coolcat.org_s1", "1"],
    ["https://coolcat.org/search/X?SEARCH=a&searchscope=12", "sierra.coolcat.org_s12", "12"],
    ["https://coolcat.org/search%7ES5/X", "sierra.coolcat.org_s5", "5"],
  ];
  for (const [url, id, scope] of cases) {
    const lib = R.libFromUrl(url);
    assert.equal(lib.id, id, url);
    assert.equal(lib.scope, scope, url);
    assert.match(lib.id, /^[a-z0-9._-]+$/);
  }
  assert.equal(R.libFromUrl("not a url at all"), null);
  assert.equal(R.libFromUrl("ftp://x.org/"), null);
  assert.equal(R.recordTemplate(R.libFromUrl("https://classic.cincinnatilibrary.org/")), "https://classic.cincinnatilibrary.org/record={id}");
  assert.equal(R.recordTemplate(R.libFromUrl("https://www.coolcat.org/search~S1")), "https://www.coolcat.org/record={id}~S1");
  // the copier rebuilds the lib from the id alone when it has no link: same id back
  const lib = R.libFromUrl("https://" + "sierra.coolcat.org".slice(7) + "/");
  assert.equal(lib.id, "sierra.coolcat.org");
});

test("material type labels from the real menus", async () => {
  const R = await load();
  const want = {
    DVD: "d", "Blu Ray": "b", "BLU-RAY": "b", "VIDEO GAME": "g", "Video Game": "g", "Adult DVDs": "d",
    VHS: "", "VIDEO/FILM": "", "E-VIDEO": "", "Downloadable Video": "", "Book/CD": "", "CD-ROM": "", "Videocassettes": "",
    "PLAYAWAY VIDEO": "", "BOARD GAME": "", "Audiobook on DVD": "", "STREAMING VIDEO": "", Video: "", eVideo: "",
  };
  for (const [l, f] of Object.entries(want)) assert.equal(R.kind(l), f, l);
});

test("Cincinnati: true size from 'entries 1-N' past the 32,000 display limit; rows, status, Blu-ray in DVD", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://classic.cincinnatilibrary.org/");
  const ctx = webpac(menu([["g", "DVD"], ["h", "VHS"], ["r", "Blu Ray"], ["4", "Downloadable Video"]], "The Public Library of Cincinnati & Hamilton County"), (m) => {
    if (m === "g") return { total: 36942, row: (i) => i === 2
      ? cinRow(i, "b" + (2000000 + i), "Suspect [videorecording] / directed by X.", { call: "BluRay Suspense S9643 2026", status: "DUE 12-05-26", loc: "Main - 1st Floor South - Blurays" })
      : cinRow(i, "b" + (2000000 + i), "Sanctuary : a witch's tale. Season 2 [videorecording]") };
    if (m === "r") return { total: 740, row: (i) => cinRow(i, "b" + (4000000 + i), "Sabrina", { pub: "New York, NY : Kino Lorber, [2026]" }) };
    return null;
  });
  const plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => [t.f, t.count, t.pages]), [["b", 740, 15], ["d", 36942, 739]]);
  assert.ok(!ctx.calls.some((c) => /m=h|m=4/.test(c)), "VHS and downloads are not searched");
  assert.equal(await R.libraryName(lib, ctx), "The Public Library of Cincinnati & Hamilton County");
  const d = plan[1];
  const last = await R.page(lib, d, 739, ctx);
  assert.equal(last.length, 42);
  assert.match(ctx.calls.filter((c) => !/record=/.test(c)).at(-1), /\/search\?\/X\*&m=g&SORT=D\/X\*&m=g&SORT=D&SUBKEY=\*\/36901%2C36942%2C36942%2CB\/browse$/);
  const a = await R.page(lib, d, 1, ctx), b = await R.page(lib, d, 1, ctx);
  assert.deepEqual(a, b, "idempotent");
  assert.equal(a.length, 50);
  const { raw, type, ...first } = a[0];      // the untidied line and type name, for the copier (4K)
  assert.deepEqual(first, { id: "b2000001", title: "Sanctuary", sub: "a witch's tale. Season 2", f: "d", disc: 2019,
    cover: "https://syndetics.com/index.aspx?isbn=7383292724/MC.GIF&client=513-369-3121&type=hw7", avail: 1, holds: 0, subj: "", plat: "" });
  assert.deepEqual([a[1].id, a[1].title, a[1].f, a[1].avail], ["b2000002", "Suspect", "b", 0]);   // Blu-ray filed as DVD, checked out
  assert.equal(await R.page(lib, d, 740, ctx).then((r) => r.length), 0, "past the end");
});

test("Denton: no Blu-ray type, so DVD rows that say Blu-ray become b; games get a platform", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://library.cityofdenton.com/record=b1324064");
  const ctx = webpac(menu([["b", "Book"], ["d", "DVD"], ["y", "Downloadable video"], ["vg", "Video Game"]], "Denton Public Library Web Catalog"), (m) => {
    if (m === "d") return { total: 3, row: (i) => cinRow(i, "b190000" + i, i === 3 ? "Dune [Blu-ray]" : "Christy [video/DVD]", { pub: "", call: "DVD CHR", status: "CHECKED IN" }) };
    if (m === "vg") return { total: 1, row: (i) => cinRow(i, "b180000" + i, "Tomodachi life : living the dream", { pub: "", call: "VG SWITCH TOM", status: "DUE 12-01-26" }) };
    return null;
  });
  const plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => [t.f, t.count, t.pages]), [["d", 3, 1], ["g", 1, 1]]);
  const d = await R.page(lib, plan[0], 1, ctx);
  assert.deepEqual(d.map((r) => [r.id, r.title, r.f, r.disc, r.avail]), [["b1900001", "Christy", "d", 0, 1], ["b1900002", "Christy", "d", 0, 1], ["b1900003", "Dune", "b", 0, 1]]);
  const g = await R.page(lib, plan[1], 1, ctx);
  assert.deepEqual(g.map((r) => [r.title, r.sub, r.f, r.plat, r.avail]), [["Tomodachi life", "living the dream", "g", "Switch", 0]]);
  assert.equal(await R.libraryName(lib, ctx), "Denton Public Library");
});

test("eiNetwork: a list cut at 32,000 is read in publication-year slices", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://catalog.einetwork.net/");
  const years = (da, db) => { let c = 0; for (let y = +da || 1900; y <= (+db || 2027); y++) c += y >= 2005 && y <= 2012 ? 4000 : y >= 1990 ? 500 : 0; return c; };
  const ctx = webpac(menu([["h", "DVD"], ["g", "Video"], ["3", "Blu-ray"]], "eiNetwork"), (m, da, db) => {
    if (m === "3") return { total: 120, header: `<tr><td>KEYWORDS (1-50 of 120)</td></tr>`, row: (i) => cinRow(i, "b300000" + i, "B " + i) };
    if (m !== "h") return null;
    const total = Math.min(32000, da || db ? years(da, db) : 99999);
    return { total, header: `<tr class="browseHeader"><td>KEYWORDS (1-50 of ${total})</td></tr>`, row: (i) => cinRow(i, "b" + (1000000 + i), "T " + i) };
  });
  const plan = await R.plan(lib, ctx);
  const d = plan.find((t) => t.f === "d");
  assert.equal(d.count, years("", ""), "every dated title is planned");
  assert.ok(d.parts.every((p) => p.count < 32000 && (p.da || p.db)), "each slice under the limit");
  assert.ok(ctx.notes.some((x) => /stops at 32000/.test(x)));
  assert.equal(plan.find((t) => t.f === "b").count, 120);
  // page numbers run through the slices in order; a slice's page carries its Da/Db in the browse key
  const p0 = d.parts[0], p1 = d.parts[1];
  const rows = await R.page(lib, d, p0.pages + 1, ctx);
  assert.equal(rows.length, Math.min(50, p1.count));
  const lastList = ctx.calls.filter((c) => !/record=/.test(c)).at(-1);
  assert.ok(lastList.includes(`X*&m=h&SORT=D&Da=${p1.da}&Db=${p1.db}&SUBKEY=*/1%2C${p1.count}%2C`), lastList);
});

test("coolcat and MARINet skins; a scoped link searches inside its scope", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://coolcat.org/search~S1/X");
  const ctx = webpac(menu([["x", "DVD"], ["v", "Videocassettes"]], "COOLcat Advanced Keyword Search"), (m) =>
    m === "x" ? { total: 2, row: (i) => coolRow(i, "b38578" + i, i === 1 ? "F marry kill / director, Laura Murphy." : "Köln 75") } : null);
  const plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => [t.f, t.count]), [["d", 2]]);
  assert.ok(ctx.calls.every((c) => c.includes("/search~S1")), "every request stays in scope 1");
  assert.ok(ctx.calls.some((c) => c.includes("searchscope=1")));
  const rows = await R.page(lib, plan[0], 1, ctx);
  assert.deepEqual(rows.map((r) => [r.id, r.title, r.disc, r.avail, !!r.cover]), [["b385781", "F marry kill", 2026, 0, true], ["b385782", "Köln 75", 2026, 0, true]]);
  assert.match(rows[0].cover, /\/MC\.GIF&client=sprgr.*upc=031398350132/);

  const mar = R.rowsOf(list("", [marRow(1, "b2698064", "Your Mother Your Mother Your Mother"), marRow(2, "b2684252", "", "3 holds on first copy returned of 2 copies"),
    marRow(3, "b2700686", "SHRINKING", "6 holds on first copy returned of 3 copies")]), "d");
  assert.deepEqual(mar.map((r) => [r.id, r.title, r.disc, r.holds, r.avail, r.cover]), [["b2698064", "Your Mother Your Mother Your Mother", 2021, 0, 0, ""], ["b2700686", "SHRINKING", 2021, 6, 0, ""]]);
});

test("a host that answers a bot wall or no menu fails plainly", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://walled.example.org/");
  const ctx = { log() {}, async fetch() { return { status: 200, ok: true, headers: { get: () => null }, async text() { return "<html><title>Just a moment...</title></html>"; } }; } };
  await assert.rejects(R.plan(lib, ctx), /no material type menu/);
  const ctx403 = { log() {}, async fetch() { return { status: 403, ok: false, headers: { get: () => null }, async text() { return "Forbidden"; } }; } };
  await assert.rejects(R.plan(R.libFromUrl("https://walled2.example.org/"), ctx403), /HTTP 403/);
});

// --- the "briefCiteTable" skin (Allegheny, Central Arkansas, Chapel Hill): the jacket is the library's own
// /bookjacket proxy, and the Syndetics cover is only in the link around it (12.18.26: these copies had no covers)
test("cover from the Syndetics link around a /bookjacket image", async () => {
  const R = await load();
  const row = (i, id, title, isbn) => `<tr class="briefCitRow">\n<td class="briefCite">\n<table width="100%" class="briefCiteTable">\n<tr>
<td valign="top" class="briefcitImageCellCHPL" width="19%">\n<strong>\n<a name='anchor_${i}'></a> ${i}\n.</strong>
${isbn ? `<a href="http://syndetics.com/index.aspx?isbn=${isbn}/LC.JPG&client=chplp&type=hw7" target="_parent">` : "<a>"}<img src="/bookjacket?recid=${id}&size=0" border="0" alt="book jacket"></a></td>
<td valign="top"><input type="checkbox" name="save" value="${id}" ><a href="/search?/X*&m=d&SORT=D/X*&m=d&SORT=D&SUBKEY=*/1%2C9%2C9%2CB/frameset&FF=X*&${i}%2C${i}%2C">${title}</a><br>Burbank : Studio, 2026<br></td></tr></table></td></tr>`;
  const rows = R.rowsOf(list("", [row(1, "b1694122", "It's never over, Jeff Buckley", "8769640186"), row(2, "b1694119", "No jacket here", "")]), "d");
  assert.deepEqual(rows.map((r) => [r.id, r.cover]), [["b1694122", "https://syndetics.com/index.aspx?isbn=8769640186/LC.JPG&client=chplp&type=hw7"], ["b1694119", ""]]);
});

test("Cincinnati: a UPC cut to 10 digits in the isbn slot gets the whole UPC from the record page", async () => {
  const R = await load();
  assert.equal(R.cutUpc("https://syndetics.com/index.aspx?isbn=8839298466/MC.GIF&client=513-369-3121&type=hw7"), "8839298466");
  assert.equal(R.cutUpc("https://syndetics.com/index.aspx?isbn=0306406152/MC.GIF&client=x"), "", "a real ISBN-10 stays");
  assert.equal(R.cutUpc("https://syndetics.com/index.aspx?isbn=8839298466/MC.GIF&client=x&upc=883929846672"), "");
  const rec = `<tr><td valign="top" width="20%"  class="bibInfoLabel">Standard No.</td>\n<td class="bibInfoData">\n883929846672 (set)</td></tr>
<tr><td valign="top" width="20%"  class="bibInfoLabel">Music No.</td>\n<td class="bibInfoData">\n3000102985 (set)</td></tr>`;
  assert.deepEqual(R.standardNos(rec), ["883929846672"]);
});

test("Pima County: the disc types sit in another menu; a catalog that ignores its menu is refused", async () => {
  const R = await load();
  const form = `<html><title>Pima</title><select name="b"><option value="a">Main</option></select><select name="f" size="5"><option value="p">DVD</option><option value="v">Video</option></select></html>`;
  const ctxWith = (limits) => ({ log() {}, calls: [], async fetch(url) { this.calls.push(url); return { status: 200, ok: true, async text() {
    return /SEARCH=/.test(url) ? `<input type="hidden" name="searchlimits" value="${limits}" /><td>KEYWORDS (1-50 of 7830)</td>` + Array.from({ length: 50 }, (_, i) => `<a name="anchor_${i + 1}"></a>`).join("") : form; } }; } });
  const good = ctxWith("f=p"), plan = await R.plan(R.libFromUrl("https://librarycatalog.pima.gov/search/X"), good);
  assert.deepEqual(plan.map((t) => [t.f, t.count, t.pages, t.parts[0].m]), [["d", 7830, 157, "f=p"]]);
  assert.ok(good.calls.some((c) => c.includes("&f=p&SORT=D")));
  await assert.rejects(R.plan(R.libFromUrl("https://other.example.gov/search/X"), ctxWith("")), /ignores its own format menu/);
});

test("only one type for every kind of video: titles whose copies say DVD or Blu-ray are kept (East Orange, 49-99 system)", async () => {
  const R = await load();
  const form = `<html><title>EO</title><select name="m"><option value="">ANY</option><option value="a">PRINTED MATL</option><option value="g">VIDEO/MOVIES</option></select></html>`;
  const row = (i, title, call) => `<tr class="briefcitRow"><td><a name='anchor_${i}'></a><input type="checkbox" name="save" value="b100000${i}"><a href="/search/X/frameset&FF=X*&${i}">${title}</a><br>Studio, c2022.
<table class="bibItems">${call ? `<tr class="bibItemsEntry"><td>Main Media</td><td>${call}</td><td>CHECK SHELF</td></tr>` : ""}</table></td></tr>`;
  const list = `KEYWORDS (1-5 of 5) entries 1-5` + [row(1, "Zootopia 2 (Motion picture : 2026)", "XDVD ZOO"), row(2, "The Batman [blu-ray videorecording]", "DVD BAT"), row(3, "Old tape", "VIDEO OLD"), row(4, "Kanopy film", ""), row(5, "Umma", "DVDNF UMM")].join("");
  const ctx = { log() {}, async fetch(url) { return { status: 200, ok: true, async text() { return /SEARCH=|browse/.test(url) ? list : form; } }; } };
  const lib = R.libFromUrl("https://eoran.iii.com/search/X"), plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => [t.f, t.count, t.parts[0].m, t.parts[0].mixed]), [["d", 5, "g", 1]]);
  assert.deepEqual((await R.page(lib, plan[0], 1, ctx)).map((r) => [r.id, r.f, r.title, r.avail]), [["b1000001", "d", "Zootopia 2", 1], ["b1000002", "b", "The Batman", 1], ["b1000005", "d", "Umma", 1]]);
});

test("Jefferson County, CO: a menu named F holds the m= codes; Richmond, BC: 'Movies and TV' is every kind of video", async () => {
  const R = await load();
  const form = `<html><title>J</title><select id="F" name="F" size="5"><option value="a">Book</option><option value="r">Blu-Ray</option><option value="u">Downloadable video</option><option value="w">DVD</option></select></html>`;
  const ctx = webpac(form, (m) => m === "w" ? { total: 60, row: (i) => cinRow(i, "b" + (2000000 + i), "T " + i) } : m === "r" ? { total: 2, row: (i) => cinRow(i, "b" + (3000000 + i), "B " + i) } : null);
  const plan = await R.plan(R.libFromUrl("https://sable.jefferson.lib.co.us"), ctx);
  assert.deepEqual(plan.map((t) => [t.f, t.count, t.parts[0].m]), [["b", 2, "r"], ["d", 60, "w"]]);
  assert.ok(!ctx.calls.some((c) => /[&?]F=/.test(c)), "F= is never sent");
  const rich = webpac(menu([["a", "Book"], ["g", "Movies and TV"], ["m", "Video Game"], ["x", "eVideo"]]), (m) => m === "g" ? { total: 2, row: (i) => i === 1 ? cinRow(1, "b1000001", "Heat") : cinRow(2, "b1000002", "A hoopla film", { call: "", media: "Film" , loc: "Online"}) } : null);
  const lib = R.libFromUrl("https://sierra.yourlibrary.ca"), p = await R.plan(lib, rich);
  assert.deepEqual(p.map((t) => [t.f, t.parts[0].m, t.parts[0].mixed]), [["d", "g", 1]]);
  const got = await R.page(lib, p[0], 1, rich);
  assert.deepEqual(got.map((r) => r.id), ["b1000001"], "a streaming title is no disc");
  assert.equal(got.left, 1, "and it's taken off the number of titles the copier expects");
});

test("Cambridge, ON: the menu's DVD type answers picture books, the discs are under Video", async () => {
  const R = await load();
  const row = (i, id, title, alt) => `<tr class="briefCitRow"><td><a name='anchor_${i}'></a><a href="/search/X*/requestbrowse~${id}&FF=X*">hold</a><img src="https://secure.syndetics.com/index.aspx?isbn=9781510784048/sc.gif&client=clibp" alt="book jacket">
<a href="/search/X/frameset&FF=X*&${i}">${title}</a><br>2027<br><img src="/screens/x.gif" alt="${alt}"></td></tr>`;
  const ctx = webpac(menu([["a", "Book"], ["f", "DVD"], ["g", "Video"]]), (m) => m === "f" ? { total: 60, row: (i) => row(i, "b" + (1800000 + i), "Picture story " + i, "CHILDREN'S PICTURE BOOK") }
    : m === "g" ? { total: 55, row: (i) => row(i, "b" + (1900000 + i), "Film " + i + " [dvd] / Director", "") } : null);
  const lib = R.libFromUrl("https://search.ideaexchange.org"), plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => [t.f, t.count, t.parts.map((p) => [p.m, p.mixed])]), [["d", 55, [["g", 1]]]]);
  assert.equal((await R.page(lib, plan[0], 1, ctx)).length, 50);
  // a real DVD list whose rows only carry a book jacket picture is left as it is
  const plain = webpac(menu([["f", "DVD"], ["g", "Video"]]), (m) => m === "f" ? { total: 60, row: (i) => row(i, "b" + (1800000 + i), "Film " + i, "") } : null);
  assert.deepEqual((await R.plan(R.libFromUrl("https://other.example.org"), plain)).map((t) => [t.count, t.parts[0].m, t.parts[0].mixed]), [[60, "f", undefined]]);
});

test("Las Vegas: Blu-rays by their hidden code, covers from the Content Cafe disc number", async () => {
  const R = await load();
  const row = (i, id, title, key, media) => `<div class="briefcitEntry"><div class="briefcitEntryNum"><a name='anchor_${i}'></a> ${i}</div>
<a href="http://contentcafe2.btol.com/ContentCafeClient/ContentCafe.aspx?UserID=X&Password=Y&ItemKey=${key}&Options=N"><img src="/bookjacket?recid=${id}&size=0"></a><br />${media}
<span class="briefcitTitle"><a href="/search~S12?/X*/frameset&FF=X*&${i}">${title}</a></span><br />2026<a href="/search?save=${id}">add</a></div>`;
  const ctx = webpac("<html><title>Las Vegas</title></html>", (m) => m === "q" ? { total: 60, row: (i) => row(i, "b" + (3000000 + i), "Film " + i, "810162287573", "BLU-RAY") }
    : m === "g" ? { total: 60, row: (i) => row(i, "b" + (3200000 + i), "Show " + i, i % 2 ? "9798886074222" : "", "DVDS") } : null);
  const lib = R.libFromUrl("https://ilsdb.lvccld.org"), plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => [t.f, t.parts[0].m]), [["b", "q"], ["d", "g"]]);
  const [b, d] = await Promise.all(plan.map((t) => R.page(lib, t, 1, ctx)));
  assert.equal(b[0].cover, "https://secure.syndetics.com/index.aspx?isbn=/MC.GIF&client=lvcclibdist&upc=810162287573");
  assert.equal(d[0].cover, "https://secure.syndetics.com/index.aspx?isbn=9798886074222/MC.GIF&client=lvcclibdist&upc=");
  assert.equal(d[1].cover, "");
});

test("Yolo County: the whole disc number sits under the label ISBN", async () => {
  const R = await load();
  const rec = `<tr><td valign="top" width="20%"  class="bibInfoLabel">ISBN</td>\n<td class="bibInfoData">\n031398351078 </td></tr>`;
  assert.deepEqual(R.standardNos(rec), ["031398351078"]);
  assert.deepEqual(R.standardNos(rec.replace("031398351078", "0306406152")), [], "a book's ISBN-10 is no disc number");
});
