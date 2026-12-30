// Copies BiblioCommons libraries into one compressed static file each (snap/<slug>.json.gz).
//   node crawl.mjs --out out --state state [--budget-min 15] [--only slug,slug] [--dry]
// Runs on GitHub's computers (see .github/workflows/crawl.yml), never on a Cloudflare Worker.
//
// Guarantees:
//  - Resumable. Progress for a library is saved to --state after batches, so a time budget or crash loses nothing.
//  - A copy is published only when every page of every format is in and validation passes. A failed or paused
//    refresh leaves the previous complete copy untouched.
//  - Honest exit status: 0 = ok, 3 = nothing left to do, 4 = a library failed, 5 = the library gateway blocked us (run stops, progress kept).
//  - --dry writes to --out but never touches index.json, for experiments.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import dns from "node:dns/promises";
import net from "node:net";
import { makePolite, quietAt, parentKey } from "./polite.mjs";
import { tapeFetch } from "./plan-tape.mjs";
import { compare, stillTwin, leaders, OWN_DAYS } from "./twins.mjs";

const SITE = process.env.SITE_BASE || "https://library.nomadovernormal.com";
const GW = process.env.GATEWAY_BASE || "https://gateway.bibliocommons.com/v2/libraries";
// Say who we are. Since about 11.3.26 the gateway answers 403 to a Chrome user agent that lacks the rest of a real
// browser's headers (runs were blocked after ~40 requests); an honest program name passed 60 of 60 at ~1/s (11.21.26).
const UA = "NomadLibrary/1.0 (+https://library.nomadovernormal.com/for-libraries)";
const FMTS = [["BLURAY", "b"], ["DVD", "d"], ["VIDEO_GAME", "g"]];
const PAR = +(process.env.PARALLEL || 4);
const STALE_MS = +(process.env.STALE_DAYS || 21) * 864e5;            // full BiblioCommons copy (shelf status, removed titles)
const TOPUP_MS = +(process.env.TOPUP_HOURS || 20) * 36e5, TOPUP_MAX_PAGES = 12;   // daily top-up: newest titles only
const GATEWAY_PAUSE_MS = 20 * 6e4;           // after a block, later slices skip the gateway this long and keep copying readers
// ---- the gentle weekly rotation (11.21.26) ----------------------------------------------------------------------
// Since 11.10 the gateway refuses GitHub's address after ~35 to 65 requests in a row, at any pace. So the copier
// tiptoes: one short burst of at most GW_BURST gateway requests, then none for GW_GAP_MIN, and at most GW_DAY_MAX a
// day. Each day it tops up the BiblioCommons copies that are oldest, 1/ROTATION_DAYS of them (more only to catch up
// on copies older than ROTATION_DAYS), so every library gets its new Blu-rays, DVDs and games, with the shelf status
// and holds of those newest titles, about once a week. A 403 ends the burst at once (no probing): the next burst waits
// GW_BLOCK_GAP_MIN and is smaller. Same NomadLibrary user agent, one runner, no address tricks.
// No full BiblioCommons re-copies while rotating (~1,000 requests each would never fit). GW_BURST=0 = off (tests).
const GW_BURST = process.env.GW_BURST === undefined ? 30 : +process.env.GW_BURST, ROTATING = GW_BURST > 0;
const ROTATION_DAYS = +(process.env.ROTATION_DAYS || 7);
const GW_GAP_MS = +(process.env.GW_GAP_MIN || 60) * 6e4, GW_BLOCK_GAP_MS = +(process.env.GW_BLOCK_GAP_MIN || 180) * 6e4;
const GW_DAY_MAX = +(process.env.GW_DAY_MAX || 300), GW_MIN_BURST = 10;
let gwAllow = Infinity, gwUsed = 0;          // this burst: gateway requests allowed and made
const STUCK_RETRY_MS = +(process.env.STUCK_RETRY_DAYS || 7) * 864e5;
// a library that answered "no" eight times (a bot wall, a closed door) is asked again once a month, not once a week:
// 420 of them made up most of a night slice's failures on 12.18.26. Other failures are tried again after a week.
const REFUSED_RETRY_MS = +(process.env.REFUSED_RETRY_DAYS || 30) * 864e5;
const stuckWait = e => /^HTTP 40[135]\b|bot (gate|wall)|did not answer JSON/i.test(e || "") ? REFUSED_RETRY_MS : STUCK_RETRY_MS;
const MAX_ATTEMPTS = 8;                      // after this many failed runs a library is parked as "stuck" and shown in status
const backoffMs = n => Math.min(6 * 36e5 * n, 48 * 36e5);   // 6 h, 12 h, 18 h ... capped at 48 h between tries of a failing library
// Scheduled copies come only from visitor requests. --only is an explicit manual override.

const arg = (n, d) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg("out", "out"), STATE = arg("state", "state"), ONLY = arg("only", ""), DRY = process.argv.includes("--dry");
const BUDGET_MS = +arg("budget-min", 15) * 60e3, T0 = Date.now(), DEADLINE = T0 + BUDGET_MS;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const COOL_PROBE_MS = +(process.env.COOL_PROBE_MS || 60000);   // while blocked, one cheap probe per minute
const RETRY_BASE = +(process.env.RETRY_BASE_MS || 1000), PASS_WAIT = +(process.env.PASS_WAIT_MS || 20000);
const log = (...a) => console.log(...a);

// ---- row shaping (identical rows to the site's original crawler) ---------------------------------
const GENRES = [
  ["superhero", "superhero"], ["science fiction", "scifi"], ["horror", "horror"], ["romantic comed", "romcom"],
  ["comedy", "comedy"], ["comedies", "comedy"], ["animated", "animation"], ["animation", "animation"],
  ["children's", "family"], ["juvenile", "family"], ["family", "family"], ["fantasy", "fantasy"],
  ["war films", "war"], ["war ", "war"], ["western", "western"], ["musical", "musical"],
  ["biographical", "biography"], ["documentary", "documentary"], ["historical", "history"],
  ["thriller", "thriller"], ["suspense", "thriller"], ["crime", "crime"], ["detective", "crime"],
  ["mystery", "crime"], ["martial arts", "action"], ["action", "action"], ["adventure", "action"],
  ["sports", "sports"], ["romance", "romance"], ["foreign", "foreign"], ["television", "tv"], ["drama", "drama"],
];
const PLATFORMS = [
  [/switch\s*2/i, "Switch 2"], [/nintendo switch|\bswitch\b/i, "Switch"], [/playstation\s*5|\bps5\b/i, "PS5"],
  [/playstation\s*4|\bps4\b/i, "PS4"], [/xbox series|series x/i, "Xbox Series"], [/xbox one/i, "Xbox One"],
  [/xbox\s*360/i, "Xbox 360"], [/playstation\s*3|\bps3\b/i, "PS3"], [/playstation\s*2|\bps2\b/i, "PS2"], [/\bxbox\b/i, "Xbox"], [/\bwii u\b/i, "Wii U"], [/\bwii\b/i, "Wii"], [/3ds/i, "3DS"], [/nintendo ds\b/i, "DS"],
];
const PLAT_NAMES = new Set([...PLATFORMS.map(p => p[1]), "PC"]);   // a reader that names one outright is believed
const yearOf = v => { const m = String(v || "").match(/(19|20)\d{2}/); return m ? +m[0] : 0; };
const ART = /^(the|a|an|le|la|les|el|los|il)\s+/i;
const norm = t => String(t || "").toLowerCase().trim().replace(/\s*[:(\[].*$/, "").replace(/&/g, " and ")
  .replace(/[^a-z0-9 ]+/g, " ").replace(ART, "").replace(/\s+/g, " ").trim();
const normFull = t => String(t || "").toLowerCase().replace(/\(.*?\)|\[.*?\]/g, " ").replace(/&/g, " and ")
  .replace(/[^a-z0-9 ]+/g, " ").replace(ART, "").replace(/\s+/g, " ").trim();
const EDITION = /edition|widescreen|full ?screen|collector|anniversary|season|staffel\s+\d|series|volume|vol\.|director|cut|remaster|restored|special|deluxe|criterion|blu-?ray|dvd|4k|uhd|motion picture|film|movie/i;

function pick(c, disc, tv) {
  if (!c?.length) return null;
  if (disc) {
    const ok = c.filter(r => !r[3] || r[3] <= disc + 1); if (ok.length) c = ok;
    const recent = c.filter(r => r[3] && disc - r[3] <= 2 && r[2] >= c[0][2] * 0.15);
    if (recent.length) c = recent;
  }
  const typed = c.filter(r => r[4] === (tv ? "s" : "m"));
  if (typed.length && typed[0][2] >= c[0][2] * 0.2) c = typed;
  return c[0];
}
function coverOf(url, seen) {
  if (!url) return "";
  try {
    const u = new URL(url);
    if (u.hostname === "secure.syndetics.com" && u.searchParams.get("type") === "xw12") {
      const client = u.searchParams.get("client") || "";
      if (!seen.client) seen.client = client;
      if (client === seen.client)
        return "~" + (u.searchParams.get("isbn") || "").replace(/\/[A-Z]+\.(GIF|JPG)$/i, "") + "~" + (u.searchParams.get("upc") || "") + "~" + (u.searchParams.get("oclc") || "");
    }
  } catch {}
  return url;
}
// [id, title, sub, fmt, discYear, cover, onShelf, holds, genres, tv, platform, rating, votes, imdb, filmYear]
function shape(id, b, f, seen) {
  const br = b.briefInfo || {}, av = b.availability || {}, j = br.jacket || {};
  const subj = [...(br.subjectHeadings || []), ...(br.genreForm || [])].join(" | ").toLowerCase();
  const genres = [];
  for (const [needle, g] of GENRES) if (subj.includes(needle) && !genres.includes(g)) genres.push(g);
  const tv = /television|season \d|complete (series|season)/.test(subj + " " + (br.title || "") + " " + (br.subtitle || "")) ? 1 : 0;
  let plat = "";
  if (f === "g") { const hay = [br.title, br.subtitle, br.edition, br.callNumber].join(" "); for (const [re, p] of PLATFORMS) if (re.test(hay)) { plat = p; break; } }
  return [id, (br.title || "").trim(), (br.subtitle || "").trim(), f, yearOf(br.publicationDate),
    coverOf(j.medium || j.large || j.small || "", seen), (av.status === "AVAILABLE" || (av.availableCopies || 0) > 0) ? 1 : 0,
    av.heldCopies || 0, genres.slice(0, 4).join(","), tv, plat, 0, 0, "", 0];
}

// ---- network with bounded retries --------------------------------------------------------------
// 11.21.26: from GitHub's addresses the gateway now blocks after ~50 to 65 quick requests and lets us back in within
// 20 minutes, so it's asked once every ~7 s. The weekly rotation (GW_BURST above) keeps each burst under that.
const RATE = +(process.env.RATE || 0.15);    // gateway requests per second. Measured 10.11.26: the gateway allows ~480 requests then blocks an address for ~3 min; a steady 1.1/s ran 1,018 requests with no block
let nextSlot = 0;
async function slot() { const now = Date.now(), at = Math.max(nextSlot, now); nextSlot = at + 1000 / RATE; if (at > now) await sleep(at - now); }
const stats = { pages: 0, requests: 0, retries: 0, http429: 0, http403: 0, http5xx: 0, timeouts: 0, busyMs: 0 };
async function getJson(url, { tries = 4, timeout = 25e3, limit = false, headers = {} } = {}) {
  let delay = RETRY_BASE, last;
  for (let i = 0; i < tries; i++) {
    try {
      if (limit) {
        await slot();
        if (gwUsed >= gwAllow) { const b = new Error("this burst's gateway requests are used up"); b.budget = true; throw b; }
        stats.requests++; gwUsed++;
      }
      const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json", ...headers }, signal: AbortSignal.timeout(timeout) });
      if (r.ok) return await r.json();
      last = new Error(`HTTP ${r.status}`);
      if (r.status === 403) { stats.http403++; last.blocked = true; throw last; }   // do not hammer a block: report it to the caller
      if (r.status === 429 || r.status >= 500) {
        stats[r.status === 429 ? "http429" : "http5xx"]++;
        const ra = Number(r.headers.get("retry-after"));
        delay = ra > 0 ? Math.min(ra * 1000, 60e3) : delay;
      } else { last.permanent = true; throw last; }
    } catch (e) {
      if (e.permanent || e.blocked || e.budget) throw e;
      if (e.name === "TimeoutError" || e.name === "AbortError") stats.timeouts++;
      last = last && last.message.startsWith("HTTP") ? last : e;
    }
    if (i < tries - 1) { stats.retries++; await sleep(delay); delay = Math.min(delay * 3, 60e3); }
  }
  throw last;
}
const pageUrl = (slug, fmt, n) => `${GW}/${slug}/bibs/search?query=*&searchType=bl&f_FORMAT=${fmt}&limit=25&page=${n}&sort=newly_acquired`;

// ---- IMDb ratings: the static shards the site already serves. Optional, never allowed to stall a copy ----
const shardCache = new Map();
const shardKey = k => (k + "_").slice(0, 2).replace(/ /g, "_");
let shardFailures = 0;
async function shard(k) {
  const s = shardKey(k);
  if (!shardCache.has(s)) shardCache.set(s, (async () => {
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetch(`${SITE}/ix/${s}.json`, { signal: AbortSignal.timeout(15e3) });
        if (r.ok && /json/i.test(r.headers.get("content-type") || "")) return await r.json();
        if (r.ok || r.status === 404) return {};     // the site answers a missing shard with its home page: no ratings live there
      } catch {}
      await sleep(500 * 3 ** i);
    }
    shardFailures++;
    return null;                                      // a real failure, counted and surfaced
  })());
  return shardCache.get(s);
}
async function attachRatings(rows) {
  let degraded = 0;
  await Promise.all(rows.map(async r => {
    if (r[3] === "g") return;
    const k = norm(r[1]); if (!k) return;
    const sub = r[2].replace(/\s*\/.*$/, "").trim();
    const tail = [r[1].includes(":") ? r[1].split(":").slice(1).join(" ") : "", sub].join(" ").trim();
    let m = null, broken = false;
    if (tail) { const k2 = normFull(r[1] + " " + sub); const sh = await shard(k2); if (sh === null) broken = true; else m = pick(sh[k2], r[4], r[9]); }
    if (!m && !broken && (!tail || EDITION.test(tail))) { const sh = await shard(k); if (sh === null) broken = true; else m = pick(sh[k], r[4], r[9]); }
    if (broken) degraded++;
    if (m) { r[11] = m[1]; r[12] = m[2]; r[13] = m[0]; r[14] = m[3] || 0; }
  }));
  return degraded;
}

