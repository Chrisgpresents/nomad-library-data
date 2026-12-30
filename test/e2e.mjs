// End-to-end checks of crawl.mjs against a fake library gateway. No real library is contacted.
//   node test/e2e.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");   // works on Windows too
const SHARDS = process.env.SHARD_DIR || path.join(os.homedir(), "nomad-library/public/ix");
// SHARD=2/4 runs every 4th scenario, starting at the 2nd, on its own ports: 4 of them side by side cover the whole file
const [SHARD, SHARDS_N] = (process.env.SHARD || "1/1").split("/").map(Number);
let port = 19100 + (SHARD - 1) * 100, nth = 0, pass = 0, fail = 0;
const ok = (c, msg) => { if (c) { pass++; console.log("  pass:", msg); } else { fail++; console.log("  FAIL:", msg); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const small = { BLURAY: 1, DVD: 1 };
const quick = { bclsnj: small, chipublib: small, seattle: small, nypl: small };

async function scenario(name, cfg, fn) {
  if (nth++ % SHARDS_N !== SHARD - 1) return;
  console.log(`\n== ${name}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nlt-")), p = port++;
  const cfgPath = path.join(dir, "cfg.json");
  const setCfg = c => fs.writeFileSync(cfgPath, JSON.stringify({ shardDir: SHARDS, ...c }));
  setCfg(cfg);
  const mock = spawn("node", [path.join(ROOT, "test/mock.mjs"), String(p), cfgPath], { stdio: "ignore" });
  await sleep(400);
  const ctx = {
    dir, setCfg, out: path.join(dir, "out"), state: path.join(dir, "state"),
    run(args = [], env = {}) {
      const r = spawnSync("node", [path.join(ROOT, "crawl.mjs"), "--out", ctx.out, "--state", ctx.state, ...args], {
        encoding: "utf8", timeout: 120e3,
        env: { ...process.env, SITE_BASE: `http://127.0.0.1:${p}`, GATEWAY_BASE: `http://127.0.0.1:${p}/v2/libraries`, RETRY_BASE_MS: "30", PASS_WAIT_MS: "100", RATE: "400", PARALLEL: "4", GW_BURST: "0", ...env },
      });
      return { code: r.status, log: (r.stdout || "") + (r.stderr || "") };
    },
    async hits() { return (await fetch(`http://127.0.0.1:${p}/__hits`, { headers: { connection: "close" } })).json(); },
    index: () => JSON.parse(fs.readFileSync(path.join(ctx.out, "snap/index.json"), "utf8")),
    status: () => JSON.parse(fs.readFileSync(path.join(ctx.out, "snap/status.json"), "utf8")),
    snap: slug => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ctx.out, "snap", slug + ".json.gz")))),
    has: f => fs.existsSync(f),
  };
  try { await fn(ctx); } finally { mock.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
}

await scenario("happy path, ratings, missing-shard fallback, files", { libs: { m1: { BLURAY: 8, DVD: 12, VIDEO_GAME: 0 } } }, async c => {
  const t = Date.now(), r = c.run(["--only", "m1"]);
  ok(r.code === 0, `exit 0 (got ${r.code})`);
  ok(Date.now() - t < 20e3, `finished quickly, optional ratings did not stall it (${Date.now() - t} ms)`);
  const s = c.snap("m1");
  ok(s.total === 500 && s.rows.length === 500, `500 unique titles (got ${s.rows.length})`);
  ok(s.rows.every(x => x.length === 15), "every row has 15 fields");
  ok(s.rows.filter(x => x[11]).length > 100, `ratings attached (${s.rows.filter(x => x[11]).length} rated)`);
  ok(s.sc === "testlib", "cover client id captured");
  ok(c.index().m1.total === 500 && c.index().m1.bytes < c.index().m1.rawBytes / 3, `index entry present, gzip ${c.index().m1.bytes} B vs raw ${c.index().m1.rawBytes} B`);
  ok(!c.has(path.join(c.state, "m1.json")), "progress file removed after publishing");
  ok(c.status().libraries.m1.state === "copied", "status lists it as copied");
  ok(!fs.readdirSync(path.join(c.out, "snap")).some(f => f.endsWith(".tmp")), "no half-written files");
});

