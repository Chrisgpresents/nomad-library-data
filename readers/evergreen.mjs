// Evergreen ILS reader (TPAC / Bootstrap OPAC catalogs on /eg/opac/..., any Evergreen 2.x or 3.x).
// Main route, the public OpenSRF gateway (JSON, no login):
//   1. open-ils.search.biblio.multiclass.query answers the WHOLE id list of one search in one call (57,585 DVD ids at
//      Bibliomation in 13 s). A search costs about the same however many ids it returns, so a format is cut into a
//      few big slices (by publication year) only when it passes the catalog's result limit (core_limit: 6,000 at KCLS,
//      10,000 at PINES and Indiana, 100,000 at NC Cardinal) or 20,000 titles.
//   2. the same search with #available gives the titles with a copy on a shelf in the scope (one more call per slice).
//   3. open-ils.supercat.record.object.retrieve answers the full MARC of 200 records in one call: title/part, year,
//      UPC (cover), subjects, platform.
// So a page is 200 titles for 1 request (plus 2 per slice). The OpenSearch html-full feed (25 a page, about 0.4 s
// of server time per record) stays as the fallback for a host whose gateway does not answer.
// Never send a browser User-Agent: Anubis walls (NC Cardinal, Bridgeport) challenge "Mozilla" and let the copier's
// own "NomadLibrary/1.0" through. A wall (Anubis page, Cloudflare 403) fails the library cleanly.
export const system = "evergreen";
const PAGE = 200;          // records per MARC call (2.2 MB, ~8 s at NC Cardinal for 200-250)
const PAGE_OS = 25;        // OpenSearch hard cap (count=100/200 still answers 25)
const SLICE_MAX = 20000;   // ids per search call (NC Cardinal answers 87,678 ids in 47 s: too near the 60 s gateway timeout)
const LIST_LIMIT = SLICE_MAX + 5000;   // a slice may grow between plan() and page()
// Keyword anchors: a search with only filters scans the whole database (50-60 s at NC Cardinal, 20 s at KCLS and
// Bridgeport); one indexed word makes it 3-20 s. "videodisc" is in the 300/338 of every DVD and Blu-ray record
// measured (Bridgeport DVD 57,585 of 57,586, NC Cardinal 87,678 of 87,704, KCLS 2025-26 1,345 of 1,345).
const ANCHOR = { b: "videodisc", d: "videodisc", g: "(computer || game || games)" };

// ---- library from any pasted link
export function libFromUrl(url) {
  let u;
  try { u = new URL(String(url).trim()); } catch { try { u = new URL("https://" + String(url).trim()); } catch { return null; } }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) return null;
  const host = u.hostname.toLowerCase();
  const idHost = host.replace(/^www\./, "");
  // one library of a consortium: ?locg=123 (or 123:45 = org:shelving location group), ?org=, or an OpenSearch path org
  let scope = "";
  const os = u.pathname.match(/\/opac\/extras\/opensearch\/[\d.]+\/([^/]+)\//);
  for (const v of [u.searchParams.get("locg"), u.searchParams.get("org"), u.searchParams.get("context_org"), os && os[1]]) {
    if (!v || v === "-") continue;
    const num = v.match(/^(\d+)(?::\d*)?$/);
    if (num) { scope = num[1] === "1" ? "" : num[1]; break; }   // 1 = the consortium root
    if (/^[A-Za-z0-9_-]{1,40}$/.test(v)) { scope = v.toLowerCase(); break; }
  }
  const id = ("evergreen." + idHost + (scope ? "_" + scope : "")).replace(/[^a-z0-9._-]/g, "-");
  return { id, host: idHost, base: "https://" + host, scope };
}
const scopeOf = (lib) => { const i = lib.id.indexOf("_"); return i < 0 ? "" : lib.id.slice(i + 1); };

export function recordTemplate(lib) {
  const s = scopeOf(lib), org = /^\d+$/.test(s) ? s : lib.org || "";
  return lib.base + "/eg/opac/record/{id}" + (org ? "?locg=" + org : "");
}