// ---- other catalog systems (readers/<system>.mjs), ids like "vega.sdpl.na5.iiivega.com" ----------------------
// A reader turns one catalog system's public search into rows. The copier owns pacing and retries (ctx.fetch).
const isReader = id => id.includes(".");
const READERS = {};
async function readerFor(id) {
  const sys = id.split(".")[0];
  if (!/^[a-z0-9]+$/.test(sys) || !fs.existsSync(new URL(`./readers/${sys}.mjs`, import.meta.url))) throw Object.assign(new Error(`no reader for ${sys}`), { permanent: true });
  return (READERS[sys] ||= await import(`./readers/${sys}.mjs`));
}
// url: the catalog link a visitor gave (from the wanted list, then kept in the state and the index for refreshes);
// Polaris and Enterprise need it for the path and the branch/profile that the id only names.
function readerLib(R, id, url) {
  const lib = R.libFromUrl(url || "https://" + id.slice(id.indexOf(".") + 1).split("_")[0] + "/");
  if (!lib || lib.id !== id) throw Object.assign(new Error(`reader does not recognise ${id}`), { permanent: true });
  return lib;
}
// ---- catalog links come from visitors, so every address (and every redirect hop) must be a public internet host:
// never loopback, private, link-local (cloud metadata), CGNAT, multicast or reserved space, by name or by IP.
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const x = ip.toLowerCase();
  const m = x.match(/^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/); if (m) return privateIp(m[1]);
  return x === "::" || x === "::1" || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || x.startsWith("2001:db8") || x.startsWith("::ffff:");
}
async function assertPublic(url) {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw Object.assign(new Error("refused: not a web address"), { permanent: true });
  if (u.username || u.password) throw Object.assign(new Error("refused: address carries a login"), { permanent: true });
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
  if (!addrs.length || addrs.some(a => privateIp(a.address))) throw Object.assign(new Error("refused: not a public internet address"), { permanent: true });
}
// fetch that checks the address first and follows redirects by hand, checking each hop
async function publicFetch(url, init = {}) {
  let cur = url;
  for (let hop = 0; hop < 8; hop++) {
    await assertPublic(cur);
    const r = await fetch(cur, { ...init, redirect: "manual" });
    if (init.redirect === "manual" || r.status < 300 || r.status >= 400 || !r.headers.get("location")) { r.hops = hop; return r; }   // polite.mjs counts every hop as a request
    cur = new URL(r.headers.get("location"), cur).href;
    if (r.status === 303 || ((r.status === 301 || r.status === 302) && init.method && init.method !== "GET" && init.method !== "HEAD")) init = { ...init, method: "GET", body: undefined };
  }
  throw Object.assign(new Error("refused: too many redirects"), { permanent: true });
}
// errors are published (status.json, public Actions logs): never echo what a remote page said, only our own words
function cleanError(msg) {
  return String(msg || "failed").replace(/\s*\(\d+ bytes\):[\s\S]*$/, "").replace(/<[^>]*>?/g, "").replace(/\s+/g, " ").trim().slice(0, 140);
}
// ---- every library's own catalog is asked through polite.mjs: one clock per shared server, slower by day, a rest
// after any refusal (12.3.26). The rules and their numbers are at the top of that file.
const polite = makePolite({
  file: path.join(STATE, "polite.json"), log, stats,
  fetch: (url, init = {}) => publicFetch(url, { ...init, headers: { "User-Agent": UA, ...(init.headers || {}) } }),
  lookup: async host => net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).filter(a => a.family === 4).map(a => a.address).sort(),
});
// ---- Evergreen pacing (issue #74, 12.3.26) ---------------------------------------------------------------------
// A system host (Galen Charlton) blocked us: 146 requests in one minute to one shared catalog reached through six
// library addresses, each paced on its own. Now, per the host's asks:
//  - pacing is per shared catalog: libraries whose addresses resolve to the same server share one clock;
//  - at most one search (open-ils.search.*) every 2 minutes, at most one record call (supercat) every 5 seconds,
//    every other request also 5 seconds apart; twice as slow from 8 a.m. Eastern to 9 p.m. Pacific (US daytime);
//  - any answer other than 200 (or a timeout) stops that catalog for 6 h, doubling up to 48 h, with no retries;
//  - the clocks are saved in the state folder, so the 15 minute slices of a run can't restart them.
const EG_SEARCH_MS = +(process.env.EG_SEARCH_SEC ?? 120) * 1e3, EG_RECORD_MS = +(process.env.EG_RECORD_SEC ?? 5) * 1e3;
const EG_HOLD_MS = n => Math.min(6 * 36e5 * 2 ** Math.max(0, n - 1), 48 * 36e5);
const egPacePath = () => path.join(STATE, "evergreen-pace.json");
let egPace = null;
const egLoad = () => (egPace ||= readJson(egPacePath(), {}));
const egSave = () => { try { fs.writeFileSync(egPacePath(), JSON.stringify(egPace)); } catch {} };
const egGroups = new Map();
async function egGroup(host) {
  if (!egGroups.has(host)) {
    let key = host.split(".").slice(-2).join(".");
    try { const a = await dns.lookup(host, { all: true }); const v4 = a.find(x => x.family === 4) || a[0]; if (v4) key = v4.address; } catch {}
    egGroups.set(host, key);
  }
  return egGroups.get(host);
}
function egDaytime(t = Date.now()) {
  const h = +new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(t);
  return h >= 8;   // 8 a.m. Eastern to midnight Eastern (= 9 p.m. Pacific)
}
let egChain = Promise.resolve();   // one Evergreen request booked at a time, so two lines can't take the same slot
async function egWait(host, url) {
  const g = await egGroup(host), P = egLoad(), s = (P[g] ||= { search: 0, any: 0, hold: 0, strikes: 0, hosts: [] });
  if (!s.hosts.includes(host)) s.hosts.push(host);
  const turn = egChain.then(async () => {
    if (s.hold > Date.now()) throw Object.assign(new Error(`catalog server resting after a non-200 answer until ${new Date(s.hold).toISOString()}`), { permanent: true, resting: true });
    const isSearch = /method=open-ils\.search\./.test(url), k = egDaytime() ? 2 : 1;
    const at = Math.max(Date.now(), s.any + EG_RECORD_MS * k, isSearch ? s.search + EG_SEARCH_MS * k : 0);
    if (at > Date.now()) await sleep(at - Date.now());
    s.any = Date.now(); if (isSearch) s.search = s.any; egSave();
  });
  egChain = turn.catch(() => {});
  await turn;
  return s;
}
function egRest(s, why) { s.strikes = (s.strikes || 0) + 1; s.hold = Date.now() + EG_HOLD_MS(s.strikes); egSave(); log(`::warning::evergreen ${s.hosts.join(", ")}: ${why}, resting until ${new Date(s.hold).toISOString()}`); }
function readerCtx(host, sys = "", copy = {}) {
  if (sys === "evergreen") return {
    log,
    async fetch(url, init = {}) {
      const s = await egWait(host, url);
      stats.requests++;
      let r;
      try { r = await publicFetch(url, { ...init, headers: { "User-Agent": UA, ...(init.headers || {}) }, signal: AbortSignal.timeout(60e3) }); }
      catch (e) { if (e.permanent) throw e; if (e.name === "TimeoutError" || e.name === "AbortError") stats.timeouts++; egRest(s, "no answer (" + cleanError(e.message) + ")"); throw Object.assign(e, { permanent: true }); }
      if (r.status === 200) { if (s.strikes) { s.strikes = 0; egSave(); } return r; }
      if (r.status === 429) stats.http429++; else if (r.status >= 500) stats.http5xx++; else if (r.status === 403) stats.http403++;
      egRest(s, "HTTP " + r.status);
      throw Object.assign(new Error(`HTTP ${r.status} from ${new URL(url).host}`), { permanent: true });
    },
  };
  return { log, fetch: (url, init = {}) => polite.request(host, url, init, copy) };
}
// 4K Ultra HD discs are Blu-rays with "4K" in the platform field (films have no platform), so the row layout stays the
// same (nomad-library #20). x.raw = the catalog's own title line, x.type = its format name, before any tidying.
// "4K restoration" says how the film was scanned, not what the disc is; a type named "Blu-ray/4K" says nothing either.
const UHD = /\b4k\b|\buhd\b|ultra[ -]?hd|ultra[ -]high[ -]def/i;
function is4K(x) {
  const t = [x.title, x.sub, x.raw].join(" | ").replace(/\b(?:new |in |from )*(?:a )?4k (?:uhd )?(?:digital |film |hdr )*(?:restor|remaster|master|transfer|scan)\w*/gi, " ");
  return UHD.test(t) || (UHD.test(x.type || "") && !/blu/i.test(x.type));
}
const NAMED = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
const plain = s => String(s || "").replace(/&#x([0-9a-f]{1,6});/gi, (m, h) => parseInt(h, 16) < 0x110000 ? String.fromCodePoint(parseInt(h, 16)) : m)
  .replace(/&#(\d{1,7});/g, (m, n) => +n < 0x110000 ? String.fromCodePoint(+n) : m).replace(/&(amp|quot|apos|lt|gt|nbsp);/g, (m, n) => NAMED[n]);
function shapeReader(x) {
  x = { ...x, title: plain(x.title), sub: plain(x.sub) };      // some catalogs send "&#x59EB;" inside their titles
  const subj = String(x.subj || "").toLowerCase(), genres = [];
  for (const [needle, g] of GENRES) if (subj.includes(needle) && !genres.includes(g)) genres.push(g);
  const tv = /television|season \d|complete (series|season)|\bseason\b|\bstaffel\s+\d/i.test([subj, x.title, x.sub].join(" ")) ? 1 : 0;
  let plat = "";
  if (x.f === "g") { const hay = [x.title, x.sub, x.plat].join(" "); for (const [re, p] of PLATFORMS) if (re.test(hay)) { plat = p; break; } if (!plat && PLAT_NAMES.has(x.plat)) plat = x.plat; }
  if (x.f === "b" && is4K(x)) plat = "4K";
  return [String(x.id), String(x.title || "").trim(), String(x.sub || "").trim(), x.f, +x.disc || 0, readerCover(x.cover),
    x.avail ? 1 : 0, +x.holds || 0, genres.slice(0, 4).join(","), tv, plat, 0, 0, "", 0];
}
async function crawlReader(id, st) {
  const R = await readerFor(id);
  st.url = st.url || urls.get(id) || index[id]?.url || "";
  const lib = readerLib(R, id, st.url), ctx = readerCtx(lib.host, R.system, { resuming: !!st.plan });
  // a reader that looks covers up record by record (Sierra's cut-off UPCs) skips titles whose mirror copy already has a
  // working cover (published copy or seed), and stops looking a minute before the slice's time budget
  ctx.deadline = DEADLINE;
  if (st.ck) lib._ck = st.ck;      // Encore's search lives in its session: the next slice carries on in the same one
  ctx.have = rid => st.ids.has(String(rid));   // already in this copy (under another format)
  const known = new Set(), strips = [];
  for (const bc of mirrorOf.get(id) || []) {
    const m = MIRRORS[bc], cut = k => k.slice(m.prefix.length);
    strips.push(m.strip ? new RegExp(m.strip) : null);
    try { const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(OUT, "snap", bc + ".json.gz")))); for (const r of d.rows || []) if (String(r[0]).startsWith(m.prefix) && shortCover(r[5], d.sc)) known.add(cut(r[0])); } catch {}
    for (const k of Object.keys(seedCovers(bc)?.c || {})) if (k.startsWith(m.prefix)) known.add(cut(k));
  }
  ctx.hasCover = rid => strips.some(re => known.has(re ? String(rid).replace(re, "") : String(rid)));
  if (!st.plan) {
    // the plan step checks the slice's time budget too: a Vega catalog asking 180 s between requests (whl-nls) spent
    // hours splitting year ranges inside one 15 minute slice on 12.18.26, and nothing was published until it was cancelled
    // (a reader that catches the stop would make a short plan, so a plan that hit the budget is not used). What the
    // catalog already answered is kept on a tape (plan-tape.mjs): the next slice carries on from there, it never asks twice.
    let late = false;
    const live = (url, init) => { if (Date.now() > DEADLINE) { late = true; throw Object.assign(new Error("time budget"), { budget: true }); } return ctx.fetch(url, init); };
    const planCtx = { ...ctx, fetch: tapeFetch(st, live) };
    let plan;
    try { plan = await R.plan(lib, planCtx); } catch (e) { if (late) { saveState(st); return { result: "paused" }; } throw e; }
    if (late) { saveState(st); return { result: "paused" }; }
    delete st.tape;
    st.plan = plan;
    if (!st.plan.length) return { result: "failed", error: "the catalog lists no DVDs, Blu-rays or games" };
    for (const t of st.plan) { t.key = t.key || t.f; st.fmts[t.key] = { pages: Math.max(1, t.pages), count: t.count || 0 }; st.done[t.key] = new Set(); }
    st.rec = R.recordTemplate(lib); st.sys = R.system;
    if (R.libraryName) st.libName = await R.libraryName(lib, ctx).catch(() => "") || "";
    saveState(st);
  }
  const P = Math.max(1, +(process.env.READER_PARALLEL || 2));
  let lastSave = Date.now();
  for (const t of st.plan) {
    const F = st.fmts[t.key], done = st.done[t.key];
    for (let pass = 0; pass < 2; pass++) {
      const todo = []; for (let n = 1; n <= F.pages; n++) if (!done.has(n)) todo.push(n);
      if (!todo.length) break;
      if (pass === 1) { log(`  ${id} ${t.key}: retrying ${todo.length} page(s) once more`); await sleep(PASS_WAIT); }
      for (let i = 0; i < todo.length; i += P) {
        if (Date.now() > DEADLINE) { saveState(st); return { result: "paused" }; }
        const batch = todo.slice(i, i + P);
        const before = st.rows.length;
        const got = await Promise.allSettled(batch.map(n => R.page(lib, t, n, ctx)));
        got.forEach((g, k) => {
          if (g.status !== "fulfilled") { log(`  ${id} ${t.key} page ${batch[k]}: ${g.reason?.message}`); return; }
          if (lib._ck) st.ck = lib._ck;
          for (const x of g.value) if (x?.id && x.title && !st.ids.has(String(x.id))) { st.ids.add(String(x.id)); st.rows.push(shapeReader({ ...x, f: x.f || t.f })); }
          if (g.value.left) { st.left ||= {}; st.left[t.key] = (st.left[t.key] || 0) + g.value.left; }
          done.add(batch[k]); stats.pages++;
        });
        // Arena copies can span days. Use the site's existing [time, row count] batches for "as of".
        if (st.sys === "axiell" && st.rows.length > before) (st.adds ||= []).push([Date.now(), st.rows.length - before]);
        // the catalog has stopped listing (Encore lost our search): the other pages would be empty too, so none is asked
        const over = got.find(g => g.status === "rejected" && g.reason?.over);
        if (over) return { result: "failed", error: over.reason.message };
        // the catalog asked us to stop (or is struggling): keep what we have and come back after its rest
        if (got.some(g => g.status === "rejected" && g.reason?.resting)) { saveState(st); return { result: "resting" }; }
        if (Date.now() - lastSave > 60e3) { saveState(st); lastSave = Date.now(); }
      }
    }
    const missing = F.pages - done.size;
    if (missing > 0) { saveState(st); return { result: "failed", error: `${missing} of ${F.pages} ${t.key} pages still failing after retries` }; }
  }
  return { result: "done" };
}

