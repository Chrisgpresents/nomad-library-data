// Libraries that open one shared catalog: one is read and fills the others, and only when they really are the same shelf.
//   node --test test/twins.mjs
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import zlib from "node:zlib";
import { spawn } from "node:child_process"; import http from "node:http"; import { fileURLToPath } from "node:url";
import { compare, isTwin, stillTwin, leaders, findTwins, familyOf, withHand } from "../twins.mjs";

const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
const rows = (n, on, p = "") => Array.from({ length: n }, (_, i) => [p + "k" + i, "T" + i, "", "d", 2001, "https://c/x.jpg", on(i) ? 1 : 0, 0, "", 0, "", 0, 0, "", 0]);
const base = rows(2000, () => rnd() < 0.9);
const drift = base.map((r, i) => i % 60 ? r : [...r.slice(0, 6), r[6] ? 0 : 1, ...r.slice(7)]);       // a few days of loans

test("same titles and same shelf are twins; days of loans don't matter", () => { assert.ok(isTwin(compare(base, drift))); });
test("same titles but each branch's own shelf status are not twins, however many titles are in", () => {
  assert.ok(!isTwin(compare(base, rows(2000, () => rnd() < 0.1))));
  const a = rows(2000, () => rnd() < 0.97), b = rows(2000, () => rnd() < 0.97);                      // agree on 94% by chance alone
  assert.ok(!isTwin(compare(a, b)), JSON.stringify(compare(a, b)));
  assert.ok(!stillTwin(compare(a, b)));
});
test("a member library's smaller shelf is not a twin of the whole catalog", () => { assert.ok(!isTwin(compare(base, base.slice(0, 1500)))); });
test("groups kept by hand join the ones found, each library in one group, the lead first", () => {
  assert.deepEqual(withHand([["a", "b"], ["c", "d"]], [["a", "x"], ["y", "z"]]), [["c", "d"], ["a", "b", "x"], ["y", "z"]]);
  const T = JSON.parse(fs.readFileSync(new URL("../twins.json", import.meta.url), "utf8")), H = JSON.parse(fs.readFileSync(new URL("../twins-hand.json", import.meta.url), "utf8"));
  assert.equal(new Set(T.flat()).size, T.flat().length);
  for (const h of H) assert.ok(T.some(g => h.every(id => g.includes(id))), "twins.json misses " + h);
});
test("groups stay inside one address; the first healthy member is read for the others", () => {
  const C = { "e.x.org_a": base, "e.x.org_b": drift, "e.x.org_c": rows(2000, () => rnd() < 0.1), "e.y.org_a": base };
  const g = findTwins(Object.keys(C), id => C[id]);
  assert.deepEqual(g, [["e.x.org_a", "e.x.org_b"]]);
  const index = { "e.x.org_a": {}, "e.x.org_b": {} };
  assert.deepEqual([...leaders(g, { index })], [["e.x.org_b", "e.x.org_a"]]);
  assert.deepEqual([...leaders(g, { index, broken: id => id === "e.x.org_a" })], [["e.x.org_a", "e.x.org_b"]]);
  assert.deepEqual([...leaders(g, { index: { ...index, "e.x.org_b": { solo: 1 } } })], []);
});
test("Vega members of one consortium have their own addresses and are compared too, by the same proof", () => {
  assert.equal(familyOf("vega.ell-nls.na.iiivega.com"), "vega.nls.na.iiivega.com"); assert.equal(familyOf("vega.nls.na.iiivega.com"), "vega.nls.na.iiivega.com");
  assert.equal(familyOf("enterprise.x-y.example.org_a"), "enterprise.x-y.example.org");
  const C = { "vega.a-nls.na.iiivega.com": base, "vega.b-nls.na.iiivega.com": drift, "vega.c-nls.na.iiivega.com": rows(2000, () => rnd() < 0.1), "vega.d-nls.na5.iiivega.com": base, "vega.e-berg.na.iiivega.com": base };
  assert.deepEqual(findTwins(Object.keys(C), id => C[id]), [["vega.a-nls.na.iiivega.com", "vega.b-nls.na.iiivega.com"]]);
});
test("a slice fills the other libraries from the newer copy and asks their catalog nothing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "twin-")), snap = path.join(dir, "out/snap"), now = Date.now(); fs.mkdirSync(snap, { recursive: true });
  const ids = ["a", "b", "c"].map(x => "enterprise.x.example.org_" + x), days = [0.1, 9, 9], index = {};
  ids.forEach((id, i) => {
    const finished = now - days[i] * 864e5, rec = `https://x.example.org/client/en_US/${id.slice(-1)}/{id}`;
    fs.writeFileSync(path.join(snap, id + ".json.gz"), zlib.gzipSync(JSON.stringify({ ver: finished, finished, total: 2000, sc: "", rec, sys: "enterprise", rows: i ? base : drift })));
    index[id] = { name: "Lib " + id.slice(-1), rec, sys: "enterprise", url: rec, finished, total: 2000 };
  });
  fs.writeFileSync(path.join(snap, "index.json"), JSON.stringify(index)); fs.writeFileSync(path.join(dir, "twins.json"), JSON.stringify([ids]));
  const asked = [], site = http.createServer((q, s) => { asked.push(q.url); s.writeHead(200, { "content-type": "application/json" }); s.end(q.url === "/api/want" ? '{"wanted":[]}' : "{}"); }).listen(0);
  await new Promise(r => site.on("listening", r));
  const log = await new Promise(done => { let o = ""; const p = spawn(process.execPath, [fileURLToPath(new URL("../crawl.mjs", import.meta.url)), "--out", path.join(dir, "out"), "--state", path.join(dir, "state")],
    { env: { ...process.env, SITE_BASE: `http://127.0.0.1:${site.address().port}`, TWINS_FILE: path.join(dir, "twins.json"), REFRESH_ANYTIME: "1", GW_BURST: "0" } }); p.stdout.on("data", x => o += x); p.stderr.on("data", x => o += x); p.on("close", c => done(`${o}\nexit ${c}`)); });
  site.close();
  assert.match(log, /filled 2 libraries/); assert.match(log, /exit 0/); assert.match(log, /, 0 to work on/);
  const ix = JSON.parse(fs.readFileSync(path.join(snap, "index.json")));
  for (const id of ids.slice(1)) {
    const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(snap, id + ".json.gz"))));
    assert.equal(d.finished, index[ids[0]].finished, "dated as the copy it came from"); assert.equal(d.rec, index[id].rec, "its own record links");
    assert.deepEqual(d.rows.map(r => r[6]), drift.map(r => r[6])); assert.equal(ix[id].via, ids[0]); assert.equal(ix[id].own, index[id].finished); assert.equal(ix[id].name, index[id].name);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
