// The keep-the-better-copy guard in crawl.mjs (12.18.26): a new copy with fewer covers or far fewer titles never replaces the published one.
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import zlib from "node:zlib";
const src = fs.readFileSync(new URL("../crawl.mjs", import.meta.url), "utf8");
const block = (src.slice(src.indexOf("const digits = v =>"), src.indexOf("function seedCovers(")) +
  src.slice(src.indexOf("const GUARD_COVER_DROP"), src.indexOf("function publishMirror("))).replace("import.meta.url", '"file:///none"');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "guard-")); fs.mkdirSync(path.join(OUT, "snap"));
const status = { libraries: {} }, logs = [];
const { guardCopy } = new Function("fs", "path", "zlib", "OUT", "status", "log", "readJson", block + "; return { guardCopy };")(fs, path, zlib, OUT, status, m => logs.push(m), () => ({}));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "  pass: " : "  FAIL: ") + m); };
const row = (id, c) => [id, "T" + id, "", "b", "", c, 1, 0, "", 0, "", 0, 0, "", 0];
const put = (slug, rows, sc = "cl") => fs.writeFileSync(path.join(OUT, "snap", slug + ".json.gz"), zlib.gzipSync(JSON.stringify({ sc, rows })));
const many = (n, c, p = "r") => Array.from({ length: n }, (_, i) => row(p + i, typeof c === "function" ? c(i) : c));
put("a", many(100, "~9780000000001~~"));
// 1) the catalog dropped every cover: each title keeps its old cover, so the copy passes
let rows = many(100, "");
ok(guardCopy("a", rows, "cl") === null && rows.every(r => r[5]), "titles that lost their cover keep the old one");
// 2) new titles without covers drag the share down 36 points: refused and flagged
ok(/covers on 64%/.test(guardCopy("a", many(125, i => i < 80 ? "~9780000000001~~" : "", "n"), "cl") || "") && !!status.guard?.a, "a copy with far fewer covers is refused and flagged");
// 3) far fewer titles: refused, unless the caller already judged the title count
ok(/40 titles/.test(guardCopy("a", many(40, ""), "cl") || ""), "a copy with 40% of the titles is refused");
ok(guardCopy("a", many(40, ""), "cl", { titles: false }) === null, "titles: false leaves the count to validate()");
// 4) a dead link the repair blanked on purpose (Encore, no Syndetics client) is not a lost cover
put("b", many(50, "https://x.org/iii/encore/home?service=BibImage&isxn=", "e"), "");
ok(guardCopy("b", many(50, "", "e"), "") === null, "blanking links that load nothing is allowed");
// 5) a good copy clears the flag; a first copy always publishes
ok(guardCopy("a", many(100, "~9780000000001~~"), "cl") === null && !status.guard.a, "a good copy clears the flag");
ok(guardCopy("new", [row("x", "")], "cl") === null, "a first copy always publishes");
// 6) a library with no Syndetics client of its own whose covers are whole links (Enterprise): those are kept too
put("ent", many(100, "https://secure.syndetics.com/index.aspx?isbn=9780000000001/MC.GIF&client=ohio"), "");
rows = many(100, i => i < 50 ? "" : "https://secure.syndetics.com/index.aspx?isbn=9780000000001/MC.GIF&client=ohio");
ok(guardCopy("ent", rows, "") === null && rows.every(r => r[5]), "whole cover links are kept without a Syndetics client");
put("big", many(100, i => i < 96 ? "~9780000000001~~" : ""));
ok(guardCopy("big", [...many(100, i => i < 96 ? "~9780000000001~~" : ""), ...many(90, i => i < 77 ? "~9780000000001~~" : "", "n")], "cl") === null, "nearly twice the titles with covers on 91% replaces a smaller copy with 96%");
put("mid", many(100, i => i < 88 ? "~9780000000001~~" : ""));
const grown = (covers) => [...many(100, i => i < 88 ? "~9780000000001~~" : ""), ...many(15, i => i < covers ? "~9780000000001~~" : "", "n")];
ok(guardCopy("mid", grown(6), "cl") === null, "15% more titles and more covers in all replaces the older copy (Poudre River)");
ok(/covers on/.test(guardCopy("mid", many(105, i => i < 84 ? "~9780000000001~~" : "", "z"), "cl") || ""), "hardly bigger with fewer covers is still refused");
// one failed shelf question made every disc look checked out (Staffordshire, 12.22.26)
const out = many(100, "~9780000000001~~").map(r => [...r.slice(0, 6), 0, ...r.slice(7)]);
put("shelf", many(100, "~9780000000001~~"));
ok(/on the shelf/.test(guardCopy("shelf", out, "cl", { titles: false }) || ""), "a copy where nothing is on the shelf any more is refused");
ok(guardCopy("shelf", out, "cl", { shelf: false }) === null, "a library that moves to its own catalog may lose its shelf status");
put("never", out); ok(guardCopy("never", out, "cl") === null, "a catalog that never showed shelf status still publishes");
// the rating check: English IMDb titles fit a German or Spanish shelf less well
const floor = new Function(src.slice(src.indexOf("const NOT_ENGLISH"), src.indexOf("async function finishLibrary(")) + "; return ratedFloor;")();
ok(["open.www5.stadtbibliothek-reutlingen.de", "koha.sb-heilbronn.lmscloud.net", "sierra.aladi.diba.cat", "enterprise.biblio.ville.sainte-julie.qc.ca_default"].every(s => floor(s) === 0.12), "non-English libraries get the lower rating bar");
ok(["sierra.search.ideaexchange.org", "polaris.pac.sals.edu_72-1033-0-0-3", "polaris.catalogue.sasklibraries.ca", "vega.gwin.na2.iiivega.com"].every(s => floor(s) === 0.25), "English ones keep theirs");
const tidyName = new Function(src.slice(src.indexOf("const MARKS ="), src.indexOf("const nameField")) + "; return tidyName;")();
ok(tidyName("Calexico Libraries Online              / All Locations") === "Calexico Libraries Online" && tidyName("Alad&iacute;. Catalog") === "Aladí. Catalog" && tidyName("Wynne /  Cross County Library") === "Wynne / Cross County Library", "library names are tidied");
ok(["Home Room", "Home Page", "BENTO", "DCL_", "MCML_ALL"].every(n => tidyName(n) === "") && tidyName("Home Township Library") === "Home Township Library" && tidyName("Main Street Library") === "Main Street Library", "a page's name is not a library's name");
{
  const noShelf = new Function(src.match(/const noShelf = .*/)[0] + "; return noShelf;")(), rows = (n, on) => Array.from({ length: n }, (_, i) => ["i" + i, "T", "", "d", 2001, "", i < on ? 1 : 0]);
  ok(noShelf(rows(28050, 4)) && noShelf(rows(5552, 5)) && noShelf(rows(60, 0)), "a handful on the shelf out of thousands is no shelf status (Eastern Shore MD, Fairfax VA)");
  ok(!noShelf(rows(4312, 30)) && !noShelf(rows(60, 1)) && !noShelf(rows(20, 0)), "a small branch's shelf and a tiny library keep theirs");
}
// 12) pages went missing on the way (Eastern Shore MD, 12.28.26): the catalog still counts what the published copy has
{
  const { validate } = new Function("RETRY", "GUARD_ACCEPT", src.slice(src.indexOf("function validate("), src.indexOf("// the name goes into the copy too")) + "; return { validate };")({}, { accepted: "on purpose" });
  const v = (got, count, had, slug = "x") => validate(many(got, ""), { slug, rec: "r", fmts: { d: { count } } }, had ? { total: had } : undefined).join();
  ok(/1925 titles arrived of 2808/.test(v(1925, 2808, 2805)), "a copy that lost a third of its pages is refused");
  ok(!v(2790, 2808, 2805) && !v(1925, 1930, 2805), "a whole copy passes, and so does a catalog that really shrank");
  const mix = (got, left) => validate(many(got, ""), { slug: "x", rec: "r", fmts: { d: { count: 13140 }, g: { count: 654 } }, left: { d: left } }).join();
  ok(/only 3879 unique titles for a catalog of 13794/.test(mix(3879, 0)) && !mix(3879, 9900), "Richmond BC: tapes and streaming titles that were left out don't count as missing");
  ok(/only 700 unique/.test(mix(700, 13000)), "a reader that no longer recognizes discs is still refused");
  ok(!v(1500, 3000, 1550) && !v(1925, 2808, 0) && !v(1925, 2808, 2805, "accepted"), "overlapping formats, a first copy and guard-accept.json pass");
}
console.log(`${pass} passed, ${fail} failed`); fs.rmSync(OUT, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