// IMDb genres (public/ix/genres.json on the site, built by tools/build_genres.py) for catalogs with no genre headings.
const GL = { h: "horror", c: "comedy", a: "action", t: "thriller", k: "crime", d: "drama", n: "animation", f: "family", y: "fantasy",
  r: "romance", o: "documentary", w: "western", x: "war", m: "musical", b: "biography", i: "history", s: "sports", S: "scifi" };
let imdbGenres = null;
async function genreMap() {
  if (imdbGenres) return imdbGenres;
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(`${SITE}/ix/genres.json`, { signal: AbortSignal.timeout(30e3) }); if (r.ok && /json/i.test(r.headers.get("content-type") || "")) return (imdbGenres = await r.json()); } catch {}
    await sleep(1000 * 3 ** i);
  }
  log("::warning::IMDb genre list unavailable; rows keep catalog genres only");
  return (imdbGenres = {});
}
// Catalogs give feature films the subject "documentary" for the making-of on the disc (The Lord of the Rings, Modern
// Family, Borat: nomad-library #56). When IMDb knows the film well and doesn't call it one, the tag goes. A title with a
// subtitle of its own ("The Return of the King: Beyond the Movie") may be a real one matched to the film, so it stays.
const DOC_VOTES = 25000, PRESSING = /edition|widescreen|full ?screen|collector|season|series|volume|vol\.|director.?s cut|remaster|restored|deluxe|criterion|blu-?ray|dvd|4k|uhd/i;
function dropFalseDocs(rows, G) {
  let n = 0;
  for (const r of rows) {
    if (!r[13] || !(r[12] >= DOC_VOTES) || !/\bdocumentary\b/.test(r[8] || "") || (r[2] && !PRESSING.test(r[2]))) continue;
    const L = G?.[String(r[13]).replace(/^tt0*/, "")];
    if (!L || L.includes("o")) continue;
    r[8] = r[8].split(",").filter(g => g !== "documentary").join(","); n++;
  }
  return n;
}
// all: every row gets IMDb's genres added (catalogs without headings); otherwise only rows with no genres at all
async function attachGenres(rows, all) {
  const G = await genreMap();
  for (const r of rows) {
    if (!r[13] || (!all && r[8])) continue;
    const L = G[String(r[13]).replace(/^tt0*/, "")]; if (!L) continue;
    const have = r[8] ? r[8].split(",") : [];
    const add = [...L].map(c => GL[c]).filter(Boolean);
    if (L.includes("r") && L.includes("c")) add.unshift("romcom");
    for (const g of add) if (!have.includes(g)) have.push(g);
    r[8] = have.slice(0, 5).join(",");
  }
  dropFalseDocs(rows, G);
}

// ---- state ------------------------------------------------------------------------------------
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const writeAtomic = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p + ".tmp", data); fs.renameSync(p + ".tmp", p); };
const toRanges = set => { const a = [...set].sort((x, y) => x - y), out = []; for (const n of a) { const l = out[out.length - 1]; if (l && n === l[1] + 1) l[1] = n; else out.push([n, n]); } return out; };
const fromRanges = rs => { const s = new Set(); for (const [a, b] of rs || []) for (let n = a; n <= b; n++) s.add(n); return s; };

function loadState(slug) {
  const j = readJson(path.join(STATE, slug + ".json"), null);
  if (!j) return null;
  const ids = new Set(j.rows.map(r => r[0]));
  return { ...j, ids, done: Object.fromEntries(Object.entries(j.fmts).map(([f, v]) => [f, fromRanges(v.done)])) };
}
function saveState(st) {
  const fmts = {};
  for (const [f, v] of Object.entries(st.fmts)) fmts[f] = { pages: v.pages, count: v.count, done: toRanges(st.done[f]) };
  const { ids, done, ...rest } = st;
  writeAtomic(path.join(STATE, st.slug + ".json"), JSON.stringify({ ...rest, fmts }));
}

// Wait out a block. Returns seconds waited, or null if the run's time budget ran out first.
async function coolDown(slug) {
  const t0 = Date.now(), asked = stats.requests - reqsAtRecovery;
  log(`  gateway blocked us after ${asked} requests since the last block; probing once a minute`);
  while (Date.now() + COOL_PROBE_MS < DEADLINE) {
    await sleep(COOL_PROBE_MS);
    try { await getJson(pageUrl(slug, "DVD", 1), { tries: 1, limit: true }); }
    catch (e) { if (e.blocked) continue; else continue; }
    const secs = Math.round((Date.now() - t0) / 1e3);
    status.gateway.blocks.push({ at: new Date(t0).toISOString(), requestsBefore: asked, blockedSeconds: secs, recovered: true });
    status.gateway.blocks = status.gateway.blocks.slice(-40);
    reqsAtRecovery = stats.requests;
    log(`  gateway let us back in after ${secs} s (it had allowed ${asked} requests)`);
    return secs;
  }
  status.gateway.blocks.push({ at: new Date(t0).toISOString(), requestsBefore: asked, blockedSeconds: Math.round((Date.now() - t0) / 1e3), recovered: false });
  status.gateway.blocks = status.gateway.blocks.slice(-40);
  return null;
}

// ---- one library ------------------------------------------------------------------------------
// returns { result: "done" | "paused" | "failed", ... }
async function crawlLibrary(slug, st) {
  const seen = { client: st.sc || "" };
  const take = (d, f) => {
    const bibs = d.entities?.bibs || {};
    for (const res of d.catalogSearch?.results || []) {
      const id = res.representative;
      if (bibs[id] && !st.ids.has(id)) { st.ids.add(id); st.rows.push(shape(id, bibs[id], f, seen)); }
    }
    st.sc = seen.client;
  };
  let lastSave = Date.now(), blockedBatches = 0;
  for (const [fmt, f] of FMTS) {
    if (!st.fmts[fmt]) {
      const first = await getJson(pageUrl(slug, fmt, 1), { limit: true });
      const pg = first.catalogSearch?.pagination || {};
      st.fmts[fmt] = { pages: Math.max(1, pg.pages || 1), count: pg.count || 0 };
      st.done[fmt] = new Set([1]); take(first, f); stats.pages++;
    }
    const F = st.fmts[fmt], done = st.done[fmt];
    for (let pass = 0; pass < 2; pass++) {
      const todo = []; for (let n = 1; n <= F.pages; n++) if (!done.has(n)) todo.push(n);
      if (!todo.length) break;
      if (pass === 1) { log(`  ${slug} ${fmt}: retrying ${todo.length} page(s) once more`); await sleep(PASS_WAIT); }
      for (let i = 0; i < todo.length; i += PAR) {
        if (Date.now() > DEADLINE) { saveState(st); return { result: "paused" }; }
        const batch = todo.slice(i, i + PAR), tb = Date.now();
        const got = await Promise.allSettled(batch.map(n => getJson(pageUrl(slug, fmt, n), { tries: 4, limit: true })));
        got.forEach((g, k) => { if (g.status === "fulfilled") { take(g.value, f); done.add(batch[k]); stats.pages++; } });
        stats.busyMs += Date.now() - tb;
        if (got.some(g => g.status === "rejected" && g.reason?.budget)) { saveState(st); return { result: "paused" }; }
        if (ROTATING && got.some(g => g.status === "rejected" && g.reason?.blocked)) {   // tiptoeing: never probe a block
          saveState(st); return { result: "blocked", error: `the library gateway answered 403 (blocked) after ${gwUsed} requests this burst` };
        }
        // The gateway answering 403 to a whole batch (twice running) means this address is blocked. Stop asking,
        // wait with one cheap probe a minute until it lets us back in, then carry on. The pages that failed are
        // retried in the second pass. Records every block so the real sustainable rate is known, not guessed.
        if (got.every(g => g.status === "rejected" && g.reason?.blocked)) {
          if (++blockedBatches >= 2) {
            saveState(st);
            const cool = await coolDown(slug);
            if (cool === null) return { result: "blocked", error: `the library gateway kept answering 403 (blocked); gave up waiting after ${stats.requests} requests this run` };
            blockedBatches = 0;
          }
        } else blockedBatches = 0;
        if (Date.now() - lastSave > 60e3) { saveState(st); lastSave = Date.now(); }
      }
    }
    const missing = F.pages - done.size;
    if (missing > 0) { saveState(st); return { result: "failed", error: `${missing} of ${F.pages} ${fmt} pages still failing after retries` }; }
  }
  return { result: "done" };
}