test("a library that switched Encore off gets its shelf from its classic catalog, under the id visitors already saved (nomad-library #29)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "enc-")), snap = path.join(dir, "out/snap"), now = Date.now(); fs.mkdirSync(snap, { recursive: true });
  const id = "sierra.catalog.npl.org", rec = "https://catalog.npl.org/record={id}", mine = base.map(r => [...r.slice(0, 5), "https://secure.syndetics.com/index.aspx?isbn=9780000000001/MC.GIF&client=npl", ...r.slice(6)]);
  fs.writeFileSync(path.join(snap, id + ".json.gz"), zlib.gzipSync(JSON.stringify({ ver: now, finished: now, total: 2000, sc: "", rec, sys: "sierra", rows: mine })));
  fs.writeFileSync(path.join(snap, "index.json"), JSON.stringify({ [id]: { name: "Newark", rec, sys: "sierra", url: "https://catalog.npl.org/search/X", finished: now, total: 2000 } }));
  const site = http.createServer((q, s) => { s.writeHead(200, { "content-type": "application/json" }); s.end(q.url === "/api/want" ? '{"wanted":[["encore.catalog.npl.org","Newark Public Library",1,"https://catalog.npl.org/iii/encore/"]]}' : "{}"); }).listen(0);
  await new Promise(r => site.on("listening", r));
  const log = await new Promise(done => { let o = ""; const p = spawn(process.execPath, [fileURLToPath(new URL("../crawl.mjs", import.meta.url)), "--out", path.join(dir, "out"), "--state", path.join(dir, "state")],
    { env: { ...process.env, SITE_BASE: `http://127.0.0.1:${site.address().port}`, GW_BURST: "0" } }); p.stdout.on("data", x => o += x); p.stderr.on("data", x => o += x); p.on("close", c => done(`${o}\nexit ${c}`)); });
  site.close();
  assert.match(log, /exit 0/); assert.match(log, /, 0 to work on/);
  const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(snap, "encore.catalog.npl.org.json.gz"))));
  assert.equal(d.rec, rec); assert.equal(d.rows.length, 2000); assert.equal(d.rows[0][0], "k0"); assert.equal(d.rows[0][5], mine[0][5]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the one that's read shows hold counts if any does, a fill never wipes them, and restore.json puts a better copy back once", async () => {
  const held = base.map((r, i) => [...r.slice(0, 7), i % 10 ? 0 : 3, ...r.slice(8)]);
  const C = { "polaris.h.org_1": [...base, ["x" + 1, "T", "", "d", 2001, "", 1, 0, "", 0, "", 0, 0, "", 0]], "polaris.h.org_2": held };
  assert.deepEqual(findTwins(Object.keys(C), id => C[id]), [["polaris.h.org_2", "polaris.h.org_1"]]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rest-")), snap = path.join(dir, "out/snap"), now = Date.now(); fs.mkdirSync(snap, { recursive: true });
  const ids = ["a", "b", "c", "d"].map(x => "enterprise.r.example.org_" + x), index = {}, copy = (finished, rows) => ({ ver: finished, finished, total: rows.length, sc: "", rec: "https://r.example.org/{id}", sys: "enterprise", rows });
  const put = (id, finished, rows) => { fs.writeFileSync(path.join(snap, id + ".json.gz"), zlib.gzipSync(JSON.stringify(copy(finished, rows)))); index[id] = { name: id, rec: "https://r.example.org/{id}", sys: "enterprise", finished, total: rows.length }; };
  const bad = now - 36e5, was = now - 5 * 36e5;
  put(ids[0], bad, base); put(ids[1], was, held); put(ids[2], bad, base.slice(0, 400)); put(ids[3], bad, base);
  fs.writeFileSync(path.join(snap, "index.json"), JSON.stringify(index)); fs.writeFileSync(path.join(dir, "twins.json"), JSON.stringify([[ids[0], ids[1]]]));
  const good = zlib.gzipSync(JSON.stringify(copy(was, held))); let sent = 0;
  const site = http.createServer((q, s) => { if (q.url === "/good.json.gz") { sent++; s.writeHead(200, { "content-type": "application/gzip" }); return s.end(good); } s.writeHead(200, { "content-type": "application/json" }); s.end(q.url === "/api/want" ? '{"wanted":[]}' : "{}"); }).listen(0);
  await new Promise(r => site.on("listening", r));
  const at = `http://127.0.0.1:${site.address().port}`;
  fs.writeFileSync(path.join(dir, "restore.json"), JSON.stringify({ [ids[2]]: { bad, from: at + "/good.json.gz" }, [ids[3]]: { bad, from: at + "/good.json.gz", only: "holds" } }));
  const run = () => new Promise(done => { let o = ""; const p = spawn(process.execPath, [fileURLToPath(new URL("../crawl.mjs", import.meta.url)), "--out", path.join(dir, "out"), "--state", path.join(dir, "state")],
    { env: { ...process.env, SITE_BASE: at, TWINS_FILE: path.join(dir, "twins.json"), RESTORE_FILE: path.join(dir, "restore.json"), GW_BURST: "0" } }); p.stdout.on("data", x => o += x); p.stderr.on("data", x => o += x); p.on("close", c => done(`${o}\nexit ${c}`)); });
  const first = await run(), again = await run(); site.close();
  assert.match(first, /exit 0/); assert.match(first, /filled 1 librar/); assert.match(again, /exit 3/, "nothing left to do"); assert.equal(sent, 2, "each restored once");
  const read = id => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(snap, id + ".json.gz")))), holds = id => read(id).rows.filter(r => r[7] === 3).length;
  assert.equal(holds(ids[1]), 200, "the filled copy keeps its hold counts"); assert.equal(read(ids[1]).finished, bad);
  assert.equal(read(ids[2]).rows.length, 2000); assert.equal(read(ids[2]).finished, was);
  assert.equal(holds(ids[3]), 200); assert.equal(read(ids[3]).finished, bad, "only the hold counts came back");
  fs.rmSync(dir, { recursive: true, force: true });
});
