// The copier's manners (polite.mjs) against a fake clock and fake catalogs. No live catalog is contacted.
//   node --test test/polite.mjs
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makePolite, parentKey, quietAt, parseRobots, allowedBy } from "../polite.mjs";

const NIGHT = Date.parse("2026-12-04T08:00:00Z");   // 3 a.m. Eastern
const DAY = Date.parse("2026-12-04T18:00:00Z");     // 1 p.m. Eastern
const res = (status, body = "", headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: h => headers[h.toLowerCase()] ?? null }, async text() { return body; } });

// answer(url, n) -> response | throws; took = how long each answer takes on the fake clock
function world({ start = NIGHT, answer = () => res(200), took = 0, robots = () => res(404), ips = {}, env = {}, file } = {}) {
  const w = { t: start, calls: [], file: file || path.join(fs.mkdtempSync(path.join(os.tmpdir(), "polite-")), "polite.json"), logs: [] };
  // a real scheduler on a fake clock: when everything is waiting, time jumps to the earliest sleeper and wakes only it
  const sleepers = []; let pump = null;
  const tick = () => { pump = null; if (!sleepers.length) return; sleepers.sort((x, y) => x.until - y.until); const s = sleepers.shift(); w.t = Math.max(w.t, s.until); s.wake(); if (sleepers.length) pump = setImmediate(tick); };
  const sleep = ms => new Promise(wake => { sleepers.push({ until: w.t + ms, wake }); pump ||= setImmediate(tick); });
  w.make = () => makePolite({
    file: w.file, now: () => w.t, log: m => w.logs.push(m), env, stats: (w.stats = {}),
    sleep,
    lookup: async host => ips[host] || [],
    fetch: async url => {
      const u = new URL(url);
      if (u.pathname === "/robots.txt") return robots(u.host);
      const at = w.t; w.calls.push({ host: u.host, url, at });
      w.t += typeof took === "function" ? took(url) : took;
      return answer(url, w.calls.length);
    },
  });
  w.p = w.make();
  w.get = (host, p = "/x") => w.p.request(host, `https://${host}${p}`);
  return w;
}
const gaps = (calls, pick = () => true) => { const a = calls.filter(pick).map(c => c.at); return a.slice(1).map((x, i) => x - a[i]); };

test("issue 74: six addresses of one shared catalog share one clock", async () => {
  const hosts = ["a", "b", "c", "d", "e", "f"].map(x => x + ".sharedcat.org");
  const w = world();
  await Promise.all(Array.from({ length: 146 }, (_, i) => w.get(hosts[i % 6], "/r" + i)));
  assert.equal(w.calls.length, 146);
  assert.ok(Math.min(...gaps(w.calls)) >= 2000, "the shared server is asked at most once every 2 s");
  for (const h of hosts) assert.ok(Math.min(...gaps(w.calls, c => c.host === h)) >= 5000, "one address at most once every 5 s");
  const firstMinute = w.calls.filter(c => c.at < w.calls[0].at + 60e3).length;
  assert.ok(firstMinute <= 31, `at most 30 requests a minute to the shared server, was 146 (got ${firstMinute})`);
});

test("two unrelated names on one IP address share a clock too", async () => {
  const w = world({ ips: { "catalog.townlib.org": ["9.9.9.9"], "town.vendorcloud.net": ["9.9.9.9"] } });
  await Promise.all([w.get("catalog.townlib.org"), w.get("town.vendorcloud.net")]);
  assert.ok(gaps(w.calls)[0] >= 2000);
});

test("by day every gap doubles", async () => {
  const w = world({ start: DAY });
  await Promise.all([w.get("a.lib.org", "/1"), w.get("a.lib.org", "/2"), w.get("a.lib.org", "/3")]);
  assert.deepEqual(gaps(w.calls), [10000, 10000]);
});

test("never faster than the catalog answers", async () => {
  const w = world({ took: 12000 });
  await w.get("slow.lib.org", "/1"); await w.get("slow.lib.org", "/2");
  assert.ok(w.calls[1].at - (w.calls[0].at + 12000) >= 12000, "after a 12 s answer the catalog gets 12 s of quiet");
});