// ---- daily top-up of a BiblioCommons copy -------------------------------------------------------
// The gateway lists each format newest-acquired first, so new discs are on the first pages. Read until a page brings
// nothing new, add those titles to the published copy, and refresh the shelf status of the titles seen on the way.
// A few requests per library instead of a full copy's ~1,000, so every library gets its new arrivals every day.
async function topUp(slug) {
  const file = path.join(OUT, "snap", slug + ".json.gz");
  let d; try { d = JSON.parse(zlib.gunzipSync(fs.readFileSync(file))); } catch { return { result: "failed", error: "could not read the current copy" }; }
  const byId = new Map(d.rows.map(r => [r[0], r])), seen = { client: d.sc || "" }, fresh = [];
  let updated = 0;
  const g0 = gwUsed, maxPages = ROTATING ? Math.max(1, Math.floor(gwBurst() / FMTS.length)) : TOPUP_MAX_PAGES;   // a whole top-up fits one burst
  for (const [fmt, f] of FMTS) {
    for (let n = 1; n <= maxPages; n++) {
      if (Date.now() > DEADLINE) return { result: "paused" };
      const g = await getJson(pageUrl(slug, fmt, n), { tries: 3, limit: true }); stats.pages++;
      const bibs = g.entities?.bibs || {}; let added = 0;
      for (const res of g.catalogSearch?.results || []) {
        const id = res.representative; if (!bibs[id]) continue;
        const row = shape(id, bibs[id], f, seen), old = byId.get(id);
        if (old) { if (old[6] !== row[6] || old[7] !== row[7]) { old[6] = row[6]; old[7] = row[7]; updated++; } }
        else { byId.set(id, row); fresh.push(row); added++; }
      }
      if (!added || n >= (g.catalogSearch?.pagination?.pages || 1)) break;
    }
  }
  if (fresh.length) { await attachRatings(fresh); await attachGenres(fresh, false); }
  return { result: "topped", d, fresh, updated, sc: seen.client, cost: gwUsed - g0 };
}
// adds: [[when, count], ...] newest first. The first `count` rows were added (and their shelf status read) at `when`,
// the next batch before that, and every row after the batches has the full copy's status. The site shows it as
// "as of <date>" when it can't ask the library live. Copies topped before adds existed (11.21.26) get their one
// earlier batch back from the row order: a copy lists Blu-ray, DVD, games in that order, so the first row where the
// order goes backwards is where the full copy starts (0 = can't tell; those rows then claim the older date).
const FMT_RANK = { b: 0, d: 1, g: 2 };
function legacyAdds(d, full) {
  if (!(d.finished > full)) return [];
  for (let i = 1; i < d.rows.length; i++) if (FMT_RANK[d.rows[i][3]] < FMT_RANK[d.rows[i - 1][3]]) return [[d.finished, i]];
  return [];
}
function publishTopUp(slug, r) {
  const now = Date.now(), d = r.d, prev = index[slug] || {};
  const full = prev.full || prev.finished || d.full || d.finished;
  // while rotating, a top-up always rewrites the copy so its date (the site's "updated <date>") says when it was read
  if (r.fresh.length || r.updated || ROTATING) {
    const rows = [...r.fresh, ...d.rows];
    if (!DRY && guardCopy(slug, rows, r.sc || d.sc || "", { titles: false })) { index[slug] = { ...prev, full, topped: now, tc: r.cost }; return; }
    const adds = [...(r.fresh.length ? [[now, r.fresh.length]] : []), ...(Array.isArray(d.adds) ? d.adds : legacyAdds(d, full))].slice(0, 60);
    const extra = d.rec ? `,"rec":${JSON.stringify(d.rec)},"sys":${JSON.stringify(d.sys || "")}${d.na ? ',"na":1' : ""}` : "";
    const raw = `{"ver":${now},"finished":${now},"full":${full},"adds":${JSON.stringify(adds)},"total":${rows.length},"sc":${JSON.stringify(r.sc || d.sc || "")}${extra},"rows":[${rows.map(x => JSON.stringify(x)).join(",")}]}`;
    const gz = zlib.gzipSync(raw, { level: 9 });
    if (!DRY) writeAtomic(path.join(OUT, "snap", slug + ".json.gz"), gz);
    index[slug] = { ...prev, finished: now, full, topped: now, total: rows.length, bytes: gz.length, rawBytes: raw.length, tc: r.cost };
  } else index[slug] = { ...prev, full, topped: now, tc: r.cost };
}

// A PAC that ignores the video game filter answers its whole catalog: books listed as games (100,000 at Denver, Longview,
// CCS, Pierce County, Collierville; fixed in the reader 12.2.26). No library we read lends more than 8,000 games.
function dropFalseGames(rows) {
  let g = 0; for (const r of rows) if (r[3] === "g") g++;
  if (g <= 8000 || g < (rows.length - g) * 1.5) return 0;
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i][3] === "g") rows[i] = null;
  rows.splice(0, rows.length, ...rows.filter(Boolean));
  return g;
}
function validate(rows, st, prev) {
  const problems = [];
  // A list of every kind of video counts tapes and streaming titles too, which the reader leaves out: Richmond BC's 3,879 discs
  // and games were read in full and thrown away 5 times "for a catalog of 13,794" (12.28.26). At most 85% can be left out that
  // way: beyond that the reader probably no longer recognizes a disc.
  const expected = Object.entries(st.fmts).reduce((n, [f, v]) => n + v.count - Math.min(st.left?.[f] || 0, Math.floor(v.count * 0.85)), 0);
  if (!rows.length) problems.push("no titles");
  const bad = rows.filter(r => !Array.isArray(r) || r.length !== 15 || !r[0] || !r[1]).length;
  if (bad > rows.length * 0.02) problems.push(`${bad} malformed rows`);
  // several results can share one representative record, so unique rows run 5 to 15 percent under the catalog's count
  // a reader's formats can overlap much more: Enterprise catalogs that file one disc under two format values count
  // every title twice (Arrowhead 20,852 titles for a count of 42,231; Portage, Randolph, Lewis & Clark the same)
  if (expected && rows.length < expected * (st.rec ? 0.4 : 0.7)) problems.push(`only ${rows.length} unique titles for a catalog of ${expected}`);
  // a copy made before its reader was fixed (retry.json) may have been too big: books copied as games, a whole consortium
  const fixedAt = Date.parse(RETRY[String(st.slug || "").split(".")[0]] || "") || 0;
  if (prev?.total && !(prev.finished < fixedAt) && rows.length < prev.total * 0.6) problems.push(`${rows.length} titles is far below the previous copy (${prev.total})`);
  // The catalog still counts about what the published copy has, but a fifth or more of it didn't arrive: pages went missing on
  // the way (Eastern Shore MD: 19,255 of 28,079, the copy before had 28,050; 12.28.26). Catalogs whose formats overlap never had 90%.
  if (expected && prev?.total >= expected * 0.9 && rows.length < Math.min(expected, prev.total) * 0.8 && !GUARD_ACCEPT[st.slug]) problems.push(`${rows.length} titles arrived of ${expected}, the previous copy has ${prev.total}`);
  return problems;
}

