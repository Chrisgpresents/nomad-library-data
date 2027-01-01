// How the copier asks a library's own catalog (12.3.26, after issue #74). These are small public servers, so:
//  - one library address is asked at most once every LIB_GAP_SEC (5 s), and never faster than it answers:
//    after an answer that took d seconds, that address is left alone for at least d more;
//  - addresses that share a server share a clock: the same parent domain (xyz.na5.iiivega.com and abc.na5.iiivega.com)
//    or the same IP address together get at most one request every SERVER_GAP_SEC (2 s);
//  - outside the catalog's night (midnight to 8 a.m. local; US and Canada: midnight to 8 a.m. Eastern) every gap doubles;
//  - robots.txt is read once a week per host. Crawl-delay is honored when it asks for more, up to 180 s. Rules in a
//    group that names NomadLibrary are obeyed: that is a person telling us no. Disallow lines for "*" are a vendor's
//    default for every bot and are only listed in status.json (Chris, 12.3.26: default no's don't stop us, a person's
//    no does, and so does any sign that we are a load on a catalog);
//  - a refusal (429, 503 with Retry-After, or a 403 after the catalog had been answering) stops every address on that
//    server for 6 h, doubling to 48 h, or longer if Retry-After says so. No retry;
//  - a server error or timeout gets one retry 20 s later; 3 failed requests in a row rest that address 1 h, doubling to 48 h;
//  - rests are saved in the state folder (polite.json), so the next 15 minute slice can't forget them, and so is when
//    each address may be asked again (12.19.26: a catalog that asks for 180 s could be asked again 20 s into a new slice);
//  - every redirect a catalog answers with counts as a request of its own on its clocks (12.19.26);
//  - requests per shared server, and the busiest minute, are counted per day and published in status.json ("asked").
import fs from "node:fs";

const H = 36e5, MAX_REST = 48 * H;
const num = (v, d) => (v === undefined || v === "" ? d : +v);

// the part of a host name that libraries on one shared server have in common
export function parentKey(host) {
  const p = host.split(".");
  if (p.length < 3) return host;
  const parent = p.slice(1).join(".");
  // not a shared server, just a public suffix: org.uk, co.nz, lib.mi.us, ci.austin.tx.us ...
  if (/^(com|org|net|gov|edu|co|ac|govt|lib|school)\.[a-z]{2}$/.test(parent) || /^([a-z0-9-]+\.)?[a-z]{2}\.us$/.test(parent) || p.length === 3 && /^(lib|ci|co|k12|cc|state)$/.test(p[1])) return host;
  return parent;
}

const ZONES = [
  [/\.au$|\.ap\.iiivega\.com$|\.spydus\.com$/, "Australia/Sydney"], [/\.nz$/, "Pacific/Auckland"], [/\.(uk|ie)$|\.culturalservices\.net$/, "Europe/London"],
  [/\.(de|se|hu|nl|be|fr|it|es|dk|no|fi|at|ch|pl|cz)$/, "Europe/Berlin"], [/\.za$/, "Africa/Johannesburg"], [/\.(ph|my|sg|hk)$/, "Asia/Manila"],
];
export const zoneOf = host => (ZONES.find(([re]) => re.test(host)) || [0, "America/New_York"])[1];
// night at the catalog: midnight to 8 a.m. there. US and Canada count as Eastern, so the West Coast's night starts at 9 p.m.
export function quietAt(host, t = Date.now()) {
  return +new Intl.DateTimeFormat("en-US", { timeZone: zoneOf(host), hour: "numeric", hourCycle: "h23" }).format(t) < 8;
}