test("a 429 stops the whole shared server for 6 h, then 12 h, and is remembered by the next run", async () => {
  let refuse = true;
  const w = world({ answer: () => refuse ? res(429) : res(200) });
  await assert.rejects(w.get("a.sharedcat.org"), e => e.resting && e.permanent);
  assert.equal(w.calls.length, 1, "no retry after a refusal");
  await assert.rejects(w.get("b.sharedcat.org"), e => e.resting);
  assert.equal(w.calls.length, 1, "a sister address is not asked either");
  const until = w.p.resting("b.sharedcat.org");
  assert.equal(until - w.t, 6 * 36e5);
  w.p = w.make();                                   // the next 15 minute slice
  await assert.rejects(w.get("a.sharedcat.org"), e => e.resting);
  assert.equal(w.calls.length, 1);
  assert.equal(w.p.summary().resting[0].rests, 1);
  w.t = until + 1000;
  await assert.rejects(w.get("a.sharedcat.org"), e => e.resting);   // asked once, refused again
  assert.equal(w.calls.length, 2);
  assert.equal(w.p.resting("a.sharedcat.org") - w.t, 12 * 36e5, "the second rest is twice as long");
  w.t += 12 * 36e5 + 1000; refuse = false;
  await w.get("a.sharedcat.org");
  assert.equal(w.p.resting("a.sharedcat.org"), 0);
  assert.equal(w.p.summary().resting.length, 0, "a good answer clears the record");
});

test("Retry-After longer than the rest is honored", async () => {
  const w = world({ answer: () => res(429, "", { "retry-after": String(20 * 3600) }) });
  await assert.rejects(w.get("a.lib.org"), e => e.resting);
  assert.equal(w.p.resting("a.lib.org") - w.t, 20 * 36e5);
});

test("a closed door (403 at first contact) is an answer; a 403 after good answers is a refusal", async () => {
  const w = world({ answer: () => res(403) });
  await assert.rejects(w.get("shut.lib.org"), e => e.permanent && !e.resting);
  assert.equal(w.p.resting("shut.lib.org"), 0);
  assert.equal(w.stats.http403, 1);
  const v = world({ answer: (u, n) => n < 3 ? res(200) : res(403) });
  await v.get("open.lib.org"); await v.get("open.lib.org");
  await assert.rejects(v.get("open.lib.org"), e => e.resting);
  assert.ok(v.p.resting("open.lib.org") > v.t);
  assert.equal(v.stats.http403, 1);
});

test("Gold Coast: a 403 on the first resumed page stops the next page waiting for its turn", async () => {
  const host = "catalog.example.org", w = world({ answer: () => res(403) });
  const page = n => w.p.request(host, `https://${host}/page/${n}`, {}, { resuming: true });
  const got = await Promise.allSettled([page(77), page(78)]);
  assert.equal(w.calls.length, 1);
  assert.ok(got.every(g => g.status === "rejected" && g.reason.resting));
  assert.equal(w.stats.http403, 1);
  const next = w.make();
  assert.ok(next.resting(host) > w.t);
  await assert.rejects(next.request(host, `https://${host}/page/77`), e => e.resting);
  assert.equal(w.calls.length, 1);
});

test("a server error gets one retry 20 s later; three failed requests rest that address only", async () => {
  const w = world({ answer: (u, n) => n === 1 ? res(500) : res(200) });
  await w.get("a.sharedcat.org");
  assert.equal(w.calls.length, 2);
  assert.ok(w.calls[1].at - w.calls[0].at >= 20000);
  const v = world({ answer: u => u.includes("//a.") ? res(502) : res(200) });
  await assert.rejects(v.get("a.sharedcat.org"), e => !e.resting);
  await assert.rejects(v.get("a.sharedcat.org"), e => !e.resting);
  await assert.rejects(v.get("a.sharedcat.org"), e => e.resting);
  assert.equal(v.calls.length, 6, "3 requests, each tried twice");
  assert.equal(v.p.resting("a.sharedcat.org") - v.t, 36e5, "1 h rest");
  await v.get("b.sharedcat.org");                   // the sister address still answers, so it is still asked
});

test("a 404 is not trouble", async () => {
  const w = world({ answer: () => res(404) });
  for (let i = 0; i < 5; i++) await assert.rejects(w.get("a.lib.org"), e => e.permanent && !e.resting);
  assert.equal(w.calls.length, 5);
});

test("a refusal also stops a second page already waiting for its turn", async () => {
  const w = world({ answer: () => res(429) });
  const got = await Promise.allSettled([w.get("arena.lib.org"), w.get("arena.lib.org")]);
  assert.ok(got.every(r => r.reason?.resting));
  assert.equal(w.calls.length, 1);
});

test("a long Crawl-delay applies after robots.txt and across copier slices", async () => {
  const w = world({ robots: () => res(200, "User-agent: *\nCrawl-delay: 60\n", { "content-type": "text/plain" }) });
  await w.get("arena.lib.org");
  assert.ok(w.calls[0].at - NIGHT >= 60000);
  const resumed = world({ file: w.file, start: w.t + 2000 });
  await resumed.get("arena.lib.org");
  assert.ok(resumed.calls[0].at - w.calls[0].at >= 60000);
});