// the name goes into the copy too, for visitors who open it from a shared link (an address is not a name)
const MARKS = { acute: "\u0301", grave: "\u0300", uml: "\u0308", circ: "\u0302", tilde: "\u0303", cedil: "\u0327" };
// page titles as names: "Calexico Libraries Online            / All Locations", "Alad&iacute;"
// and the ones that name a page, not a library: 20 Enterprise catalogs were all called "Home Room" (12.21.26). No name is
// better: the site then shows the catalog's address.
const NO_NAME = /^(home ?(room|page)?|main( page)?|welcome|catalog(ue)?|library catalog(ue)?|search|bento|default|untitled|[a-z]+_(all)?)$/i;
const tidyName = n => String(n || "").replace(/&([a-z])(acute|grave|uml|circ|tilde|cedil);/gi, (_, l, m) => (l + MARKS[m]).normalize("NFC")).replace(/&amp;/g, "&").replace(/\s{3,}\/.*$/, "").replace(/\s+/g, " ").trim().replace(NO_NAME, "");
const nameField = n => n && !/^[a-z0-9.-]+\.[a-z]{2,}(_.*)?$/i.test(n) ? `,"name":${JSON.stringify(n)}` : "";
// Too few films with an IMDb rating means the list is full of books or music. IMDb's titles here are English, so a German
// or Spanish shelf matches fewer (published ones: 25 to 39%, books: 5 to 7%); Reutlingen's 18,525 titles were read and
// thrown away 10 times at 18% (12.19.26).
const NOT_ENGLISH = /^open\.|\.biblio\.|\.lmscloud\.net(_.*)?$|\.(de|at|ch|li|es|cat|fr|it|nl|be|se|no|dk|fi|is|ee|lv|lt|pl|cz|sk|hu|pt|jp|gr|qc\.ca)(_.*)?$/;
const ratedFloor = slug => NOT_ENGLISH.test(slug) ? 0.12 : 0.25;
// Arena loads jackets in a temporary Wicket session. Reuse the nationwide shelf's covers by IMDb id.
let shelfCovers;
async function attachShelfCovers(rows) {
  if (!rows.some(r => !r[5] && r[13])) return;
  shelfCovers ||= (async () => {
    try {
      const r = await fetch(`${SITE}/shelf.json`, { signal: AbortSignal.timeout(15e3) });
      if (r.ok) return new Map((await r.json()).rows.filter(x => x[13] && /^https:\/\//.test(x[5])).map(x => [x[13], x[5]]));
    } catch {}
    return new Map();
  })();
  const covers = await shelfCovers;
  for (const r of rows) if (!r[5] && r[13]) r[5] = covers.get(r[13]) || "";
}

async function finishLibrary(slug, st, name, index) {
  const rows = st.rows, fake = dropFalseGames(rows);
  if (fake) log(`  ${slug}: ${fake} books listed as games were left out`);
  const films = rows.filter(r => r[3] !== "g").length;
  const degraded = await attachRatings(rows);
  await attachGenres(rows, isReader(slug));
  if (st.sys === "axiell") await attachShelfCovers(rows);
  const problems = validate(rows, st, index[slug]);
  if (films >= 500) {
    const rated = rows.filter(r => r[3] !== "g" && r[11]).length;
    if (rated < films * ratedFloor(slug)) problems.push(`only ${rated} of ${films} films got a rating`);
  }
  if (degraded > rows.length * 0.02) problems.push(`ratings lookup failed for ${degraded} titles`);
  // The exception in retry.json for a whole system ("polaris") was meant for books copied as games: it doesn't cover films.
  // Edison (NJ) went from 48,046 titles to 9,820 through it, because its DVD filter came back empty once (12.22.26).
  // A library named in retry.json isn't excused either (Cornwall ON lost 5,937 DVDs that way, 12.24.26): a drop on purpose goes in guard-accept.json.
  {
    const before = (publishedCopy(slug)?.rows || []).filter(r => r[3] !== "g").length;
    if (before >= 500 && films < before * 0.6 && !GUARD_ACCEPT[slug]) problems.push(`${films} films is far below the previous copy (${before})`);
  }
  if (problems.length) return { result: "failed", error: "validation: " + problems.join("; ") };
  // validate() already judged the title count (with the retry.json exception), so the guard only judges covers here
  const worse = DRY ? null : guardCopy(slug, rows, st.sc || "", { titles: false });
  if (worse) return { result: "failed", error: "kept the published copy: " + worse };
  const finished = Date.now();
  // na: this catalog reports no shelf status at all (e.g. older LS2 PAC), so the page must not call everything checked out
  const na = st.rec && noShelf(rows);
  const extra = st.rec ? `,"rec":${JSON.stringify(st.rec)},"sys":${JSON.stringify(st.sys || "")}${na ? ',"na":1' : ""}` : "";
  const dates = st.adds ? `,"full":${st.startedAt},"adds":${JSON.stringify(st.adds)}` : "";
  const raw = `{"ver":${finished},"finished":${finished},"total":${rows.length},"sc":${JSON.stringify(st.sc || "")}${extra}${dates}${st.rec ? nameField((name === slug || /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(name)) && st.libName ? tidyName(st.libName) : name) : ""},"rows":[${rows.map(r => JSON.stringify(r)).join(",")}]}`;
  const gz = zlib.gzipSync(raw, { level: 9 });
  if (!DRY) {
    writeAtomic(path.join(OUT, "snap", slug + ".json.gz"), gz);
    index[slug] = { name: (name === slug || /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(name)) && st.libName ? tidyName(st.libName) : name, ...(st.rec ? { rec: st.rec, sys: st.sys, url: st.url || "" } : {}), ...(index[slug]?.solo ? { solo: index[slug].solo } : {}), finished, total: rows.length, bytes: gz.length, rawBytes: raw.length, expected: Object.values(st.fmts).reduce((n, v) => n + v.count, 0), pages: Object.values(st.fmts).reduce((n, v) => n + v.pages, 0) };
  } else writeAtomic(path.join(OUT, "dry", slug + ".json.gz"), gz);
  return { result: "done", total: rows.length, bytes: gz.length };
}

// ---- BiblioCommons libraries read through their own catalog (mirrors.json) ----------------------------------
// BiblioCommons sits on top of each library's own catalog (Polaris, Sierra, ...), and its record ids are
// "S<n>C<that catalog's record number>". So a reader copy of the library's own catalog can fill the BiblioCommons
// shelf with the same ids: Check at, Place a hold and saved favorites keep working, and the gateway is never asked.
// mirrors.json: { "<bc slug>": { "reader": "<reader id>", "url": "<catalog link>", "prefix": "S232C", "strip": "^b" (optional) } }
const MIRRORS = readJson(new URL("./mirrors.json", import.meta.url), {});
const RETRY = readJson(new URL("./retry.json", import.meta.url), {});
// hold.json: { "<system>": "why" } = no requests at all to that kind of catalog; the copies already made stay served
const HOLD = readJson(new URL("./hold.json", import.meta.url), {});
// several BiblioCommons libraries can sit on one shared catalog (a consortium), so a reader fills a list of them
const MIRROR_MIN_KEPT = +(process.env.MIRROR_MIN_KEPT || 0.8), MIRROR_MAX_SIZE = +(process.env.MIRROR_MAX_SIZE || 1.6);
const mirrorOf = new Map();
for (const [bc, m] of Object.entries(MIRRORS)) mirrorOf.set(m.reader, [...(mirrorOf.get(m.reader) || []), bc]);
// "https://secure.syndetics.com/index.aspx?isbn=X/SC.GIF&client=c&upc=U&oclc=O" -> "~X~U~O" (the site's short form)
// Cover links in the short Syndetics form "~isbn~upc~oclc" (the site builds the image link with the library's Syndetics
// client, "sc"). 12.18.26 cover audit of every copy: links that load nothing are turned into that form here:
// - Sierra skins put a disc's 12-digit UPC in the isbn slot (St Paul, Cincinnati): Syndetics answers a blank for it as
//   isbn and the real cover as upc, so a 12-digit "isbn" moves to upc.
// - Content Cafe jackets (Naperville, Hayward): those library accounts are switched off ("UserID is not set to active",
//   63 bytes of text). The number goes into the short form for the library's Syndetics client; a stray space or line
//   break inside the link (Hayward) is cut.
// - Encore BibImage thumbnails (Thunder Bay, Glendale): a 68-byte blank for every disc. Same: the upc/isxn goes into
//   the short form. A library with no Syndetics client gets no link, so the site shows its title card.
// a reader's own cover link, tidied (12.18.26 audit): Spydus puts the title, spaces and all, into its Syndetics link
// (nicaption=), and Sierra/Polaris skins file a disc's UPC in the isbn slot. A Syndetics link is rebuilt with only
// isbn, upc, oclc and the library's client; anything else just loses stray spaces and line breaks.
function readerCover(c) {
  c = String(c || "").trim();
  if (!/^https?:\/\//.test(c) || /no_image|\/1x1\.gif/i.test(c)) return "";
  if (/syndetics\.com/i.test(c)) {
    const q = k => (c.match(new RegExp("[?&]" + k + "=([^&/]*)", "i")) || [])[1] || "", client = q("client");
    const t = shortCover(c);
    if (client && t) { const [, isbn, upc, oclc] = t.split("~"); return `https://secure.syndetics.com/index.aspx?isbn=${isbn}/MC.GIF&client=${client}&upc=${upc}&oclc=${oclc}`; }
  }
  return c.replace(/[\s\x00-\x1f]+/g, "");
}
function isbn10ok(s) { let t = 0; for (let i = 0; i < 10; i++) t += (10 - i) * (/x/i.test(s[i]) ? 10 : +s[i]); return t % 11 === 0; }
const digits = v => (decodeURIComponent(String(v || "").replace(/\+/g, " ")).match(/[0-9]{8,14}[0-9X]?/i) || [""])[0];
function short3(isbn, upc, oclc) {
  isbn = digits(isbn); upc = digits(upc); oclc = String(oclc || "").replace(/\D/g, "");
  if (isbn && !/^(\d{9}[\dX]|\d{13})$/i.test(isbn)) { if (!upc) upc = isbn; isbn = ""; }
  // a 10-digit "isbn" that fails the ISBN-10 check digit is a cut-off UPC (Cincinnati): it loads a blank, so it is no cover
  if (isbn && isbn.length === 10 && !isbn10ok(isbn)) isbn = "";
  return isbn || upc || oclc ? "~" + isbn + "~" + upc + "~" + oclc : "";
}
function shortCover(c, sc) {
  c = String(c || "").replace(/[\s\x00-\x1f]+/g, "");
  if (!c) return "";
  const q = k => (c.match(new RegExp("[?&]" + k + "=([^&/]*)", "i")) || [])[1] || "";
  if (c[0] === "~") { const [, i, u, o] = c.split("~"); return short3(i, u, o); }
  if (/syndetics\.com/i.test(c)) return short3(q("isbn"), q("upc"), q("oclc"));
  if (/contentcafe\d*\.btol\.com/i.test(c)) return sc ? short3(q("Value"), "", "") : "";
  if (/\/iii\/encore\/home\?.*service=BibImage/i.test(c)) return sc ? short3(q("isxn"), q("upc"), "") : "";
  return c;
}
// a cover link with the library's own Syndetics account in it works as it is; without an account of our own to put in the
// short form's place, shortening it would lose the picture
// The same for Content Cafe accounts that still answer (Newmarket); EBSCO9 (Pima) is switched off.
const mirrorCover = (c, sc) => !sc && (/^https?:\/\/[^/]*syndetics\.com\/.*[?&]client=\w/i.test(c || "") || (/contentcafe\d*\.btol\.com/i.test(c || "") && !/EBSCO9/i.test(c))) ? c : shortCover(c, sc);
function seedCovers(bc) {
  try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL(`./seed/covers/${bc}.json.gz`, import.meta.url)))); } catch { return null; }
}
function seedTags(bc) {
  try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL(`./seed/tags/${bc}.json.gz`, import.meta.url)))); } catch { return null; }
}
const mergeTags = (now, before) => before ? [...new Set([...(now || "").split(","), ...before.split(",")].filter(Boolean))].join(",") : now;
// not one title on the shelf in a whole copy: the catalog's lists carry no shelf status, so the page must not say
// "checked out" about every title (Allegheny, San Francisco, San Mateo, Toledo...: nomad-library #110)
// (a handful out of thousands is none: Eastern Shore MD 4 of 28,050, Fairfax VA 5 of 5,552, all the rest "checked out"; 12.28.26)
const noShelf = rows => { let n = 0; for (const r of rows) if (r[6]) n++; return rows.length > 50 && n < Math.max(1, rows.length >= 1000 ? rows.length * 0.002 : 1); };
// a published mirror copy whose titles lost their covers or genre tags gets them back from the seed now, not at its
// next refresh (Chicago waited 17 days for its 1,079 foreign films), and says so when it has no shelf status
function repairMirror(bc, G) {
  if (isReader(bc)) return 0;      // an old id of a library we read: its copy is taken as it is
  const seed = seedCovers(bc), tags = seedTags(bc), file = path.join(OUT, "snap", bc + ".json.gz");
  if (DRY || !fs.existsSync(file)) return 0;
  const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
  let n = 0, tagged = [];
  // the 12.18.26 cover repair blanked links that carry the library's own account when we have none for it (Newmarket,
  // 92% of its covers): they are still in the copy of its own catalog
  let own = null;
  const m = MIRRORS[bc], rowsN = (d.rows || []).length;
  if (!d.sc && !seed && m && rowsN && d.rows.filter(r => r[5] && !/\/1x1\.gif/i.test(r[5])).length < rowsN * 0.5) {
    const strip = m.strip ? new RegExp(m.strip) : null;
    own = new Map((publishedCopy(m.reader)?.rows || []).map(r => [m.prefix + (strip ? String(r[0]).replace(strip, "") : r[0]), /\/1x1\.gif/i.test(r[5]) ? "" : mirrorCover(r[5], "")]).filter(x => x[1]));
  }
  if (!d.sc && seed?.sc) { d.sc = seed.sc; n++; }
  for (const r of d.rows || []) {
    // the cover BiblioCommons gave a title wins: the catalog's own link is often one that loads nothing (Cincinnati's
    // 10-digit numbers, switched-off Content Cafe accounts)
    if (/\/1x1\.gif/i.test(r[5] || "")) { r[5] = ""; n++; }
    const want = seed?.c?.[r[0]] || mirrorCover(r[5], d.sc) || own?.get(r[0]) || "";
    if (want !== (r[5] || "")) { r[5] = want; n++; }
    const t = tags?.[r[0]], g = t ? mergeTags(r[8], t) : r[8];
    if (g !== r[8]) { tagged.push([r, r[8]]); r[8] = g; }
  }
  dropFalseDocs(d.rows || [], G);
  n += tagged.filter(([r, was]) => r[8] !== was).length;
  if (!d.na && noShelf(d.rows || [])) { d.na = 1; n++; }
  if (!n) return 0;
  d.ver = Date.now();   // visitors who have the old copy on their device get the repaired one; "finished" still says when the catalog was read
  const raw = JSON.stringify(d), gz = zlib.gzipSync(raw, { level: 9 });
  writeAtomic(file, gz);
  if (index[bc]) Object.assign(index[bc], { bytes: gz.length, rawBytes: raw.length });
  log(`mirror ${bc}: ${n} covers, genre tags or flags restored`);
  return n;
}
// ---- keep the better copy (Chris, 12.18.26: "we can't have that. We have to make sure we keep the library maintained")
// Before any new copy replaces the published one: a title that lost its cover keeps the one it had (if that one still
// counts as a cover), and if the new copy still has covers on more than 5 points fewer of its titles, or (mirrors) under
// 60% of the titles, the published copy stays and status.json "guard" says why. guard-accept.json { "<slug>": "why" }
// lets one deliberate drop through (remove the line after that copy is published).
const GUARD_COVER_DROP = +(process.env.GUARD_COVER_DROP || 0.05), GUARD_MIN_TITLES = +(process.env.GUARD_MIN_TITLES || 0.6);
const GUARD_ACCEPT = readJson(new URL("./guard-accept.json", import.meta.url), {});
function publishedCopy(slug) { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(OUT, "snap", slug + ".json.gz")))); } catch { return null; } }
function coverShare(rows, sc) { if (!rows?.length) return 0; let n = 0; for (const r of rows) if (r[5] && mirrorCover(r[5], sc)) n++; return n / rows.length; }
const shelfShare = rows => rows.filter(r => r[6]).length / (rows.length || 1);
function guardCopy(slug, rows, sc, { old = publishedCopy(slug), titles = true, shelf = true } = {}) {
  if (!old?.rows?.length || !rows.length) return null;
  const oldSc = old.sc || sc, before = new Map();
  for (const r of old.rows) { const c = r[5] && mirrorCover(r[5], oldSc); if (c && (String(r[5])[0] !== "~" || sc)) before.set(r[0], r[5]); }
  let kept = 0;
  if (before.size) for (const r of rows) if (!r[5] && before.has(r[0])) { r[5] = before.get(r[0]); kept++; }
  if (kept) log(`guard ${slug}: ${kept} titles kept the cover they had`);
  const was = coverShare(old.rows, oldSc), now = coverShare(rows, sc), why = [];
  if (titles && rows.length < old.rows.length * GUARD_MIN_TITLES) why.push(`${rows.length} titles, the published copy has ${old.rows.length}`);
  // one failed shelf question used to be saved as "every disc is out" (Staffordshire, 12.22.26)
  if (shelf && shelfShare(old.rows) >= 0.05 && shelfShare(rows) < 0.01) why.push(`no title is on the shelf, the published copy has ${(shelfShare(old.rows) * 100).toFixed(0)}%`);
  // a copy that grew a lot (12,054 -> 23,380 titles at a Cleveland-area library, 6,229 -> 7,113 at Poudre River) and has more covers in all is the better one
  const grew = rows.length >= old.rows.length * 1.1 && now >= 0.8 && now * rows.length >= was * old.rows.length;
  if (now < was - GUARD_COVER_DROP && !grew) why.push(`covers on ${(now * 100).toFixed(0)}% of titles, the published copy has ${(was * 100).toFixed(0)}%`);
  if (!why.length || GUARD_ACCEPT[slug]) { if (status.guard?.[slug]) delete status.guard[slug]; if (why.length) log(`guard ${slug}: accepted by guard-accept.json (${why.join("; ")})`); return null; }
  (status.guard ||= {})[slug] = { why: why.join("; "), at: new Date().toISOString(), was: +was.toFixed(3), now: +now.toFixed(3), titles: [old.rows.length, rows.length] };
  log(`::warning::guard ${slug}: kept the published copy (${why.join("; ")})`);
  return why.join("; ");
}
function publishMirror(bc, rows, when = Date.now()) {
  const m = MIRRORS[bc], file = path.join(OUT, "snap", bc + ".json.gz");
  let old = null; try { old = JSON.parse(zlib.gunzipSync(fs.readFileSync(file))); } catch {}
  // moved: the library changed systems, so its record numbers changed too (Collegedale TN went from Polaris to Atriuum,
  // 12.30.26). At the first switch the old rows get the new number of the same disc, by its barcode in the cover link or
  // else by title and format. The proof, covers, tags and holds below then work as always; a title without a match counts as missing.
  if (m.moved && old?.rows?.length && index[bc]?.src !== m.reader) {
    const upc = r => (String(r[5] || "").match(/(?:[?&]upc=|^~[^~]*~)0*(\d{10,14})(?!\d)/) || [])[1];
    const key = r => r[3] + "|" + `${r[1]}${r[2] || ""}`.toLowerCase().normalize("NFD").replace(/[^\p{L}\p{N}]/gu, "");
    const byUpc = new Map(), byTitle = new Map(), used = new Set();
    for (const r of rows) { const u = upc(r); if (u && !byUpc.has(u)) byUpc.set(u, r[0]); if (!byTitle.has(key(r))) byTitle.set(key(r), []); byTitle.get(key(r)).push(r[0]); }
    const strip0 = m.strip ? new RegExp(m.strip) : null, idOf = id => m.prefix + (strip0 ? String(id).replace(strip0, "") : id), got = new Map();
    for (const r of old.rows) { const id = byUpc.get(upc(r)); if (id !== undefined && !used.has(id)) { used.add(id); got.set(r, id); } }
    for (const r of old.rows) if (!got.has(r)) { const id = (byTitle.get(key(r)) || []).find(x => !used.has(x)); if (id !== undefined) { used.add(id); got.set(r, id); } }
    old = { ...old, rows: old.rows.map(r => [got.has(r) ? idOf(got.get(r)) : "gone:" + r[0], ...r.slice(1)]) };
  }
  // holds: a catalog that shows none in its result list keeps the last count BiblioCommons gave us
  const oldHolds = new Map((old?.rows || []).map(r => [r[0], r[7]]));
  // genres: BiblioCommons tagged titles from their subjects (TV, documentary, foreign, family...); the catalog
  // underneath often has no subjects in its result list, so a title keeps every tag it had before (the last copy,
  // or seed/tags/<slug>.json.gz, saved from the last BiblioCommons copies on 12.2.26) and adds whatever is new.
  const oldTags = new Map((old?.rows || []).filter(r => r[8]).map(r => [r[0], r[8]]));
  for (const [id, t] of Object.entries(seedTags(bc) || {})) oldTags.set(id, [oldTags.get(id), t].filter(Boolean).join(","));
  // covers: BiblioCommons gave nearly every title a Syndetics cover; the catalog underneath often shows none (Sierra's
  // /bookjacket proxy, catalogs without a cover subscription for discs). A title keeps the cover it had (the last copy,
  // or seed/covers/<slug>.json.gz, saved 12.18.26 from the 12.1.26 BiblioCommons copies: 9 switched libraries had lost
  // every cover, Allegheny 60,685 of them).
  const seed = seedCovers(bc), oldCovers = new Map(Object.entries(seed?.c || {}));
  const sc = old?.sc || seed?.sc || "";
  for (const r of old?.rows || []) { const c = mirrorCover(r[5], sc); if (c) oldCovers.set(r[0], c); }
  // strip: what the catalog puts in front of its record number (Sierra: "b1935053" is BiblioCommons' S170C1935053)
  const strip = m.strip ? new RegExp(m.strip) : null;
  // own: the same library under an old id of ours (it switched Encore off, its classic catalog is read now:
  // nomad-library #29), so its rows, covers and record links are taken as they are
  const own = isReader(bc);
  const out = rows.map(r => { const id = m.prefix + (strip ? String(r[0]).replace(strip, "") : r[0]), x = [id, ...r.slice(1)]; if (!own) x[5] = seed?.c?.[id] || mirrorCover(x[5], sc) || oldCovers.get(id) || ""; if (!x[7]) x[7] = oldHolds.get(id) || 0; x[8] = mergeTags(x[8], oldTags.get(id)); return x; });
  // The first switch from a gateway copy must prove itself: the catalog has to hold the titles BiblioCommons listed,
  // under the same record numbers, and be about the same size (a whole consortium is not one member library's shelf).
  // A catalog that fails keeps the old copy, and status.json says why. Later refreshes of a proven mirror skip this.
  if (old?.rows?.length && index[bc]?.src !== m.reader) {
    const have = new Set(out.map(x => x[0])), kept = old.rows.filter(r => have.has(r[0])).length / old.rows.length, size = out.length / old.rows.length;
    if (kept < MIRROR_MIN_KEPT || size > MIRROR_MAX_SIZE) {
      (status.mirrors ||= {})[bc] = { state: "refused", reader: m.reader, copy: index[m.reader]?.finished || 0, kept: +kept.toFixed(3), size: +size.toFixed(2), at: new Date().toISOString() };
      log(`::warning::mirror ${bc} refused: ${m.reader} holds ${(kept * 100).toFixed(0)}% of its titles and is ${size.toFixed(2)}x its size`);
      return false;
    }
    (status.mirrors ||= {})[bc] = { state: "proven", reader: m.reader, kept: +kept.toFixed(3), size: +size.toFixed(2), at: new Date().toISOString() };
  }
  dropFalseDocs(out, imdbGenres);
  // "keep": "g" = a format our reader can't find in that catalog yet (Las Vegas hides its game type): the titles we had stay,
  // at the end and with their own older date, so the page still says when their shelf status was read
  let kept = [];
  if (m.keep && old?.rows?.length) { const have = new Set(out.map(x => x[0])); kept = old.rows.filter(r => m.keep.includes(r[3]) && !have.has(r[0])); }
  const fresh = out.length, keptAt = kept.length ? old.full || old.finished : 0;
  out.push(...kept);
  if (!DRY && guardCopy(bc, out, sc, { old, shelf: false })) return false;   // a library's own catalog may show no shelf status at all
  const now = when;
  const raw = `{"ver":${now},"finished":${now},"full":${keptAt || now}${keptAt ? `,"adds":[[${now},${fresh}]]` : ""},"total":${out.length},"sc":${JSON.stringify(sc)},"src":${JSON.stringify(m.reader.split(".")[0])}${noShelf(out) ? ',"na":1' : ""}${own ? `,"rec":${JSON.stringify(index[m.reader]?.rec || "")},"sys":${JSON.stringify(m.reader.split(".")[0])}` : ""},"rows":[${out.map(x => JSON.stringify(x)).join(",")}]}`;
  const gz = zlib.gzipSync(raw, { level: 9 });
  if (DRY) { writeAtomic(path.join(OUT, "dry", bc + ".json.gz"), gz); return; }
  writeAtomic(file, gz);
  index[bc] = { ...(index[bc] || {}), name: index[bc]?.name || names.get(bc) || bc, finished: now, full: now, topped: now, total: out.length, bytes: gz.length, rawBytes: raw.length, src: m.reader };
  status.libraries[bc] = { state: "copied", finished: now, total: out.length, name: index[bc].name, via: m.reader };
  log(`mirror ${bc}: ${out.length} titles from ${m.reader}`);
  return true;
}