await scenario("429 with Retry-After is honored and retried", { libs: { m2: { BLURAY: 3, DVD: 6 } }, once429: ["m2:DVD:3"] }, async c => {
  const r = c.run(["--only", "m2"]);
  ok(r.code === 0, `exit 0 (got ${r.code})`);
  ok(c.status().lastRun.http429 >= 1, `a 429 was seen and survived (${c.status().lastRun.http429})`);
  ok(c.snap("m2").total === 225, "complete copy published");
});

await scenario("budget runs out mid-library, then resumes without refetching", { libs: { m3: { BLURAY: 20, DVD: 20, delayMs: 700 } } }, async c => {
  const r1 = c.run(["--only", "m3", "--budget-min", "0.17"], { PARALLEL: "2" });
  ok(r1.code === 0 && /paused m3/.test(r1.log), `paused cleanly (exit ${r1.code})`);
  ok(c.has(path.join(c.state, "m3.json")), "progress saved");
  ok(!c.has(path.join(c.out, "snap/m3.json.gz")), "nothing published from a partial copy");
  const r2 = c.run(["--only", "m3"], { PARALLEL: "2" });
  ok(r2.code === 0, `resumed and finished (exit ${r2.code})`);
  const h = await c.hits(), mx = Math.max(...Object.values(h.byKey));
  ok(mx === 1, `no page was fetched twice across the interruption (max ${mx})`);
  const s = c.snap("m3");
  ok(s.rows.length === 1000 && new Set(s.rows.map(x => x[0])).size === 1000, "1000 unique titles after resume");
});

await scenario("a failing page: no publish, old copy kept, only that page retried later", { libs: { m4: { BLURAY: 5, DVD: 5 } } }, async c => {
  ok(c.run(["--only", "m4"]).code === 0, "first copy published");
  const idx = c.index(); idx.m4.finished -= 25 * 864e5; idx.m4.topped = Date.now(); fs.writeFileSync(path.join(c.out, "snap/index.json"), JSON.stringify(idx));
  const before = crypto.createHash("sha1").update(fs.readFileSync(path.join(c.out, "snap/m4.json.gz"))).digest("hex");
  c.setCfg({ libs: { m4: { BLURAY: 5, DVD: 5 } }, fail: { "m4:DVD:3": "always500" } });
  const r = c.run(["--only", "m4"]);
  ok(r.code === 6, `refresh exits 6 when a page keeps failing (got ${r.code})`);
  const after = crypto.createHash("sha1").update(fs.readFileSync(path.join(c.out, "snap/m4.json.gz"))).digest("hex");
  ok(before === after, "the previous complete copy is untouched");
  ok(c.has(path.join(c.state, "m4.json")), "progress kept");
  ok(c.status().libraries.m4.state === "failing" && c.status().libraries.m4.attempts === 1, "status shows failing, attempt 1");
  const mid = (await c.hits()).byKey["m4:BLURAY:2"];
  c.setCfg({ libs: { m4: { BLURAY: 5, DVD: 5 } } });
  const r2 = c.run(["--only", "m4"]);
  ok(r2.code === 0, `recovers once the page works (exit ${r2.code})`);
  ok((await c.hits()).byKey["m4:BLURAY:2"] === mid, "already-saved pages were not fetched again");
  ok(c.index().m4.finished > idx.m4.finished + 5 * 864e5, "refreshed copy published");
});