test("robots.txt Crawl-delay is honored and read once", async () => {
  let reads = 0;
  const w = world({ robots: () => { reads++; return res(200, "User-agent: *\nCrawl-delay: 12\nDisallow: /staff/\n", { "content-type": "text/plain" }); } });
  await Promise.all([w.get("a.lib.org", "/1"), w.get("a.lib.org", "/2"), w.get("a.lib.org", "/3")]);
  assert.equal(reads, 1);
  assert.deepEqual(gaps(w.calls), [12000, 12000]);
  assert.deepEqual(w.p.summary().crawlDelay, { "a.lib.org": 12 });
});

test("parseRobots: our own group wins, Disallow: / is noticed", () => {
  assert.deepEqual(parseRobots("User-agent: *\nCrawl-delay: 30\n\nUser-agent: NomadLibrary\nCrawl-delay: 8\n"), { delay: 8, all: false, mine: [] });
  assert.deepEqual(parseRobots("User-agent: GPTBot\nUser-agent: CCBot\nDisallow: /\n\nUser-agent: *\nDisallow: /cgi-bin/\n"), { delay: 0, all: false });
  assert.deepEqual(parseRobots("# hi\nUser-agent: *\nDisallow: /\n"), { delay: 0, all: true });
  assert.deepEqual(parseRobots("<html>not robots</html>"), { delay: 0, all: false });
});

test("parentKey: shared servers yes, public suffixes no", () => {
  assert.equal(parentKey("sdpl.na5.iiivega.com"), "na5.iiivega.com");
  assert.equal(parentKey("abq.ent.sirsi.net"), "ent.sirsi.net");
  assert.equal(parentKey("alexander.nccardinal.org"), "nccardinal.org");
  assert.equal(parentKey("catalog.lib.mi.us"), "catalog.lib.mi.us");
  assert.equal(parentKey("library.org.uk"), "library.org.uk");
  assert.equal(parentKey("townlib.org"), "townlib.org");
});

test("quietAt: night is midnight to 8 a.m. at the catalog", () => {
  assert.equal(quietAt("a.lib.org", NIGHT), true);
  assert.equal(quietAt("a.lib.org", DAY), false);
  assert.equal(quietAt("a.lib.org", Date.parse("2026-12-04T05:30:00Z")), true);    // 12:30 a.m. Eastern
  assert.equal(quietAt("a.lib.org", Date.parse("2026-12-04T13:30:00Z")), false);   // 8:30 a.m. Eastern
  assert.equal(quietAt("bayside.spydus.com", Date.parse("2026-12-04T15:00:00Z")), true);    // 2 a.m. in Sydney
  assert.equal(quietAt("x.gov.uk", Date.parse("2026-12-04T15:00:00Z")), false);
});

test("a robots.txt that names NomadLibrary is a person's no: obeyed, with no request made", async () => {
  const w = world({ robots: () => res(200, "User-agent: *\nDisallow: /\n\nUser-agent: NomadLibrary\nDisallow: /\n", { "content-type": "text/plain" }) });
  await assert.rejects(w.get("no.lib.org"), e => e.declined && e.permanent);
  assert.equal(w.calls.length, 0);
  assert.equal(w.p.declined("no.lib.org"), true);
  assert.deepEqual(w.p.summary().askedUsToStop, ["no.lib.org"]);
  w.t += 8 * 864e5;
  assert.equal(w.p.declined("no.lib.org"), false, "after a week the file is read again, so they can let us back in");
});

test("a vendor's default Disallow for every bot is noted, not obeyed", async () => {
  const w = world({ robots: () => res(200, "User-agent: *\nDisallow: /\nCrawl-delay: 9\n", { "content-type": "text/plain" }) });
  await w.get("vendor.lib.org", "/search?q=1"); await w.get("vendor.lib.org", "/search?q=2");
  assert.deepEqual(gaps(w.calls), [9000]);
  assert.equal(w.p.declined("vendor.lib.org"), false);
  assert.deepEqual(w.p.summary().robotsDisallowAll, ["vendor.lib.org"]);
});

test("rules addressed to us can close one part of a catalog", async () => {
  const mine = parseRobots("User-agent: NomadLibrary\nDisallow: /staff/\nDisallow: /*?sort=\nAllow: /staff/public\n").mine;
  assert.equal(allowedBy(mine, "/search?q=dvd"), true);
  assert.equal(allowedBy(mine, "/staff/x"), false);
  assert.equal(allowedBy(mine, "/staff/public/x"), true);
  assert.equal(allowedBy(mine, "/search?sort=new"), false);
  assert.equal(allowedBy(undefined, "/anything"), true);
});

