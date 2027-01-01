// Published mirror copies are repaired from the seeds at the start of a slice: covers, genre tags, "no shelf status".
//   node test/repair-mirror.mjs
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import zlib from "node:zlib";
const src = fs.readFileSync(new URL("../crawl.mjs", import.meta.url), "utf8");
const docs = src.slice(src.indexOf("const DOC_VOTES"), src.indexOf("// all: every row gets IMDb"));
const block = "const isReader = id => id.includes(\".\");" + docs + src.slice(src.indexOf("const digits = v =>"), src.indexOf("// ---- keep the better copy")).replaceAll("import.meta.url", "BASE");
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "mir-")); fs.mkdirSync(path.join(OUT, "snap")); fs.mkdirSync(path.join(OUT, "seed/tags"), { recursive: true });
const index = { a: {}, b: {} }, writeAtomic = (p, d) => fs.writeFileSync(p, d);
let reads = 0;
const trackedFs = { ...fs, readFileSync(...args) { reads++; return fs.readFileSync(...args); } };
const { repairMirror, dropFalseDocs } = new Function("fs", "path", "zlib", "OUT", "DRY", "index", "log", "writeAtomic", "MIRRORS", "publishedCopy", "BASE", block.replace("function isbn10ok", "function isbn10ok") + (block.includes("function isbn10ok") ? "" : src.match(/function isbn10ok.*\r?\n/)[0]) + "; return { repairMirror, dropFalseDocs };")
  (trackedFs, path, zlib, OUT, false, index, () => {}, writeAtomic, { nm: { reader: "polaris.nm", prefix: "S1C" } }, k => { try { return get(k); } catch { return null; } }, "file:///" + OUT.replace(/\\/g, "/").replace(/^\//, "") + "/crawl.mjs");
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "  pass: " : "  FAIL: ") + m); };
const row = (i, on) => ["S1C" + i, "T" + i, "", "d", 2001, "", on, 0, i ? "drama" : "", 0, "", 0, 0, "", 0];
const put = (k, on) => fs.writeFileSync(path.join(OUT, "snap", k + ".json.gz"), zlib.gzipSync(JSON.stringify({ ver: 1, finished: 1, sc: "c", src: "sierra", rows: Array.from({ length: 60 }, (_, i) => row(i, on(i))) })));
const get = k => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(OUT, "snap", k + ".json.gz"))));
fs.writeFileSync(path.join(OUT, "seed/tags/a.json.gz"), zlib.gzipSync(JSON.stringify({ S1C0: "foreign,tv", S1C1: "foreign,drama" })));
{ // 4K discs and coded letters (nomad-library #20)
  const sh = src.slice(src.indexOf("const UHD ="), src.indexOf("function shapeReader("));
  const { is4K, plain } = new Function(sh + "; return { is4K, plain };")();
  ok(is4K({ title: "Dune", raw: "Dune (4K Ultra HD)" }) && is4K({ title: "Arco", type: "4K UHD" }) && is4K({ title: "Heat", raw: "Heat [4K UHD + Blu-ray]" }), "4K in the title line or the type's name marks the disc");
  ok(!is4K({ title: "Ran", raw: "Ran | New 4K digital restoration" }) && !is4K({ title: "Ran", type: "Blu-ray/4K" }) && !is4K({ title: "Ran", raw: "Ran [blu-ray]" }), "a 4K restoration, a shared type or a plain Blu-ray doesn't");
  ok(plain("Napping &#x59EB; &amp; &#233;") === "Napping \u59EB & \u00e9", "coded letters become letters");
}
{ // books listed as games
  const { dropFalseGames } = new Function(src.slice(src.indexOf("function dropFalseGames"), src.indexOf("function validate(")) + "; return { dropFalseGames };")();
  const mk = (d, g) => [...Array.from({ length: d }, () => [0, 0, 0, "d"]), ...Array.from({ length: g }, () => [0, 0, 0, "g"])];
  const A = mk(20000, 100000), B = mk(110000, 7519);
  ok(dropFalseGames(A) === 100000 && A.length === 20000, "100,000 'games' are the whole catalog: left out");
  ok(dropFalseGames(B) === 0 && B.length === 117519, "Ohio's 7,519 games are real");
}
{ // false documentaries (nomad-library #56)
  const film = (i, sub, votes, g, id) => ["S1C" + i, "T", sub, "d", 2005, "", 1, 0, g, 0, "", 8, votes, id, 2004], G = { 1: "cd", 2: "o", 3: "d" };
  const R = [film(0, "", 9e5, "comedy,documentary", "tt0000001"), film(1, "Special edition", 9e5, "documentary", "tt0000003"), film(2, "Beyond the movie", 9e5, "documentary", "tt0000001"), film(3, "", 9e5, "documentary", "tt0000002"), film(4, "", 900, "documentary", "tt0000001")];
  ok(dropFalseDocs(R, G) === 2 && R.map(r => r[8]).join("|") === "comedy||documentary|documentary|documentary", "a famous feature film is not a documentary; a real one, a 'making of' and an unsure match keep the tag (#56)");
}
ok(repairMirror("a") === 0 && reads === 0, "a missing mirror copy skips both seed files");
put("a", () => 0); put("b", i => i === 7 ? 1 : 0);
ok(repairMirror("a") > 0, "a copy with lost tags and no shelf status is repaired");
ok(get("a").rows[0][8] === "foreign,tv" && get("a").rows[1][8] === "drama,foreign", "genre tags come back without repeats");
ok(get("a").na === 1, "not one title on the shelf: the copy says it has no shelf status (#110)");
ok(get("a").finished === 1 && get("a").ver > 1, "its date still says when the catalog was read, its version moved on");
ok(repairMirror("a") === 0, "a repaired copy is left alone the next time");
ok(repairMirror("b") === 0 && !get("b").na, "a copy with a title on the shelf keeps its shelf status");
{ // Newmarket: no account of ours, covers blanked by the 12.18 repair, still in its own catalog's copy
  const link = "https://contentcafe2.btol.com/ContentCafe/Jacket.aspx?Return=1&Type=S&Value=191329294680&userID=NEWM&password=x";
  const mk = (k, f) => fs.writeFileSync(path.join(OUT, "snap", k + ".json.gz"), zlib.gzipSync(JSON.stringify({ ver: 1, finished: 1, sc: "", rows: Array.from({ length: 60 }, (_, i) => f(row(i, 1), i)) })));
  index.nm = {}; mk("nm", (r, i) => { r[5] = i === 3 ? "https://x.org/themes/shared/1x1.gif" : ""; return r; }); mk("polaris.nm", r => { r[0] = r[0].slice(3); r[5] = link; return r; });
  repairMirror("nm"); ok(get("nm").rows.every(r => r[5] === link), "blanked covers come back from the library's own catalog copy");
  ok(repairMirror("nm") === 0, "once");
}
console.log(`${pass} passed, ${fail} failed`); fs.rmSync(OUT, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