// robots.txt -> what it says to us (a group naming NomadLibrary wins over "*")
export function parseRobots(text, agent = "nomadlibrary") {
  const groups = []; let cur = null, inAgents = false;
  for (const raw of String(text || "").slice(0, 2e5).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim(), i = line.indexOf(":");
    if (i < 1) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (k === "user-agent") { if (!inAgents) { cur = { agents: [], delay: 0, all: false, rules: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); inAgents = true; continue; }
    inAgents = false;
    if (!cur) continue;
    if (k === "crawl-delay" && +v > 0) cur.delay = +v;
    if (k === "disallow" && v === "/") cur.all = true;
    if ((k === "disallow" || k === "allow") && v) cur.rules.push([k === "allow" ? 1 : 0, v.slice(0, 200)]);
  }
  // A group that names NomadLibrary is somebody talking to us: its rules are obeyed (mine). A "*" group is the
  // vendor's default for every bot: its Crawl-delay is honored, its Disallow lines are only noted (all).
  const own = groups.find(g => g.agents.some(a => a !== "*" && a.length > 3 && agent.includes(a)));
  const g = own || groups.find(g => g.agents.includes("*"));
  return g ? { delay: g.delay, all: g.all, ...(own ? { mine: own.rules.slice(0, 100) } : {}) } : { delay: 0, all: false };
}
// may we read this path, by the rules addressed to us? longest matching rule wins, Allow wins a tie
export function allowedBy(mine, pathAndQuery) {
  let best = -1, ok = true;
  for (const [allow, pat] of mine || []) {
    const re = new RegExp("^" + pat.replace(/\$$/, "").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + (pat.endsWith("$") ? "$" : ""));
    if (re.test(pathAndQuery) && (pat.length > best || (pat.length === best && allow))) { best = pat.length; ok = !!allow; }
  }
  return ok;
}

function retryAfterMs(r, now) {
  const v = r.headers?.get?.("retry-after"); if (!v) return 0;
  const n = /^\d+$/.test(v.trim()) ? +v * 1e3 : Date.parse(v) - now;
  return n > 0 ? n : 0;
}

// fetch(url, init) does the real request (address checks, redirects, user agent); lookup(host) -> [ip, ...]
export function makePolite({ file, fetch: F, lookup = async () => [], log = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now, env = process.env, stats = {} }) {
  const LIB = num(env.LIB_GAP_SEC, 5) * 1e3, SRV = num(env.SERVER_GAP_SEC, 2) * 1e3, DAY = num(env.DAY_FACTOR, 2);
  const RETRY_WAIT = num(env.POLITE_RETRY_SEC, 20) * 1e3, MAX_DELAY = num(env.MAX_CRAWL_DELAY_SEC, 180);
  const REFUSED = num(env.REST_REFUSED_HOURS, 6) * H, TROUBLE = num(env.REST_TROUBLE_HOURS, 1) * H, TROUBLE_AFTER = 3;
  const bump = k => { stats[k] = (stats[k] || 0) + 1; };
  const next = new Map(), keyCache = new Map(), answered = new Set(), fails = new Map(), robotsBusy = new Map();
  let S = null, savedAt = 0;
  const load = () => { if (!S) { try { S = JSON.parse(fs.readFileSync(file, "utf8")); } catch { S = {}; } S.servers ||= {}; S.robots ||= {}; S.next ||= {}; for (const [k, t] of Object.entries(S.next)) { if (t > now()) next.set(k, t); else delete S.next[k]; } } return S; };
  const save = () => { try { if (file) fs.writeFileSync(file, JSON.stringify(S)); } catch {} };
  const keys = host => {
    if (!keyCache.has(host)) keyCache.set(host, (async () => {
      const ks = ["h:" + host], par = parentKey(host);
      if (par !== host) ks.push("d:" + par);
      try { for (const ip of await lookup(host)) ks.push("i:" + ip); } catch {}
      return ks;
    })());
    return keyCache.get(host);
  };
  const restingError = s => Object.assign(new Error(`catalog server resting until ${new Date(s.hold).toISOString()} (${s.why})`), { permanent: true, resting: true });
  const gap = (k, host, f) => k.startsWith("h:") ? Math.max(LIB * f, Math.min(load().robots[host]?.delay || 0, MAX_DELAY) * 1e3) : SRV * f;
  // a request is really going out now: remember it for the next slice, and count it for the day's tally
  const minute = new Map();
  function asked(ks, host, n = 1) {
    const t = now(), f = quietAt(host, t) ? 1 : DAY, day = new Date(t).toISOString().slice(0, 10), k = ks.find(k => k.startsWith("d:")) || ks[0];
    for (const k of ks) S.next[k] = Math.max(S.next[k] || 0, t + n * gap(k, host, f));
    if (S.tally?.day !== day) S.tally = { day, n: {}, before: S.tally ? { day: S.tally.day, ...top(S.tally.n) } : undefined };
    const m = (minute.get(k) || []).filter(x => x > t - 6e4); for (let i = 0; i < n; i++) m.push(t); minute.set(k, m);
    const c = (S.tally.n[k.slice(2)] ||= [0, 0]); c[0] += n; c[1] = Math.max(c[1], m.length);
    if (t - savedAt > 3e4) { savedAt = t; save(); }
  }
  const top = n => { const a = Object.entries(n).sort((x, y) => y[1][0] - x[1][0]);
    return { servers: a.length, requests: a.reduce((s, x) => s + x[1][0], 0), busiestMinute: Math.max(0, ...a.map(x => x[1][1])), most: Object.fromEntries(a.slice(0, 15)) }; };
  // book the next free moment on every clock this address shares; booking is one at a time, waiting is not
  let booking = Promise.resolve();
  async function turn(host, ks, wait = 0) {
    const mine = booking.then(() => {
      const t = now();
      for (const k of ks) { const s = load().servers[k]; if (s && s.hold > t) throw restingError(s); }
      const f = quietAt(host, t) ? 1 : DAY;
      let at = t + wait;
      for (const k of ks) at = Math.max(at, next.get(k) || 0);
      for (const k of ks) next.set(k, at + gap(k, host, f));
      return at;
    });
    booking = mine.catch(() => {});
    const at = await mine;
    if (at > now()) await sleep(at - now());
    // the server may have refused another line's request while this one waited its turn: then this one doesn't go out either
    for (const k of ks) { const s = S.servers[k]; if (s && s.hold > now()) throw restingError(s); }
    asked(ks, host);
  }
  function rest(ks, host, why, base, least = 0) {
    const t = now(), n = Math.max(0, ...ks.map(k => load().servers[k]?.strikes || 0)) + 1;
    const hold = t + Math.min(Math.max(Math.min(base * 2 ** (n - 1), MAX_REST), least), MAX_REST);
    // An address that keeps refusing is asked less and less: 6 h, 12 h, 24 h, 48 h, then a week, then a month. Many catalogs
    // answer their front page and refuse the search, so a good answer doesn't wipe this; 60 days of peace or a finished copy does.
    let own = hold;
    if (/^refused us/.test(why)) {
      const c = (S.no ||= {})[host], m = (c && t - c.at < 60 * 864e5 ? c.n : 0) + 1;
      S.no[host] = { n: m, at: t };
      own = Math.max(hold, t + (m >= 6 ? 30 * 24 * H : m === 5 ? 7 * 24 * H : Math.min(base * 2 ** (m - 1), MAX_REST)));
    }
    for (const k of ks) { const s = (S.servers[k] ||= { hosts: [] }); s.hold = k === "h:" + host ? own : hold; s.strikes = n; s.why = why; s.at = t; if (!s.hosts.includes(host)) s.hosts.push(host); s.hosts = s.hosts.slice(-200); }
    save();
    log(`::warning::${host}: ${why}; leaving ${ks.filter(k => !k.startsWith("i:")).map(k => k.slice(2)).join(" + ")} alone until ${new Date(hold).toISOString()} (rest ${n})${own > hold ? `, ${host} itself until ${new Date(own).toISOString()}` : ""}`);
    return restingError(S.servers[ks[0]]);
  }
  function good(host, ks) {
    answered.add(host); fails.delete(host);
    let changed = false;
    for (const k of ks) if (load().servers[k] && S.servers[k].hold <= now()) { delete S.servers[k]; changed = true; }
    if (changed) save();
  }
  async function robots(host, origin, ks) {
    const c = load().robots[host];
    if (c && now() - c.at < (c.fail ? 1 : 7) * 864e5) return;
    if (!robotsBusy.has(host)) robotsBusy.set(host, (async () => {
      await turn(host, ks);
      bump("requests");
      let got = { fail: 1 };
      try {
        const r = await F(origin + "/robots.txt", { signal: AbortSignal.timeout(15e3) });
        got = r.status === 200 && /text\/plain/i.test(r.headers?.get?.("content-type") || "text/plain") ? parseRobots(await r.text()) : r.status < 500 ? { delay: 0, all: false } : { fail: 1 };
      } catch {}
      S.robots[host] = { at: now(), ...got };
      // the delay it asks for starts now: the first page used to follow its robots.txt after 5 s (found by horizonends, #6)
      if (got.delay) { const k = "h:" + host, at = now() + Math.min(got.delay, MAX_DELAY) * 1e3; next.set(k, Math.max(next.get(k) || 0, at)); S.next[k] = Math.max(S.next[k] || 0, at); }
      save();
      if (got.delay > LIB / 1e3) log(`${host}: robots.txt asks for ${got.delay} s between requests${got.delay > MAX_DELAY ? ` (using ${MAX_DELAY})` : ""}`);
    })().finally(() => robotsBusy.delete(host)));
    await robotsBusy.get(host);
  }
  async function request(host, url, init = {}, { resuming = false } = {}) {
    const ks = await keys(host);
    await robots(host, new URL(url).origin, ks);
    const u = new URL(url), mine = load().robots[host]?.mine;
    if (mine && !allowedBy(mine, u.pathname + u.search)) throw Object.assign(new Error(`${host} asks NomadLibrary in its robots.txt not to read this`), { permanent: true, declined: true });
    for (let attempt = 0; ; attempt++) {
      await turn(host, ks, attempt ? RETRY_WAIT : 0);
      bump("requests");
      if (env.POLITE_TRACE) log(`  ask ${new Date(now()).toISOString().slice(11, 23)} ${host}`);
      const t0 = now(); let r = null, err = null;
      try { r = await F(url, { ...init, signal: AbortSignal.timeout(60e3) }); }
      catch (e) { if (e.permanent) throw e; if (e.name === "TimeoutError" || e.name === "AbortError") bump("timeouts"); err = e; }
      const t1 = now(), d = t1 - t0;
      next.set(ks[0], Math.max(next.get(ks[0]) || 0, t1 + Math.min(d, 30e3)));   // never ask faster than it answers
      if (r?.hops) {   // the catalog sent us on: those were requests too, so its clocks move on by as many
        const f = quietAt(host, t1) ? 1 : DAY;
        for (const k of ks) next.set(k, Math.max(next.get(k) || 0, t1) + r.hops * gap(k, host, f));
        asked(ks, host, r.hops); stats.requests += r.hops; stats.redirects = (stats.redirects || 0) + r.hops;
      }
      if (r) {
        if (r.ok || (init.redirect === "manual" && r.status >= 300 && r.status < 400)) { good(host, ks); return r; }
        if (r.status === 403) bump("http403");
        else if (r.status === 429) bump("http429");
        else if (r.status >= 500) bump("http5xx");
        const ra = retryAfterMs(r, t1);
        // A saved plan means the catalog already answered in an earlier slice (Gold Coast, 12.10.26).
        if (r.status === 429 || (r.status === 503 && ra) || (r.status === 403 && (resuming || answered.has(host)))) {
          throw rest(ks, host, `refused us (HTTP ${r.status})`, REFUSED, ra);
        }
        err = new Error(`HTTP ${r.status} from ${host}`);
        if (r.status < 500) throw Object.assign(err, { permanent: true });   // a missing page or a closed door is an answer, not trouble
      }
      if (attempt === 0) { bump("retries"); continue; }
      const n = (fails.get(host) || 0) + 1; fails.set(host, n);
      if (n >= TROUBLE_AFTER) { fails.delete(host); throw rest(ks.filter(k => !k.startsWith("d:")), host, `no good answer ${n} times in a row`, TROUBLE); }
      throw err;
    }
  }
  // until when an address is resting, by what was saved (no DNS): 0 = free to ask
  function resting(host, t = now()) {
    let until = 0;
    for (const [k, s] of Object.entries(load().servers)) if (s.hold > t && (k === "h:" + host || k === "d:" + parentKey(host) || s.hosts?.includes(host))) until = Math.max(until, s.hold);
    return until;
  }
  // a catalog whose robots.txt tells NomadLibrary by name to stay out (read within the last week)
  const declined = (host, t = now()) => { const c = load().robots[host]; return !!(c?.mine && t - c.at < 7 * 864e5 && !allowedBy(c.mine, "/")); };
  function summary(t = now()) {
    const seen = new Map();
    for (const [k, s] of Object.entries(load().servers)) if (s.hold > t && !k.startsWith("i:")) seen.set(k.slice(2), { server: k.slice(2), until: new Date(s.hold).toISOString(), why: s.why, rests: s.strikes });
    const rb = Object.entries(S.robots);
    if (S.tally) save();
    return { asked: S.tally ? { day: S.tally.day, ...top(S.tally.n), before: S.tally.before } : undefined, libGapSec: LIB / 1e3, serverGapSec: SRV / 1e3, dayFactor: DAY, resting: [...seen.values()],
      crawlDelay: Object.fromEntries(rb.filter(([, v]) => v.delay > LIB / 1e3).map(([h, v]) => [h, v.delay])), robotsDisallowAll: rb.filter(([, v]) => v.all && !v.mine).map(([h]) => h),
      askedUsToStop: rb.filter(([, v]) => v.mine && !allowedBy(v.mine, "/")).map(([h]) => h) };
  }
  // how many libraries of one shared server are worth reading side by side: enough to fill its clock, never more
  const sideBySide = host => Math.max(1, Math.ceil(Math.max(LIB, Math.min(load().robots[host]?.delay || 0, MAX_DELAY) * 1e3) / SRV));
  // a whole copy came through: earlier refusals by this address are forgiven
  const finished = host => { if (load().no?.[host]) { delete S.no[host]; save(); } };
  // refused us in the last 14 days, on a server it shares with other libraries: read after its neighbours (crawl.mjs)
  const refusedLately = (host, t = now()) => { const c = load().no?.[host]; return !!c && parentKey(host) !== host && t - c.at < 14 * 864e5; };
  return { request, resting, refusedLately, finished, summary, keys, sideBySide, declined };
}