await scenario("fair queue: a failing library backs off and does not starve a newer request", { libs: { m4: { BLURAY: 2, DVD: 2 }, m5: { BLURAY: 2, DVD: 2 }, ...quick }, fail: { "m4:DVD:1": "always500" }, wanted: [["m4", "Mock Four", 1], ["m5", "Mock Five", 2]] }, async c => {
  const r = c.run();
  ok(r.code === 6, `exit 6 (library failed, copier fine) because m4 failed (exit ${r.code})`);
  ok(c.has(path.join(c.out, "snap/m5.json.gz")), "m5, asked for later, still got copied");
  const h1 = (await c.hits()).byKey["m4:DVD:1"];
  const r2 = c.run();
  ok(/waiting out a backoff|nothing to do/.test(r2.log) && (await c.hits()).byKey["m4:DVD:1"] === h1, "m4 is not hammered again right away");
});

await scenario("403 block: stop quickly, keep progress, pause the gateway (exit 6)", { libs: { m6: { BLURAY: 40, DVD: 40 } }, blockAfter: 14 }, async c => {
  const r = c.run(["--only", "m6", "--budget-min", "0.2"], { COOL_PROBE_MS: "1000" });
  ok(r.code === 6, `exit 6, a block no longer ends the run (got ${r.code})`);
  ok(c.status().gateway.pauseUntil > Date.now(), "gateway paused for the next slices");
  ok(/BLOCKED/.test(r.log), "log says BLOCKED");
  const h = await c.hits();
  ok(h.blocked <= 22, `only the 2 failed batches plus one probe per second hit the block (${h.blocked} blocked requests)`);
  ok(c.has(path.join(c.state, "m6.json")) && !c.has(path.join(c.out, "snap/m6.json.gz")), "progress saved, nothing published");
  ok(/blocked/.test(c.status().libraries.m6.state), "status says blocked");
});

await scenario("a temporary block: wait with probes, then finish the same copy", { libs: { m7: { BLURAY: 20, DVD: 20 } }, blockEvery: { after: 25, forMs: 1500 } }, async c => {
  const r = c.run(["--only", "m7"], { PARALLEL: "2", COOL_PROBE_MS: "200" });
  ok(r.code === 0, `finished after the block lifted (exit ${r.code})`);
  ok(/let us back in/.test(r.log), "logged that the gateway let us back in");
  const s = c.status();
  ok(s.gateway.blocks.length >= 1 && s.gateway.blocks[0].recovered && s.gateway.blocks[0].requestsBefore > 0, `block recorded with its length (${JSON.stringify(s.gateway.blocks[0])})`);
  ok(c.snap("m7").rows.length === 1000, "complete copy of 1000 titles published");
  const h = await c.hits();
  ok(h.blocked < 60, `did not hammer while blocked (${h.blocked} blocked requests, ${h.blocks} blocks)`);
});

await scenario("a block that never lifts: gives up inside the budget, keeps progress", { libs: { m8: { BLURAY: 40, DVD: 40 } }, blockAfter: 14 }, async c => {
  const r = c.run(["--only", "m8", "--budget-min", "0.2"], { COOL_PROBE_MS: "300" });
  ok(r.code === 6, `exit 6 (got ${r.code})`);
  ok(c.has(path.join(c.state, "m8.json")) && !c.has(path.join(c.out, "snap/m8.json.gz")), "progress kept, nothing published");
  ok(c.status().gateway.blocks.some(b => !b.recovered), "status records the block that did not lift");
});

await scenario("thin catalog fails validation instead of publishing", { libs: { m9: { BLURAY: 6, DVD: 6, thin: true } } }, async c => {
  const r = c.run(["--only", "m9"]);
  ok(r.code === 6 && /validation/.test(r.log), `rejected (exit ${r.code})`);
  ok(!c.has(path.join(c.out, "snap/m9.json.gz")), "nothing published");
});