test("the clock survives into the next slice: a catalog that asks for 180 s still gets them", async () => {
  const w = world({ robots: () => res(200, "User-agent: *\nCrawl-delay: 180\n", { "content-type": "text/plain" }) });
  await w.get("slow.lib.org", "/1"); w.p.summary();
  w.t += 20e3; w.p = w.make();                       // the next slice starts 20 s later
  await w.get("slow.lib.org", "/2");
  assert.ok(gaps(w.calls)[0] >= 180e3, `${gaps(w.calls)[0]} ms`);
});

test("a request that was only planned does not block the next slice", async () => {
  const w = world({ robots: () => res(200, "User-agent: *\nCrawl-delay: 180\n", { "content-type": "text/plain" }) });
  await w.get("slow.lib.org", "/1");
  for (let i = 2; i < 9; i++) w.get("slow.lib.org", "/" + i).catch(() => {});   // booked up to 20 minutes ahead, never made
  const saved = JSON.parse(fs.readFileSync(w.file, "utf8"));
  assert.ok((saved.next["h:slow.lib.org"] || 0) <= w.t + 180e3);
});

test("a redirect is a request too", async () => {
  const w = world({ answer: (u, n) => n === 1 ? Object.assign(res(200), { hops: 2 }) : res(200) });
  await w.get("a.lib.org", "/1"); await w.get("a.lib.org", "/2");
  assert.ok(gaps(w.calls)[0] >= 15000, "two hops and the request itself: 3 x 5 s");
});

test("requests per server are counted for the day", async () => {
  const w = world();
  await Promise.all(Array.from({ length: 40 }, (_, i) => w.get((i % 2 ? "a" : "b") + ".sharedcat.org", "/" + i)));
  const a = w.p.summary().asked;
  assert.deepEqual(a.most["sharedcat.org"][0], 42, "40 pages and 2 robots.txt");
  assert.ok(a.busiestMinute <= 31 && a.busiestMinute >= 10, String(a.busiestMinute));
});

test("after a refusal, the requests already waiting in line are not sent either", async () => {
  const w = world({ answer: () => res(429) });
  const got = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => w.get((i % 3 ? "a" : "b") + ".sharedcat.org", "/" + i)));
  assert.equal(w.calls.length, 1, `${w.calls.length} requests went out`);
  assert.ok(got.every(g => g.status === "rejected" && g.reason.resting));
});

test("a catalog that shows its front page but refuses the search is asked less and less, its neighbours are not held longer", async () => {
  const H = 36e5, w = world({ answer: u => /search/.test(u) ? res(403) : res(200) }), waits = [];
  for (let i = 0; i < 7; i++) {
    await w.get("closed.sharedcat.org", "/home");
    await assert.rejects(w.get("closed.sharedcat.org", "/search"), /resting/);
    w.p = w.make();                                                  // the next slice: only the saved file remembers
    waits.push(Math.round((w.p.resting("closed.sharedcat.org") - w.t) / H));
    w.t += 6 * H + 1;
    await w.get("open.sharedcat.org", "/home");                      // the shared server itself rests 6 h each time, as before
    w.t = Math.max(w.t, w.p.resting("closed.sharedcat.org")) + 1;
  }
  assert.deepEqual(waits, [6, 12, 24, 48, 168, 720, 720]);
  w.p.finished("closed.sharedcat.org");
  await w.get("closed.sharedcat.org", "/home");
  await assert.rejects(w.get("closed.sharedcat.org", "/search"), /resting/);
  assert.equal(Math.round((w.p.resting("closed.sharedcat.org") - w.t) / H), 6, "a finished copy forgives");
});

test("a catalog that refused us lately is known, so its neighbours on the shared server are read first", async () => {
  const w = world({ answer: u => /search/.test(u) ? res(403) : res(200) });
  for (const h of ["closed.sharedcat.org", "alone.org"]) { await w.get(h, "/home"); await assert.rejects(w.get(h, "/search"), /resting/); }
  w.p = w.make();                                                    // the next slice: only the saved file remembers
  assert.equal(w.p.refusedLately("closed.sharedcat.org"), true);
  assert.equal(w.p.refusedLately("open.sharedcat.org"), false, "a neighbour didn't refuse");
  assert.equal(w.p.refusedLately("alone.org"), false, "nobody shares its server, so nobody waits for it");
  w.t += 14 * 864e5 + 1;
  assert.equal(w.p.refusedLately("closed.sharedcat.org"), false, "after two weeks it gets its turn again");
});