// ---- one shared catalog, many libraries (twins.mjs, twins.json) -------------------------------------------------
// The members of a group show the same titles with the same shelf status, so one is read and its copy fills the others.
const TWINS = readJson(process.env.TWINS_FILE || new URL("./twins.json", import.meta.url), []);
let twinOf = new Map();          // member -> the member that is read for it (set in main, once the index is loaded)
const ownRead = id => index[id]?.own || index[id]?.finished || 0;
async function fillTwins(leadId, rows, when) {
  let n = 0;
  for (const [id, lead] of twinOf) {
    if (lead !== leadId || !index[id] || index[id].finished >= when || status.guard?.[id]?.of === when) continue;
    await new Promise(r => setImmediate(r));   // 35 big copies in a row must not hold up the answers other lines wait for
    const file = path.join(OUT, "snap", id + ".json.gz"), old = publishedCopy(id);
    if (!old?.rows?.length || !old.rec) continue;
    const out = rows.map(r => [...r]);
    // a neighbour's address may show no hold counts where this one does (Worthington, 12.22.26): they stay until its own next read
    if (!out.some(r => r[7] > 0) && old.rows.some(r => r[7] > 0)) { const holds = new Map(old.rows.map(r => [r[0], r[7]])); for (const r of out) r[7] = holds.get(r[0]) || 0; }
    if (guardCopy(id, out, old.sc || "", { old })) { status.guard[id].of = when; continue; }   // not tried again with this same copy
    const raw = `{"ver":${when},"finished":${when},"total":${out.length},"sc":${JSON.stringify(old.sc || "")},"rec":${JSON.stringify(old.rec)},"sys":${JSON.stringify(old.sys || "")}${nameField(index[id].name)}${noShelf(out) ? ',"na":1' : ""},"rows":[${out.map(r => JSON.stringify(r)).join(",")}]}`;
    if (DRY) continue;
    const gz = await new Promise((ok, no) => zlib.gzip(raw, { level: 9 }, (e, b) => e ? no(e) : ok(b)));
    writeAtomic(file, gz);
    index[id] = { ...index[id], own: ownRead(id), finished: when, total: out.length, bytes: gz.length, rawBytes: raw.length, via: leadId };
    status.libraries[id] = { state: "copied", finished: when, total: out.length, name: index[id].name, via: leadId };
    fs.rmSync(path.join(STATE, id + ".json"), { force: true });   // a half-read copy of its own is no longer needed
    for (const bc of mirrorOf.get(id) || []) if (index[bc] || names.has(bc)) publishMirror(bc, out, when);
    n++;
  }
  if (n) log(`twins: ${leadId} filled ${n} librar${n === 1 ? "y" : "ies"} on the same catalog`);
  return n;
}
// a member that was just read through its own address: is it still the same shelf as the one that fills it?
function checkTwin(id, rows) {
  const lead = twinOf.get(id), other = lead && publishedCopy(lead)?.rows;
  if (!other) return;
  const c = compare(other, rows);
  if (stillTwin(c)) return;
  index[id].solo = Date.now(); twinOf.delete(id);
  log(`::warning::twins: ${id} no longer shows the same shelf as ${lead} (titles ${(c.ids * 100).toFixed(0)}%, shelf ${c.shelf.toFixed(2)}); it is read on its own again`);
}

// ---- which libraries, in what order ------------------------------------------------------------
async function wantedList() {
  try {
    const d = await getJson(SITE + "/api/want", { tries: 3, headers: { "x-want-key": process.env.WANT_KEY || "" } });   // the list is private
    if (!Array.isArray(d?.wanted)) throw new Error("answer is not the wanted-list format (old site still deployed?)");
    return d.wanted;
  } catch (e) { log(`::warning::wanted list unavailable (${e.message}); no automatic copies will be started`); return null; }
}

// ---- main ---------------------------------------------------------------------------------------
fs.mkdirSync(path.join(OUT, "snap"), { recursive: true }); fs.mkdirSync(STATE, { recursive: true });
const idxPath = path.join(OUT, "snap", "index.json"), statusPath = path.join(OUT, "snap", "status.json");
const index = readJson(idxPath, {});
const status = readJson(statusPath, { libraries: {} });
status.gateway = status.gateway || { blocks: [] };
for (const v of Object.values(status.libraries)) if (v && v.error) v.error = cleanError(v.error);   // older runs published raw page text
let reqsAtRecovery = 0;
const now = Date.now();
const G = status.gateway, today = new Date(now).toISOString().slice(0, 10);
const gwBurst = () => Math.min(G.burst || GW_BURST, GW_BURST);
if (ROTATING) {
  G.rotationStarted = G.rotationStarted || now;
  if (G.rot?.day !== today) { if (G.rot) G.days = [G.rot, ...(G.days || [])].slice(0, 28); G.rot = { day: today, requests: 0, bursts: 0, refreshed: 0, blocks: 0 }; }
}

