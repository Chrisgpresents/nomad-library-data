// mirrors.json "keep": titles of a format the reader can't find stay in the copy, with their own older date (Las Vegas games, 12.20.26)
//   node test/keep-format.mjs
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import zlib from "node:zlib";
const src = fs.readFileSync(new URL("../crawl.mjs", import.meta.url), "utf8"), cut = (a, b) => src.slice(src.indexOf(a), src.indexOf(b));
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "keep-")); fs.mkdirSync(path.join(OUT, "snap"));
const index = { lv: {}, no: {} }, status = { libraries: {} }, MIRRORS = { lv: { reader: "sierra.x", prefix: "S1C", strip: "^b", keep: "g" }, no: { reader: "sierra.x", prefix: "S1C", strip: "^b" } };
const body = (cut("const digits = v =>", "// ---- one shared catalog, many libraries")).replaceAll("import.meta.url", '"file:///none/x"');
const { publishMirror } = new Function("fs", "path", "zlib", "OUT", "DRY", "index", "status", "log", "writeAtomic", "MIRRORS", "names", "readJson", "isReader", "MIRROR_MIN_KEPT", "MIRROR_MAX_SIZE", "isbn10ok", "dropFalseDocs", "imdbGenres", body.replace(/^function isbn10ok.*$/m, "") + "; return { publishMirror };")
  (fs, path, zlib, OUT, false, index, status, () => {}, (p, d) => fs.writeFileSync(p, d), MIRRORS, new Map(), () => ({}), id => id.includes("."), 0.8, 1.6, () => true, () => 0, {});
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "  pass: " : "  FAIL: ") + m); };
const row = (id, f) => [id, "T" + id, "", f, 2001, "~~012345678905~", 1, 0, "", 0, "", 0, 0, "", 0];
const get = k => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(OUT, "snap", k + ".json.gz"))));
const old = [...Array.from({ length: 90 }, (_, i) => row("S1C" + i, "d")), ...Array.from({ length: 10 }, (_, i) => row("S1C" + (500 + i), "g"))];
for (const k of ["lv", "no"]) fs.writeFileSync(path.join(OUT, "snap", k + ".json.gz"), zlib.gzipSync(JSON.stringify({ finished: 200, full: 100, sc: "c", rows: old })));
const fresh = Array.from({ length: 95 }, (_, i) => row("b" + i, "d"));
for (const [k, n] of [["lv", 105], ["no", 95]]) { publishMirror(k, fresh, 1000); ok(get(k).rows.length === n, `${k}: ${get(k).rows.length} titles`); }
let d = get("lv"); ok(d.full === 100 && d.finished === 1000 && JSON.stringify(d.adds) === "[[1000,95]]", "the kept games say when they were read, the rest is new");
ok(get("no").full === 1000 && !get("no").adds, "without keep nothing changes");
publishMirror("lv", fresh, 2000); d = get("lv"); ok(d.rows.length === 105 && d.full === 100 && d.adds[0][0] === 2000, "the next refresh keeps them once, same old date");
publishMirror("lv", [...fresh, row("b505", "g")], 3000); ok(get("lv").rows.length === 105, "a game the catalog does list is not doubled");
// "moved": a library that changed systems has new record numbers; its discs are matched by barcode, then title and format (Collegedale TN, 12.30.26)
const cov = u => `https://content.chilifresh.com/?isbn=&upc=${u}&issn=&size=S`, syn = u => `https://syndetics.com/index.aspx?isbn=${u}/MC.GIF&client=x&upc=${u}&type=unbound`;
const was = Array.from({ length: 100 }, (_, i) => ["9" + i, "Film " + i, "", "d", 2001, i < 50 ? cov(786936000000 + i) : "", 1, 0, "tag" + i, 0, "", 0, 0, "", 0]);
const now = Array.from({ length: 95 }, (_, i) => [String(i + 950), i < 50 ? "Renamed " + i : "Film " + i, "", "d", 2001, i < 50 ? syn(786936000000 + i) : "", 1, 0, "", 0, "", 0, 0, "", 0]);
const move = (k, rows, more = {}) => {
  MIRRORS[k] = { reader: "atriuum.x", prefix: "", moved: true, ...more }; index[k] = {}; index["atriuum.x"] = { rec: "https://new/{id}" };
  fs.writeFileSync(path.join(OUT, "snap", k + ".json.gz"), zlib.gzipSync(JSON.stringify({ finished: 200, rec: "https://old/{id}", rows: was })));
  return publishMirror(k, rows, 1000);
};
ok(move("polaris.a", now) === true && get("polaris.a").rows.length === 95 && get("polaris.a").rec === "https://new/{id}", "a moved library is filled from its new catalog, with the new links");
d = get("polaris.a"); ok(d.rows.every((r, i) => r[8] === "tag" + i), "each disc keeps its own tags, also where an old number is now another disc's");
ok(status.mirrors["polaris.a"].state === "proven" && status.mirrors["polaris.a"].kept === 0.95, "the 80% proof counts the matched discs");
ok(move("polaris.b", now.slice(0, 70)) === false && get("polaris.b").rows.length === 100, "a new catalog with 70% of the discs is refused, the old copy stays");
ok(move("polaris.c", now, { moved: false }) === false, "without \"moved\" other record numbers are refused as before");
publishMirror("polaris.a", now.map(r => [...r]), 2000); ok(get("polaris.a").finished === 2000 && get("polaris.a").rows[7][8] === "tag7", "the next refresh works by number again");
console.log(`${pass} passed, ${fail} failed`); fs.rmSync(OUT, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