// ---- transport
const WALL = /Making sure you(?:&#39;|')?re not a bot|anubis_challenge|Attention Required! \| Cloudflare|cf-chl-|Just a moment\.\.\./i;
function wallError(text) { const e = new Error("bot wall (Anubis or Cloudflare) in front of the catalog: not read"); e.permanent = true; e.wall = true; return e; }
async function getText(lib, ctx, url, accept) {
  const res = await ctx.fetch(url, { headers: { accept } });
  if (res.status === 403 || res.status === 503) { const b = await res.text().catch(() => ""); if (WALL.test(b.slice(0, 6000))) throw wallError(b); }
  if (res.status >= 400) { const e = new Error("HTTP " + res.status + " " + new URL(url).pathname); e.permanent = res.status < 500 && res.status !== 429; throw e; }
  const t = await res.text();
  if (WALL.test(t.slice(0, 4000))) throw wallError(t);
  return t;
}
const q = (v) => encodeURIComponent(JSON.stringify(v));
async function gw(lib, ctx, service, method, params) {
  const url = lib.base + "/osrf-gateway-v1?service=" + service + "&method=" + method + params.map((p) => "&param=" + q(p)).join("");
  for (let i = 0; ; i++) {
    let t, d;
    try { t = await getText(lib, ctx, url, "application/json"); }
    catch (e) { if (e.permanent && !e.wall) e.noGateway = true; throw e; }   // 403/404: gateway closed on this host
    try { d = JSON.parse(t); } catch { const e = new Error("gateway did not answer JSON"); e.permanent = true; e.noGateway = true; throw e; }
    if (+d.status !== 200) { const e = new Error(`gateway status ${d.status} for ${method}`); e.permanent = true; e.noGateway = true; throw e; }
    if (d.payload && d.payload.length) return d.payload[0];
    // an empty payload is the gateway's own 60 s timeout; the search often finishes in the background: ask again
    if (i >= 1) throw new Error("gateway timed out (empty answer) for " + method);
  }
}
async function search(lib, ctx, query, limit) {
  const p = await gw(lib, ctx, "open-ils.search", "open-ils.search.biblio.multiclass.query", [{ limit, offset: 0 }, query, 1]);
  if (!p || !Array.isArray(p.ids)) throw new Error("gateway search answered no id list");
  const g = p.global_summary || {};
  return { ids: p.ids.map((x) => +x[0]).filter(Boolean), count: +p.count || 0, total: +g.total || +p.count || 0,
    checked: +g.checked || 0, core: +p.core_limit || 0 };
}

// ---- organisation units (scope, name)
const ORG = new Map();
async function orgs(lib, ctx) {
  if (ORG.has(lib.base)) return ORG.get(lib.base);
  // field order differs between versions (KCLS has no shipping_hub_ou): read it from the IDL
  let names = ["children", "billing_address", "holds_address", "id", "ill_address", "mailing_address", "name", "ou_type", "parent_ou", "shipping_hub_ou", "shortname"];
  try {
    const idl = await getText(lib, ctx, lib.base + "/reports/fm_IDL.xml?class=aou", "application/xml");
    const f = [...idl.matchAll(/<field\b[^>]*\bname=['"]([a-z_]+)['"]/g)].map((m) => m[1]);
    if (f.includes("shortname") && f.includes("id")) names = f;
  } catch (e) { if (e.wall) throw e; }
  const at = (k) => names.indexOf(k);
  const tree = await gw(lib, ctx, "open-ils.actor", "open-ils.actor.org_tree.retrieve", []);
  const list = [];
  (function walk(n) {
    if (!n || !n.__p) return;
    const p = n.__p;
    list.push({ id: +p[at("id")], name: String(p[at("name")] || ""), short: String(p[at("shortname")] || ""), parent: p[at("parent_ou")] });
    for (const c of p[at("children")] || []) walk(c);
  })(tree);
  ORG.set(lib.base, list);
  return list;
}
async function scopeOrg(lib, ctx) {
  const s = scopeOf(lib);
  if (!s) return null;
  const list = await orgs(lib, ctx);
  const o = /^\d+$/.test(s) ? list.find((x) => x.id === +s) : list.find((x) => x.short.toLowerCase() === s);
  if (!o) { const e = new Error(`no library "${s}" in this Evergreen catalog`); e.permanent = true; throw e; }
  lib.org = String(o.id);
  return o;
}
export async function libraryName(lib, ctx) {
  const o = await scopeOrg(lib, ctx);
  if (o) return o.name;
  const list = await orgs(lib, ctx);
  return (list.find((x) => x.parent == null) || list[0] || {}).name || "";
}

// ---- formats: the catalog's own format menu (search_format at most sites, KCLS: mattype)
const dec = (s) => String(s || "").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
export function formatsFrom(html) {
  const out = [];
  for (const m of String(html).matchAll(/<select\b[^>]*\bname=['"](?:fi:)?([a-z_]+)['"][^>]*>([\s\S]*?)<\/select>/gi)) {
    const name = m[1], codes = { b: [], d: [], g: [] };
    if (/^(locg|loc|sort|qtype|bool|contains|item_lang|audience|lit_form|bib_level|item_form|pubdate)$/.test(name)) continue;
    for (const o of m[2].matchAll(/<option\b[^>]*\bvalue=['"]([^'"]*)['"][^>]*>([^<]*)/gi)) {
      const code = dec(o[1]).trim(), label = dec(o[2]).replace(/\s+/g, " ").trim();
      if (!code || !/^[\w-]+$/.test(code)) continue;
      if (/e-?video|download|stream|online|\bvhs\b|audio|book|music|cassette|laser|playaway|\bkit\b|equipment|all videos|films?$/i.test(label)) continue;
      const f = /blu-?ray|\b4k\b|\buhd\b/i.test(label) ? "b" : /\bdvds?\b/i.test(label) ? "d" : /video ?games?|console games?/i.test(label) ? "g" : "";
      if (f) codes[f].push(code);
    }
    if (codes.b.length || codes.d.length) out.push({ name, codes });
  }
  out.sort((a, b) => (a.name === "search_format" ? -1 : 0) - (b.name === "search_format" ? -1 : 0));
  return out[0] || null;
}
const DEFAULT_FORMATS = { name: "search_format", codes: { b: ["blu-ray"], d: ["dvd"], g: ["software"] } };   // stock Evergreen codes
async function formats(lib, ctx) {
  for (const path of ["/eg/opac/home", "/eg/opac/advanced"]) {
    try {
      const f = formatsFrom(await getText(lib, ctx, lib.base + path, "text/html"));
      if (f) return f;
    } catch (e) { if (e.wall) throw e; }
  }
  ctx.log(`  evergreen ${lib.host}: no format menu found, using the stock codes blu-ray / dvd / software`);
  return DEFAULT_FORMATS;
}

// ---- plan
const YEAR = new Date().getFullYear();
const queryOf = (part, avail) => [part.anchor, part.filter, part.date, part.site, avail ? "#available" : "", "check_limit(" + LIST_LIMIT + ")"].filter(Boolean).join(" ");
function splitYear(lo, hi) {
  if (lo < 1890 && hi >= 1890) return 1889;          // peel off the old and the far future first
  if (hi > YEAR + 1 && lo <= YEAR + 1) return YEAR + 1;
  return Math.floor((lo + hi) / 2);
}
async function slices(lib, ctx, base, f) {
  const out = [];
  // a slice is whole when the search did not stop at the catalog's result limit and every hit was checked
  const leafOk = (r) => r.total < (r.core || Infinity) && r.checked >= r.total && r.count <= SLICE_MAX;
  const all = await search(lib, ctx, queryOf(base), 1);
  if (!all.count) return out;
  if (leafOk(all)) return [{ ...base, n: all.count }];
  const undated = { ...base, date: "-between(1,9999)" };
  const u = await search(lib, ctx, queryOf(undated), 1);
  if (u.count) out.push({ ...undated, n: u.count });
  const todo = [[1, 1889], [1890, 9999]];   // the whole dated range is too big already (the format was)
  while (todo.length) {
    const [lo, hi] = todo.shift();
    const part = { ...base, date: `between(${lo},${hi})` };
    const r = await search(lib, ctx, queryOf(part), 1);
    if (!r.count) continue;
    if (leafOk(r)) { out.push({ ...part, n: r.count }); continue; }
    if (lo === hi) { ctx.log(`  evergreen ${lib.host}: ${f} ${lo} alone passes the catalog's result limit (${r.core}): only part of it is copied`); out.push({ ...part, n: Math.min(r.count, r.core) }); continue; }
    const mid = splitYear(lo, hi);
    todo.unshift([lo, mid], [mid + 1, hi]);
  }
  return out;
}

async function osCount(lib, ctx, terms, org) {
  const t = await getText(lib, ctx, osUrl(lib, terms, org, 1), "text/html");
  if (!/Search results for/.test(t)) { const e = new Error("OpenSearch feed answered no result page"); e.permanent = true; throw e; }
  const m = t.match(/Results\s+\d+\s+to\s+\d+\s+of\s+([\d,]+)/);
  return m ? +m[1].replace(/,/g, "") : 0;
}
const osUrl = (lib, terms, org, n) => `${lib.base}/opac/extras/opensearch/1.1/${encodeURIComponent(org || "-")}/html-full/keyword?searchTerms=${encodeURIComponent(terms)}&count=${PAGE_OS}&startIndex=${(n - 1) * PAGE_OS + 1}`;

export async function plan(lib, ctx) {
  let o = null;
  try { o = await scopeOrg(lib, ctx); }
  catch (e) {   // no gateway: an org SHORTNAME scope still works in the OpenSearch path; a number cannot be resolved
    if (!e.noGateway || /^\d+$/.test(scopeOf(lib))) throw e;
    o = { short: scopeOf(lib).toUpperCase(), name: "" };
  }
  const fm = await formats(lib, ctx);
  const site = o ? `site(${o.short})` : "";
  const out = [];
  let route = "gw";
  for (const f of ["b", "d", "g"]) {
    const codes = fm.codes[f];
    if (!codes.length) continue;
    const base = { anchor: ANCHOR[f], filter: `${fm.name}(${codes.join(",")})`, date: "", site };
    let parts = [];
    if (route === "gw") {
      try { parts = (await slices(lib, ctx, base, f)).map((p) => ({ ...p, pages: Math.max(1, Math.ceil(p.n / PAGE)) })); }
      catch (e) {
        if (!e.noGateway) throw e;
        ctx.log(`  evergreen ${lib.host}: gateway not usable (${e.message}), falling back to the OpenSearch feed (25 a page)`);
        route = "os";
      }
    }
    if (route === "os") {
      const terms = `${base.filter} ${base.anchor}`;
      const n = await osCount(lib, ctx, terms, o && o.short);
      if (n) parts = [{ os: terms, org: (o && o.short) || "", n, pages: Math.ceil(n / PAGE_OS) }];
    }
    if (parts.length) out.push({ f, pages: parts.reduce((a, p) => a + p.pages, 0), count: parts.reduce((a, p) => a + p.n, 0), parts });
  }
  return out;
}

// ---- page
const LISTS = new Map();   // query -> Promise<sorted ids>, shared by the pages of one slice in this process
function list(lib, ctx, query) {
  const key = lib.base + "|" + query;
  if (!LISTS.has(key)) {
    const p = search(lib, ctx, query, LIST_LIMIT).then((r) => [...new Set(r.ids)].sort((a, b) => a - b));
    p.catch(() => LISTS.delete(key));
    LISTS.set(key, p);
    if (LISTS.size > 40) LISTS.delete(LISTS.keys().next().value);
  }
  return LISTS.get(key);
}

export async function page(lib, task, n, ctx) {
  const parts = task.parts || (await plan(lib, ctx)).find((t) => t.f === task.f)?.parts || [];
  let local = n, part = null;
  for (const p of parts) { if (local <= p.pages) { part = p; break; } local -= p.pages; }
  if (!part) return [];
  if (part.os) return osPage(lib, task, part, local, ctx);
  const ids = await list(lib, ctx, queryOf(part));
  // ids in record-number order, so a page is the same 200 records whatever order pages come in; the last page of a
  // slice also takes any records added since plan()
  const chunk = ids.slice((local - 1) * PAGE, local === part.pages ? undefined : local * PAGE);
  if (!chunk.length) return [];
  const avail = new Set(await list(lib, ctx, queryOf(part, true)));
  const rows = [];
  for (let i = 0; i < chunk.length; i += PAGE) {
    const batch = chunk.slice(i, i + PAGE);
    const recs = await gw(lib, ctx, "open-ils.supercat", "open-ils.supercat.record.object.retrieve", [batch]);
    (Array.isArray(recs) ? recs : []).forEach((bre, k) => {
      const marc = (bre && bre.__p || []).find((x) => typeof x === "string" && /^\s*<record/.test(x));
      if (!marc) return;
      const r = rowFromMarc(marc, task.f, lib, batch[k]);
      if (r) { r.avail = avail.has(+r.id) ? 1 : 0; rows.push(r); }
    });
  }
  return rows;
}

// ---- MARC -> row
function parseMarc(xml) {
  const cf = {}, df = [];
  for (const m of xml.matchAll(/<controlfield\b[^>]*\btag=['"](\d{3})['"][^>]*>([^<]*)<\/controlfield>/g)) cf[m[1]] = dec(m[2]);
  for (const m of xml.matchAll(/<datafield\b([^>]*)>([\s\S]*?)<\/datafield>/g)) {
    const tag = (m[1].match(/\btag=['"](\d{3})['"]/) || [])[1];
    if (!tag) continue;
    const sf = [...m[2].matchAll(/<subfield\b[^>]*\bcode=['"](.)['"][^>]*>([\s\S]*?)<\/subfield>/g)].map((s) => [s[1], dec(s[2])]);
    df.push({ tag, ind2: (m[1].match(/\bind2=['"](.)['"]/) || [])[1] || " ", sf });
  }
  const all = (tag) => df.filter((d) => d.tag === tag);
  const sub = (tag, code) => all(tag).flatMap((d) => d.sf.filter((s) => code.includes(s[0])).map((s) => s[1]));
  return { cf, df, all, sub };
}
// "[videorecording]", and the "(DVD)" / "(BLU-RAY)" tail of on-order brief records ("HERE & THERE (DVD)" at KCLS)
const tidy = (s) => String(s || "").replace(/\s*\[[^\]]*\]\s*/g, " ").replace(/\s*\((?:dvd|blu-?ray|4k[^)]*|blu-?ray\s*(?:\+|\/|and)\s*dvd|dvd\s*(?:\+|\/|and)\s*blu-?ray|video ?game)\)\s*$/i, "").replace(/\s+/g, " ").replace(/[\s\/:;=,.]+$/, "").replace(/^[\s:;=,.]+/, "").trim();
export function titleOf(m) {
  const f = m.all("245")[0];
  if (!f) return ["", ""];
  let title = "", sub = [];
  for (const [c, v] of f.sf) {
    if (c === "a" && !title) title = v;
    else if ((c === "b" || c === "n" || c === "p") && title) sub.push(v);
  }
  title = tidy(title);
  let s = tidy(sub.map(tidy).filter(Boolean).join(" ").replace(/\s+/g, " "));
  if (!s) { const i = title.indexOf(" : "); if (i > 0) { s = tidy(title.slice(i + 3)); title = tidy(title.slice(0, i)); } }
  return [title, s];
}
const PLAT = [[/switch 2/i, "Switch 2"], [/switch/i, "Switch"], [/playstation ?5|\bps5\b/i, "PS5"], [/playstation ?4|\bps4\b/i, "PS4"],
  [/playstation ?3|\bps3\b/i, "PS3"], [/xbox series/i, "Xbox Series X"], [/xbox one/i, "Xbox One"], [/xbox 360/i, "Xbox 360"],
  [/\bwii u\b/i, "Wii U"], [/\bwii\b/i, "Wii"], [/\b3ds\b/i, "3DS"], [/nintendo ds\b/i, "DS"], [/windows|\bpc\b|macintosh/i, "PC"]];
const GAME = /video ?games?|computer games?|nintendo|switch|xbox|playstation|\bps[2-5]\b|\bwii\b|game ?cube|game ?boy|\b3ds\b|sega|game card/i;
const BLU = /blu-?ray|\b4k\b|ultra hd|\buhd\b/i;

export function rowFromMarc(xml, f, lib, fallbackId) {
  const m = parseMarc(xml);
  const id = String((m.sub("901", "c")[0] || "").trim() || fallbackId || "");
  if (!/^\d+$/.test(id)) return null;
  const [title, sub] = titleOf(m);
  if (!title) return null;
  const v007 = m.cf["007"] || "";
  const hay = [m.sub("245", "abnph"), m.sub("250", "a"), m.sub("300", "abe"), m.sub("338", "a"), m.sub("538", "a"), m.sub("753", "a"), m.sub("655", "a"), m.sub("650", "a")].flat().join(" ");
  let ff = f;
  if (f === "d" && (/^v...[st]/.test(v007) || BLU.test([m.sub("245", "abnph"), m.sub("250", "a"), m.sub("300", "a"), m.sub("538", "a")].flat().join(" ")))) ff = "b";
  if (f === "g" && !GAME.test(hay)) return null;   // "Software and video games" also holds CD-ROMs, laptops, tablets
  let plat = "";
  if (ff === "g") { const ph = [m.sub("753", "a"), m.sub("538", "a"), m.sub("245", "abnph"), m.sub("250", "a"), m.sub("500", "a")].flat().join(" "); for (const [re, p] of PLAT) if (re.test(ph)) { plat = p; break; } }
  let disc = 0;
  const pubs = [...m.all("264").filter((d) => d.ind2 === "1"), ...m.all("260")].flatMap((d) => d.sf.filter((s) => s[0] === "c").map((s) => s[1]));
  for (const c of pubs) { const y = c.match(/\b(1[89]\d\d|20\d\d)\b/); if (y) { disc = +y[1]; break; } }
  if (!disc) { const y = (m.cf["008"] || "").slice(7, 11); if (/^\d{4}$/.test(y)) disc = +y; }
  if (disc > YEAR + 1 || disc < 1890) disc = 0;
  const subj = [...new Set([...m.sub("650", "a"), ...m.sub("651", "a"), ...m.sub("655", "a")].map((s) => tidy(s)).filter(Boolean))].slice(0, 12).join(" | ");
  const cover = m.sub("020", "a").length || m.sub("024", "a").length ? `${lib.base}/opac/extras/ac/jacket/medium/r/${id}` : "";
  return { id, title, sub, f: ff, disc, cover, avail: 0, holds: 0, subj, plat };
}

// ---- OpenSearch fallback (html-full: title, subjects, "Available copies", jacket; no year)
async function osPage(lib, task, part, n, ctx) {
  const t = await getText(lib, ctx, osUrl(lib, part.os, part.org, n), "text/html");
  if (!/Search results for/.test(t)) throw new Error("OpenSearch feed answered no result page");
  return osRows(t, task.f, lib);
}
export function osRows(t, f, lib) {
  const rows = [];
  const strip = (s) => dec(String(s).replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
  for (const blk of t.split(/<dt>/).slice(1)) {
    const idm = blk.match(/biblio-record_entry\/(\d+)/);
    if (!idm) continue;
    const a = blk.match(/<a [^>]*>([\s\S]*?)<\/a>/);
    let full = tidy(strip(a ? a[1] : ""));
    let title = full, sub = "";
    const ci = full.indexOf(" : ");
    if (ci > 0) { title = full.slice(0, ci); sub = full.slice(ci + 3); }
    title = tidy(title.replace(/\s+\/\s.*$/, "")); sub = tidy(sub.replace(/\s+\/\s.*$/, ""));
    if (!title) continue;
    const av = blk.match(/Available copies:\s*(\d+)/);
    const subs = [...blk.matchAll(/html-full\/subject\?[^>]*>([^<]*)<\/a>/g)].map((x) => tidy(strip(x[1]))).filter(Boolean);
    const jk = blk.match(/src="([^"]*jacket[^"]*)"/);
    let cover = jk ? dec(jk[1]).replace("/small/", "/medium/") : "";
    if (cover.startsWith("/")) cover = lib.base + cover;
    rows.push({ id: idm[1], title, sub, f, disc: 0, cover, avail: av && +av[1] > 0 ? 1 : 0, holds: 0, subj: subs.join(" | "), plat: "" });
  }
  return rows;
}