await scenario("old unfiltered list format is refused, not read as 'copy everything'", { libs: { zz: small, ...quick }, wanted: "old" }, async c => {
  const r = c.run();
  ok(/wanted list unavailable/.test(r.log), "warns that the wanted list is unusable");
  const h = await c.hits();
  ok(r.code === 4, "unavailable wanted list fails visibly");
  ok(Object.keys(h.byKey).length === 0, "no catalog is touched without a valid request list");
});

await scenario("no visitor requests means no copying", { libs: quick, wanted: [] }, async c => {
  const r = c.run();
  ok(r.code === 3, "empty queue exits with nothing to do");
  ok(Object.keys((await c.hits()).byKey).length === 0, "no seeded library is fetched");
});
await scenario("only the requested library is copied", { libs: { ...quick, visitorlib: small }, wanted: [["visitorlib", "Requested library", 1]] }, async c => {
  const r = c.run();
  ok(r.code === 0, "visitor request completes");
  ok(Object.keys(c.index()).join() === "visitorlib", "only the requested catalog is published");
  ok(Object.keys((await c.hits()).byKey).every(k => k.startsWith("visitorlib:")), "unrequested libraries are never fetched");
});
await scenario("a copied library stays fresh even when it is not on the wanted list", { libs: { oldlib: small }, wanted: [] }, async c => {
  ok(c.run(["--only", "oldlib"]).code === 0, "copied once");
  const idx = c.index(); idx.oldlib.finished -= 30 * 864e5; fs.writeFileSync(path.join(c.out, "snap/index.json"), JSON.stringify(idx));
  const r1 = c.run();
  ok(r1.code === 0 && /topped oldlib/.test(r1.log), `daily top-up runs first (exit ${r1.code})`);
  const r = c.run();
  ok(r.code === 0 && c.index().oldlib.full === undefined && c.index().oldlib.finished > idx.oldlib.finished + 20 * 864e5, `then the full refresh (exit ${r.code})`);
});
await scenario("daily top-up: adds new arrivals with a few requests, keeps the rest", { libs: { tl: { BLURAY: 2, DVD: 6 } }, wanted: [["tl", "Top-up library", 1]] }, async c => {
  ok(c.run().code === 0, "copied once");
  const before = c.snap("tl").rows.length, idx = c.index();
  idx.tl.finished -= 2 * 864e5; fs.writeFileSync(path.join(c.out, "snap/index.json"), JSON.stringify(idx));
  const h0 = (await c.hits()).pages;
  c.setCfg({ libs: { tl: { BLURAY: 2, DVD: 6 } }, wanted: [["tl", "Top-up library", 1]], newOnTop: { "tl:DVD": 30 } });
  const r = c.run();
  const s = c.snap("tl"), used = (await c.hits()).pages - h0;
  ok(r.code === 0 && /topped tl: 30 new/.test(r.log), `30 new discs found (exit ${r.code})`);
  ok(s.rows.length === before + 30 && s.rows[0][0].includes("new"), `copy grew by 30, newest first (${before} -> ${s.rows.length})`);
  ok(used <= 6, `only ${used} gateway requests (a full copy is 8+)`);
  ok(c.index().tl.full < c.index().tl.finished && c.index().tl.topped, "index keeps the full-copy time apart from the top-up");
  ok(Array.isArray(s.adds) && s.adds.length === 1 && s.adds[0][1] === 30 && s.adds[0][0] === s.finished && s.full < s.finished,
    `the copy says which rows the top-up added and when (adds ${JSON.stringify(s.adds)})`);
  const r2 = c.run();
  ok(r2.code === 3, `topped today: nothing to do (exit ${r2.code})`);
});
// ---- the gentle weekly rotation ----
const ten = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`r${i}`, { BLURAY: 2, DVD: 2 }]));
const tenWanted = Object.keys(ten).map((k, i) => [k, k, i + 1]);
const age = (c, days) => { const idx = c.index(); Object.keys(idx).forEach((k, i) => { idx[k].finished -= (days + i * 0.01) * 864e5; delete idx[k].topped; }); fs.writeFileSync(path.join(c.out, "snap/index.json"), JSON.stringify(idx)); return idx; };
await scenario("rotation: a daily slice of the oldest copies, one burst, then quiet until the gap", { libs: ten, wanted: tenWanted }, async c => {
  ok(c.run().code === 0 && Object.keys(c.index()).length === 10, "10 libraries copied (rotation off)");
  const idx = age(c, 6.5);                         // due (older than 6 days), not overdue: the slice is 10 / 7 = 2
  const h0 = (await c.hits()).pages;
  const r = c.run([], { GW_BURST: "30" });
  const topped = Object.keys(c.index()).filter(k => c.index()[k].topped);
  ok(r.code === 0 && topped.length === 2, `2 of 10 topped today (${topped.join(",")}, exit ${r.code})`);
  ok(topped.sort().join() === "r8,r9", "the oldest two went first");
  ok((await c.hits()).pages - h0 <= 6, `${(await c.hits()).pages - h0} gateway requests`);
  const s = c.snap("r9");
  ok(s.finished > idx.r9.finished + 6 * 864e5 && s.full === idx.r9.finished, "a top-up with nothing new still dates the copy (the site's 'updated'), full copy time kept");
  const st = c.status().gateway;
  ok(st.rot.refreshed === 2 && st.rot.bursts === 1 && st.nextBurstAt > Date.now() + 50 * 6e4, `burst booked, next one in an hour (${JSON.stringify(st.rot)})`);
  const h1 = (await c.hits()).pages, r2 = c.run([], { GW_BURST: "30" });
  ok(r2.code === 3 && (await c.hits()).pages === h1, `inside the gap: the gateway is not touched (exit ${r2.code})`);
  const s2 = c.status(); s2.gateway.nextBurstAt = 0; fs.writeFileSync(path.join(c.out, "snap/status.json"), JSON.stringify(s2));
  const r3 = c.run([], { GW_BURST: "30" });
  ok(r3.code === 3 && (await c.hits()).pages === h1, `today's slice is done: still nothing asked (exit ${r3.code})`);
});
await scenario("rotation: catch-up stays inside the burst", { libs: ten, wanted: tenWanted }, async c => {
  ok(c.run().code === 0, "copied");
  age(c, 20);                                      // all overdue: the slice is all 10, the burst still caps it
  const h0 = (await c.hits()).pages, r = c.run([], { GW_BURST: "9" });
  const used = (await c.hits()).pages - h0, topped = Object.keys(c.index()).filter(k => c.index()[k].topped).length;
  ok(r.code === 0 && used <= 9, `no more than 9 gateway requests in the burst (${used})`);
  ok(topped === 2, `2 top-ups fit; the next one (est. 6 requests, none measured yet) waits for the next burst (${topped})`);
});
await scenario("rotation: a 403 ends the burst at once, no probing, a longer gap and a smaller burst", { libs: ten, wanted: tenWanted }, async c => {
  ok(c.run().code === 0, "copied");
  age(c, 20);
  const h0 = await c.hits();
  c.setCfg({ libs: ten, wanted: tenWanted, blockAfter: h0.pages + 4 });
  const r = c.run([], { GW_BURST: "30", COOL_PROBE_MS: "100", PARALLEL: "1" });
  const h = await c.hits(), g = c.status().gateway;
  ok((h.blocked || 0) === 1, `exactly one refused request (${h.blocked})`);
  ok(g.nextBurstAt > Date.now() + 2.5 * 36e5 && g.rot.blocks === 1, "next burst waits 3 hours");
  ok(g.burst === 10, `burst shrank to the floor of 10 (${g.burst})`);
  ok(g.blocks.some(b => b.inBurst), "the block is recorded");
  ok(r.code === 0 || r.code === 6, `run ends normally (exit ${r.code})`);
});
if (fail) process.exitCode = 1;


console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