// ---- put a better copy back (restore.json: { "<slug>": { "bad": <"finished" of the worse copy>, "from": "<address of the good one>", "only": "holds" (optional:
// keep the newer copy and only take the hold counts) } })
// Every publish keeps its own address on Cloudflare (https://<deployment>.nomad-library-copies.pages.dev/snap/<slug>.json.gz), so a
// copy that got worse is taken from the last good one. Only while the bad copy is the published one: a later read is never undone.
const RESTORE = readJson(process.env.RESTORE_FILE || new URL("./restore.json", import.meta.url), {});
let restored = 0;
if (!ONLY && !DRY) for (const [slug, r] of Object.entries(RESTORE)) {
  if (!index[slug] || index[slug].finished !== r.bad || index[slug].restored === r.bad) continue;
  try {
    const res = await fetch(r.from, { signal: AbortSignal.timeout(60e3) }); if (!res.ok) throw new Error("HTTP " + res.status);
    let buf = Buffer.from(await res.arrayBuffer()); try { buf = zlib.gunzipSync(buf); } catch {}
    let d = JSON.parse(buf.toString("utf8")); if (!d.rows?.length || !(d.finished < r.bad)) throw new Error("not an older copy");
    if (r.only === "holds") {
      const holds = new Map(d.rows.map(x => [x[0], x[7]])); d = publishedCopy(slug);
      for (const x of d.rows) x[7] ||= holds.get(x[0]) || 0;
    }
    d.ver = Date.now();   // visitors who already have the worse one get this one; "finished" still says when the catalog was read
    const raw = JSON.stringify(d), gz = zlib.gzipSync(raw, { level: 9 });
    writeAtomic(path.join(OUT, "snap", slug + ".json.gz"), gz);
    index[slug] = { ...index[slug], finished: d.finished, total: d.rows.length, bytes: gz.length, rawBytes: raw.length, restored: r.bad };
    if (r.only !== "holds") {
      delete index[slug].via; delete index[slug].own;
      status.libraries[slug] = { state: "copied", finished: d.finished, total: d.rows.length, name: index[slug].name };
      fs.rmSync(path.join(STATE, slug + ".json"), { force: true });
    }
    writeAtomic(idxPath, JSON.stringify(index)); restored++;
    log(`restored ${slug}: ${d.rows.length} titles`);
  } catch (e) { log(`::warning::restore ${slug}: ${cleanError(e.message)}`); }
}

const wanted = await wantedList();
if (wanted === null && !ONLY) process.exit(4);
const names = new Map(), asked = new Map(), urls = new Map();
// names.json: libraries whose catalog never says its name, looked up by hand
const HAND_NAMES = readJson(new URL("./names.json", import.meta.url), {});
for (const [slug, name, at, url] of wanted || []) { names.set(slug, HAND_NAMES[slug] || tidyName(name) || slug); asked.set(slug, at || 1); if (url) urls.set(slug, url); }
// manual runs of reader libraries: ONLY_URLS="polaris.x.org_1-1033-0-0-1|https://x.org/polaris/?ctx=1.1033.0.0.1,..."
for (const p of (process.env.ONLY_URLS || "").split(",").filter(Boolean)) { const i = p.indexOf("|"); if (i > 0) urls.set(p.slice(0, i), p.slice(i + 1)); }
// libraries already copied stay fresh even if nobody has "requested" them lately (they were requested once)
for (const [slug, e] of Object.entries(index)) { if (HAND_NAMES[slug]) e.name = HAND_NAMES[slug]; else if (e.name && !tidyName(e.name)) e.name = names.get(slug) || slug; }
for (const [slug, e] of Object.entries(index)) if (!names.has(slug)) { if (e.name) e.name = tidyName(e.name) || slug; names.set(slug, e.name || slug); asked.set(slug, 0); }
// a mirrored library is copied through its own catalog only while it is wanted or already copied
for (const [bc, m] of Object.entries(MIRRORS)) if (index[bc] || names.has(bc)) { urls.set(m.reader, m.url); if (!names.has(m.reader)) { names.set(m.reader, index[bc]?.name || names.get(bc) || bc); asked.set(m.reader, asked.get(bc) || 1); } }
let candidates = (ONLY ? ONLY.split(",") : [...names.keys()]).map(s => MIRRORS[s]?.reader || s).filter((s, i, a) => !MIRRORS[s] && a.indexOf(s) === i);
const queue = [], waiting = [];
if (!ONLY) twinOf = leaders(TWINS, { index, broken: id => (status.libraries[id]?.attempts || 0) > 0 || /asked us not/.test(status.libraries[id]?.state || "") });
let viaTwin = 0;
const hostOf = id => id.slice(id.indexOf(".") + 1).split("_")[0];
// A copy we already have is refreshed only during the catalog's night (REFRESH_ANYTIME=1 switches that off).
// A library someone just asked for is copied right away, at the slower daytime pace.
const NIGHT_ONLY = process.env.REFRESH_ANYTIME !== "1";
let asleep = 0, restingLibs = 0;
for (const slug of candidates) {
  if (isReader(slug) && HOLD[slug.split(".")[0]]) { log(`on hold, not copied: ${slug} (${HOLD[slug.split(".")[0]]})`); continue; }
  if (isReader(slug) && !ONLY && !slug.startsWith("evergreen.") && polite.resting(hostOf(slug))) { restingLibs++; continue; }
  // its robots.txt names NomadLibrary and says stay out: not asked again until that file is a week old
  if (isReader(slug) && polite.declined(hostOf(slug))) { status.libraries[slug] = { ...(status.libraries[slug] || {}), state: "the library asked us not to copy it", name: names.get(slug) || slug }; continue; }
  const st0 = readJson(path.join(STATE, slug + ".json"), null);
  const meta = status.libraries[slug] || {};
  const idx = index[slug];
  // reader copies are cheap (a few dozen requests) and carry the shelf status the movie page shows, so they refresh every 2 days
  // Evergreen copies are slow by design (issue #74), so they refresh weekly, not every 2 days
  // Arena catalogs ask for 60 s between requests and need one per disc (Freiburg: about 97 hours), so they refresh monthly
  const stale = !isReader(slug) ? STALE_MS : slug.startsWith("evergreen.") ? 7 * 864e5 : slug.startsWith("axiell.") ? 30 * 864e5 : +(process.env.READER_STALE_DAYS || 2) * 864e5;
  const full = idx?.full || idx?.finished || 0;
  // a BiblioCommons copy gets its new arrivals daily (cheap) and a full re-copy every STALE_DAYS (shelf status, removals)
  const last = idx ? idx.topped || idx.finished : 0;
  const need = !idx ? "new"
    : ROTATING && !isReader(slug) ? (last < now - (ROTATION_DAYS - 1) * 864e5 ? "topup" : null)   // weekly, oldest first
    : !isReader(slug) && last < now - TOPUP_MS ? "topup"
    : full < now - stale ? "refresh" : null;
  if (!need) continue;
  // filled by a neighbour's copy of the same shared catalog; read through its own address only once in OWN_DAYS
  if (need === "refresh" && twinOf.has(slug) && ownRead(slug) > now - OWN_DAYS * 864e5) { viaTwin++; continue; }
  if (need === "refresh" && isReader(slug) && NIGHT_ONLY && !ONLY && !quietAt(hostOf(slug), now)) { asleep++; continue; }
  // A library that failed before its reader was fixed gets a clean start (retry.json: { "<system>": "<date of the fix>" }),
  // and a stuck one is tried once more every STUCK_RETRY_DAYS: catalogs move, come back and get repaired.
  const fixedAt = Date.parse(RETRY[slug] || RETRY[slug.split(".")[0]] || "") || 0;   // one library can be named too: only the ones a fix is for
  if (meta.lastFailAt && meta.lastFailAt < fixedAt) { meta.attempts = 0; meta.lastFailAt = 0; }
  // a whole list that turned out to be books: reading it again this week costs the library the same thousands of requests
  if (/films got a rating/.test(meta.error || "") && meta.lastFailAt && now < meta.lastFailAt + REFUSED_RETRY_MS && !ONLY) { status.libraries[slug] = { ...meta, state: "stuck" }; continue; }
  const stuckRetry = meta.attempts >= MAX_ATTEMPTS && meta.lastFailAt && now > meta.lastFailAt + stuckWait(meta.error);
  if (meta.attempts >= MAX_ATTEMPTS && !stuckRetry && !ONLY) { status.libraries[slug] = { ...meta, state: "stuck" }; continue; }
  if (meta.lastFailAt && !stuckRetry && now < meta.lastFailAt + backoffMs(meta.attempts || 1) && !ONLY) { waiting.push(slug); continue; }
  queue.push({ slug, need, askedAt: asked.get(slug) ?? 0, finished: need === "topup" ? (idx.topped || idx.finished) : full, resume: !!st0, last: need === "refresh" && isReader(slug) && polite.refusedLately(hostOf(slug)) });
}
// new requests first (oldest request first, so nobody starves), then refreshes oldest copy first
// readers first: their copies take a minute or two and use the library's own catalog, not the BiblioCommons gateway
// on the gateway line: top-ups first (a few requests each), then new libraries, then full refreshes
const RANK = { topup: 0, new: 1, refresh: 2 };
// a catalog that refused us lately goes after its neighbours: one refusal rests the whole shared server for 6 hours, and the same
// library asked first at midnight cost about 250 SirsiDynix libraries their night again and again (hcpl2, 12.24 and 12.26.26)
queue.sort((a, b) => (isReader(b.slug) - isReader(a.slug)) || (!!a.last - !!b.last) || (a.need === b.need ? (a.need === "new" ? a.askedAt - b.askedAt : a.finished - b.finished) : RANK[a.need] - RANK[b.need]));
// right after a block, leave the gateway alone for a while; the reader libraries still get copied this slice
const gatewayPaused = !ONLY && (status.gateway.pauseUntil || 0) > now;
const dropGateway = () => { for (let i = queue.length - 1; i >= 0; i--) if (!isReader(queue[i].slug)) queue.splice(i, 1); };
if (gatewayPaused) { log(`gateway paused until ${new Date(status.gateway.pauseUntil).toISOString()} after a block: copying reader libraries only`); dropGateway(); }
if (ROTATING) {
  // today's slice: the oldest 1/ROTATION_DAYS of the BiblioCommons copies, plus any older than ROTATION_DAYS
  const bcCopies = Object.keys(index).filter(k => !isReader(k) && !MIRRORS[k]);
  const overdue = bcCopies.filter(k => (index[k].topped || index[k].finished) < now - ROTATION_DAYS * 864e5).length;
  const slice = Math.max(Math.ceil(bcCopies.length / ROTATION_DAYS) - G.rot.refreshed, overdue, 0);
  let n = 0;
  for (let i = 0; i < queue.length; i++) if (queue[i].need === "topup" && ++n > slice) queue.splice(i--, 1);
  const wait = (G.nextBurstAt || 0) - now, left = GW_DAY_MAX - G.rot.requests;
  if (queue.some(q => !isReader(q.slug))) {
    if (wait > 0) { log(`tiptoeing: next gateway burst at ${new Date(G.nextBurstAt).toISOString()}; copying reader libraries only`); dropGateway(); }
    else if (left <= 0) { log(`tiptoeing: today's ${GW_DAY_MAX} gateway requests are used; copying reader libraries only`); dropGateway(); }
    else gwAllow = Math.min(gwBurst(), left);
  }
  log(`rotation: ${G.rot.refreshed} of ${Math.ceil(bcCopies.length / ROTATION_DAYS)} BiblioCommons copies topped today (${overdue} older than ${ROTATION_DAYS} days), ${G.rot.requests} of ${GW_DAY_MAX} gateway requests used, burst ${gwBurst()}`);
}
log(`${candidates.length} candidate libraries, ${queue.length} to work on (${queue.filter(q => q.need === "new").length} new, ${queue.filter(q => q.need === "topup").length} top-up, ${queue.filter(q => q.need === "refresh").length} refresh), ${waiting.length} waiting out a backoff, ${Object.keys(index).length} copied, budget ${(BUDGET_MS / 6e4).toFixed(0)} min, parallel ${PAR}`);
if (viaTwin) log(`${viaTwin} libraries are filled by a neighbour's copy of the same shared catalog`);
if (asleep || restingLibs) log(`${asleep} refreshes wait for their catalog's night, ${restingLibs} libraries are on a resting server`);
// a library newly added to mirrors.json is filled at once from the reader copy that already exists (dated as that copy)
let mirroredNow = restored;
if (!ONLY) for (const [bc, m] of Object.entries(MIRRORS)) {
  const src = index[m.reader];
  // ten libraries that switched before status.json said so ("via") looked as if they were still frozen (12.19.26)
  if (index[bc]?.src === m.reader && status.libraries[bc]?.via !== m.reader) status.libraries[bc] = { state: "copied", finished: index[bc].finished, total: index[bc].total, name: index[bc].name, via: m.reader };
  if (!src || !(index[bc] || names.has(bc)) || (index[bc]?.src === m.reader && index[bc].finished >= src.finished) ||
    (status.mirrors?.[bc]?.state === "refused" && status.mirrors[bc].reader === m.reader && status.mirrors[bc].copy >= src.finished)) continue;
  try { publishMirror(bc, JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(OUT, "snap", m.reader + ".json.gz")))).rows, src.finished) && mirroredNow++; }
  catch (e) { log(`::warning::mirror ${bc}: could not read the copy of ${m.reader} (${cleanError(e.message)})`); }
}
// the same for twins: whoever is read for a group may already have a newer copy than the others
for (const lead of new Set(twinOf.values())) if ([...twinOf].some(([id, l]) => l === lead && index[id].finished < index[lead].finished)) {
  const d = publishedCopy(lead);
  if (d?.rows) try { mirroredNow += await fillTwins(lead, d.rows, index[lead].finished); } catch (e) { log(`::warning::twins of ${lead}: not filled (${cleanError(e.message)})`); }
}
const G56 = ONLY ? null : await genreMap();
for (const bc of Object.keys(MIRRORS)) try { if (repairMirror(bc, G56)) mirroredNow++; } catch (e) { log(`::warning::mirror ${bc}: not repaired (${cleanError(e.message)})`); }
// Polaris copies from before that fix lose their false games once (index "games": checked)
if (!ONLY && !DRY) for (const id of Object.keys(index)) {
  if (!id.startsWith("polaris.") || index[id].games || index[id].finished > Date.parse("2026-12-19T08:00:00Z")) continue;
  index[id].games = 1;
  if (index[id].total < 12000) continue;
  const d = publishedCopy(id), n = d?.rows ? dropFalseGames(d.rows) : 0;
  if (!n) continue;
  d.ver = Date.now(); d.total = d.rows.length;
  const raw = JSON.stringify(d), gz = zlib.gzipSync(raw, { level: 9 });
  writeAtomic(path.join(OUT, "snap", id + ".json.gz"), gz); Object.assign(index[id], { total: d.rows.length, bytes: gz.length, rawBytes: raw.length });
  log(`${id}: ${n} books no longer listed as games`); mirroredNow++;
}
// BiblioCommons copies that are not read any more get the same tidy-up once (index "docs": done)
if (G56 && Object.keys(G56).length && !DRY) for (const bc of Object.keys(index)) {
  if (isReader(bc) || MIRRORS[bc] || index[bc].docs) continue;
  const d = publishedCopy(bc); if (!d?.rows) continue;
  const n = dropFalseDocs(d.rows, G56); index[bc].docs = 1;
  if (!n) continue;
  d.ver = Date.now();
  const raw = JSON.stringify(d), gz = zlib.gzipSync(raw, { level: 9 });
  writeAtomic(path.join(OUT, "snap", bc + ".json.gz"), gz); Object.assign(index[bc], { bytes: gz.length, rawBytes: raw.length });
  log(`${bc}: ${n} films no longer called documentaries`); mirroredNow++;
}
if (!queue.length) {
  for (const s of waiting) status.libraries[s] = { ...status.libraries[s], state: "waiting after failures" };
  writeStatus(0); log("nothing to do right now"); process.exit(mirroredNow ? 0 : 3);
}

let failed = 0, doneCount = 0, paused = false, blocked = false;
// one library, start to finish or until the time budget; -> "stop" ends that line of work
async function workOn(q) {
  const { slug } = q, name = names.get(slug) || slug, t = Date.now(), p0 = stats.pages;
  if (q.need === "topup") {
    // a top-up only starts if its last cost still fits this burst (the first one of a burst always fits)
    if (ROTATING && gwUsed > 0 && gwAllow - gwUsed < Math.min(index[slug]?.tc || 6, gwBurst())) { paused = true; return "stop"; }
    let r;
    try { r = await topUp(slug); } catch (e) { r = e.blocked ? { result: "blocked" } : e.budget ? { result: "paused" } : { result: "failed", error: e.message }; }
    if (r.result === "topped") {
      publishTopUp(slug, r); doneCount++; if (ROTATING) G.rot.refreshed++;
      if (!DRY) writeAtomic(idxPath, JSON.stringify({ ...index }));
      log(`topped ${slug}: ${r.fresh.length} new, ${r.updated} shelf changes, ${stats.pages - p0} pages`);
      return "next";
    }
    if (r.result === "paused") { paused = true; return "stop"; }
    if (r.result === "blocked") { blocked = true; status.gateway.pauseUntil = Date.now() + GATEWAY_PAUSE_MS; log(`::warning::gateway blocked the top-up of ${slug}; leaving it alone for ${GATEWAY_PAUSE_MS / 6e4} min`); return "stop"; }
    log(`::warning::top-up of ${slug} failed: ${cleanError(r.error)}`); return "next";
  }
  let st = loadState(slug);
  if (st && q.need === "refresh" && st.startedAt < (index[slug]?.full || index[slug]?.finished)) st = null;   // a top-up does not count   // state older than the current copy
  if (!st) st = { slug, startedAt: Date.now(), sc: "", rows: [], ids: new Set(), fmts: {}, done: {} };
  const meta = status.libraries[slug] || { attempts: 0 };
  let r;
  try {
    r = isReader(slug) ? await crawlReader(slug, st) : await crawlLibrary(slug, st);
    if (r.result === "done") r = await finishLibrary(slug, st, name, index);
    if (r.result === "done") for (const bc of mirrorOf.get(slug) || []) if (index[bc] || names.has(bc)) publishMirror(bc, st.rows);
    if (r.result === "done" && !DRY) { checkTwin(slug, st.rows); await fillTwins(slug, st.rows, index[slug].finished); }
  } catch (e) { saveState(st); r = e.blocked ? { result: "blocked", error: `the library gateway answered 403 (blocked) after ${stats.requests} requests this run` } : e.budget ? { result: "paused" } : e.resting ? { result: "resting" } : e.declined ? { result: "declined" } : { result: "failed", error: e.message === "fetch failed" && e.cause ? `fetch failed (${e.cause.code || e.cause.message})` : e.message }; }
  const secs = ((Date.now() - t) / 1e3).toFixed(0);
  if (r.result === "done") {
    if (isReader(slug)) polite.finished(hostOf(slug));
    doneCount++; fs.rmSync(path.join(STATE, slug + ".json"), { force: true });
    status.libraries[slug] = { state: "copied", finished: index[slug]?.finished || Date.now(), total: r.total, name };
    if (!DRY) writeAtomic(idxPath, JSON.stringify({ ...index }));
    log(`ok     ${slug}: ${r.total} titles, ${(r.bytes / 1e6).toFixed(2)} MB gz, ${stats.pages - p0} pages, ${secs}s`);
  } else if (r.result === "paused") {
    const have = Object.entries(st.fmts).reduce((n, [f, v]) => n + st.done[f].size, 0), tot = Object.values(st.fmts).reduce((n, v) => n + v.pages, 0);
    status.libraries[slug] = { ...meta, state: "in progress", name, pagesDone: have, pagesKnown: tot, formatsKnown: st.plan ? 3 : Object.keys(st.fmts).length };
    log(`paused ${slug}: ${have} pages saved, will resume next run`);
    paused = true; return "stop";
  } else if (r.result === "declined") {
    fs.rmSync(path.join(STATE, slug + ".json"), { force: true });
    status.libraries[slug] = { state: "the library asked us not to copy it", name };
    log(`::warning::${slug}: its robots.txt asks NomadLibrary to stay out; not copied (the copy already on the site, if any, is untouched)`);
  } else if (r.result === "resting") {
    // not a failure of ours to count: the saved pages wait until the server's rest is over
    status.libraries[slug] = { ...meta, state: "resting, the catalog asked us to slow down", name };
    log(`resting ${slug}: its catalog server is being left alone for now; progress saved`);
  } else if (r.result === "blocked") {
    blocked = true; failed++; status.gateway.pauseUntil = Date.now() + GATEWAY_PAUSE_MS;
    status.libraries[slug] = { ...meta, state: "in progress, run blocked by the library gateway", name, error: cleanError(r.error), blockedAt: new Date().toISOString() };
    log(`::error::BLOCKED while copying ${slug}: ${cleanError(r.error)}. Progress is saved; stopping this run.`);
    return "stop";
  } else {
    failed++;
    // a reader retry starts over: a saved plan would keep yesterday's counts and filters after the reader is fixed
    if (isReader(slug)) fs.rmSync(path.join(STATE, slug + ".json"), { force: true });
    status.libraries[slug] = { state: "failing", name, attempts: (meta.attempts || 0) + 1, lastFailAt: Date.now(), error: cleanError(r.error) };
    log(`::error::${slug} failed (attempt ${(meta.attempts || 0) + 1}): ${cleanError(r.error)}`);
  }
  return "next";
}
// BiblioCommons libraries share one gateway, so one at a time. Reader libraries each use their own library's catalog,
// so several run side by side (READER_POOL), paced per host, beside the BiblioCommons line.
const bcQueue = queue.filter(q => !isReader(q.slug)), rdQueue = queue.filter(q => isReader(q.slug));
async function bcLine() {
  for (const q of bcQueue) {
    if (Date.now() > DEADLINE) { paused = true; return; }
    if ((await workOn(q)) === "stop") return;
  }
}
// One library per catalog host at a time: branches of a consortium share one server, and several copies side by side
// (even paced at one request a second in total) made CCS answer HTTP 500 on 12.2.26.
// Libraries on one shared server (same parent domain) share its clock, so more of them side by side than fill that
// clock would only hold lines that other servers could use (3 at the usual pace, more where robots.txt asks for long gaps).
const busyHosts = new Set(), busyServers = new Map(), SERVER_PAR = Math.max(1, +(process.env.SERVER_PAR || 12));
async function readerLine() {
  while (rdQueue.length) {
    if (Date.now() > DEADLINE) { paused = true; return; }
    const i = rdQueue.findIndex(q => !busyHosts.has(hostOf(q.slug)) && (busyServers.get(parentKey(hostOf(q.slug))) || 0) < Math.min(SERVER_PAR, polite.sideBySide(hostOf(q.slug))));
    if (i < 0) { await sleep(2000); continue; }   // every waiting library's host or server is being read by other lines
    const q = rdQueue.splice(i, 1)[0], h = hostOf(q.slug), sv = parentKey(h);
    busyHosts.add(h); busyServers.set(sv, (busyServers.get(sv) || 0) + 1);
    let r; try { r = await workOn(q); } finally { busyHosts.delete(h); busyServers.set(sv, busyServers.get(sv) - 1); }
    if (r === "stop") return;
  }
}
// a burst is booked before its first request, so a crash can't turn it into two bursts in a row
const bursting = ROTATING && bcQueue.length > 0;
if (bursting) { G.nextBurstAt = now + GW_GAP_MS; G.rot.bursts++; if (!DRY) writeAtomic(statusPath, JSON.stringify(status)); }
await Promise.all([bcLine(), ...Array.from({ length: Math.max(1, +(process.env.READER_POOL || 6)) }, readerLine)]);
if (bursting) {
  G.rot.requests += gwUsed;
  G.lastBurst = { at: new Date(now).toISOString(), requests: gwUsed, allowed: gwAllow, blocked };
  if (blocked) {
    G.rot.blocks++; G.nextBurstAt = Date.now() + GW_BLOCK_GAP_MS; G.burst = Math.max(GW_MIN_BURST, Math.min(gwBurst(), gwUsed) - 5);
    G.blocks.push({ at: new Date().toISOString(), requestsBefore: Math.max(0, gwUsed - 1), inBurst: true, recovered: false });
    G.blocks = G.blocks.slice(-40);
    log(`::warning::tiptoeing: the gateway refused us after ${gwUsed} requests in this burst; next burst in ${GW_BLOCK_GAP_MS / 36e5} h, burst now ${G.burst}`);
  }
}
for (const s of waiting) status.libraries[s] = { ...status.libraries[s], state: "waiting after failures" };
writeStatus(failed);
log(`summary: ${doneCount} copied, ${failed} failed, ${paused ? "paused (time or burst budget)" : "queue finished"}, ${stats.pages} pages in ${((Date.now() - T0) / 6e4).toFixed(1)} min, ${stats.retries} retries, ${stats.http429} x 429, ${stats.http403} x 403, ${stats.http5xx} x 5xx, ${stats.timeouts} timeouts, ${stats.requests} requests (${stats.redirects || 0} of them redirects)`);
// 5 = the gateway blocked us (stop this run), 6 = some libraries failed (normal: each waits out a backoff and is
// retried), 4 = the want list could not be read. Only 4 and crashes mean the copier itself is broken.
// a block no longer ends the run: the next slice skips the gateway for GATEWAY_PAUSE_MS and keeps copying readers
process.exit(failed ? 6 : 0);

function writeStatus(failedCount) {
  if (DRY) return;
  const secs = (Date.now() - T0) / 1e3;
  status.updated = new Date().toISOString();
  status.polite = { ...polite.summary(), nightOnlyRefresh: NIGHT_ONLY };
  status.lastRun = { pages: stats.pages, requests: stats.requests, http403: stats.http403, rate: RATE, seconds: Math.round(secs), pagesPerSecond: secs > 5 ? +(stats.pages / secs).toFixed(2) : null, retries: stats.retries, http429: stats.http429, http5xx: stats.http5xx, timeouts: stats.timeouts, parallel: PAR, failed: failedCount };
  writeAtomic(statusPath, JSON.stringify(status));
  writeAtomic(idxPath, JSON.stringify(index));
}
