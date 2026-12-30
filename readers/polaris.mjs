// Polaris PowerPAC reader (classic PowerPAC 7/8 on /polaris/ and *.polarislibrary.com hosts).
// Flow per format: GET search/searchresults.aspx (302, sets session cookie) -> GET process.search (runs the search,
// 302) -> GET search/components/ajaxResults.aspx?page=N&hpp=100 (HTML list of 100 brief records, session based).
export const system = "polaris";
const PAGE = 100; // hpp values offered by the PAC: 10,20,30,50,100. Anything higher is ignored (falls back to 10).

export function libFromUrl(url) {
  let u;
  try { u = new URL(String(url).trim()); } catch { try { u = new URL("https://" + String(url).trim()); } catch { return null; } }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) return null;
  const host = u.hostname.toLowerCase();
  const m = u.pathname.match(/^(.*?\/polaris)(\/|$)/i);
  // hosted PowerPAC (*.polarislibrary.com) lives under /polaris; a bare host link (no path) means that
  const base = "https://" + u.host.toLowerCase() + (m ? m[1] : /^\/?$/.test(u.pathname) || /\.polarislibrary\.com$/i.test(u.hostname) ? "/polaris" : "");   // a bare host means the usual /polaris path
  const ctx = (u.searchParams.get("ctx") || "").toLowerCase();
  const scope = /^[0-9.]+$/.test(ctx) ? ctx.replace(/\./g, "-") : "";
  const id = "polaris." + host + (m && m[1].length > 8 ? "" : "") + (scope ? "_" + scope : "");
  return { id: id.replace(/[^a-z0-9._-]/g, "-"), host, base };
}

const ctxOf = (lib) => { const s = lib.id.split("_")[1]; return s ? s.replace(/-/g, ".") : ""; };
const ctxQ = (lib) => (ctxOf(lib) ? "ctx=" + ctxOf(lib) + "&" : "");

// Where the PAC really lives. Hosted PowerPACs (*.polarislibrary.com) used to sit under /polaris; since late 2026 many
// answer at the site root instead and send every /polaris/... request to error.aspx?BadReq=1. The first request of a
// copy asks the address the link names; if that is not a PAC, the other one is tried, and the answer is remembered.
const BASES = new Map();
const isPac = (res, html) => res.status === 200 && /\bTOM=|searchresults\.aspx/i.test(html) && !/error\.aspx/i.test(res.url || "");
async function baseOf(lib, ctx) {
  if (BASES.has(lib.id)) return BASES.get(lib.id);
  const root = new URL(lib.base).origin, alts = [lib.base, lib.base === root ? root + "/polaris" : root];
  let found = lib.base;
  for (const b of alts) {
    try {
      const res = await ctx.fetch(b + "/search/default.aspx?" + ctxQ(lib) + "type=Advanced", { redirect: "manual", headers: { accept: "text/html" } });
      const html = await res.text();
      if (res.status === 200 && isPac(res, html)) { found = b; break; }
      // Forsyth County left Polaris for Vega: every old address shows the new site, and was asked 18 times for nothing
      if (/<title>\s*Vega Discover/i.test(html)) throw Object.assign(new Error("the library moved to another catalog (Vega Discover)"), { permanent: true, moved: true });
    } catch (e) { if (e.moved || e.resting || e.budget) throw e; /* not here: try the other address */ }
  }
  if (found !== lib.base) ctx.log(`  polaris ${lib.host}: the catalog answers at ${found}, not ${lib.base}`);
  BASES.set(lib.id, found);
  return found;
}
// pos=1 is needed: without it the PAC sends a record link to its search page (checked 12.2.26 on Burlington, Omaha,
// Aberdeen, Columbus: "title.aspx?cn=N" -> /search/, "title.aspx?pos=1&cn=N" -> the record).
export function recordTemplate(lib) { return (BASES.get(lib.id) || lib.base) + "/search/title.aspx?" + ctxQ(lib) + "pos=1&cn={id}"; }

// ---- session handling (cookies kept by hand; redirects followed by hand)
const sessions = new Map();
// Cornwall ON, lpl and Rivershare answer the list only after the results page itself was opened in the
// session; without that ajaxresults sends you back to the search page. Learned per library, so nobody else pays the extra request. (12.23.26)
const OPEN_PAGE = new Set();
function cookiesFrom(res, jar) {
  const list = res.headers.getSetCookie ? res.headers.getSetCookie() : (res.headers.get("set-cookie") || "").split(/,(?=\s*[\w.-]+=)/);
  for (const c of list) { const kv = c.split(";")[0].trim(); const i = kv.indexOf("="); if (i > 0) jar[kv.slice(0, i)] = kv.slice(i + 1); }
}
const cookieHeader = (jar) => Object.entries(jar).map(([k, v]) => k + "=" + v).join("; ");
async function hop(ctx, url, jar, extra = {}) {
  let cur = url;
  for (let i = 0; i < 6; i++) {
    const res = await ctx.fetch(cur, { redirect: "manual", headers: { cookie: cookieHeader(jar), accept: "text/html", ...extra } });
    cookiesFrom(res, jar);
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      cur = new URL(res.headers.get("location"), cur).href;
      if (/process\.search/i.test(cur) || i === 0) continue; // run the search, then stop
      return null;
    }
    if (res.status >= 400) throw new Error("HTTP " + res.status + " " + cur);
    return res;
  }
  return null;
}
// a term that starts with "=" is a Boolean search in Polaris's own words: "=PD=2015 AND TOM=dvd"
function searchUrl(base, lib, limit, sort, term = "*") {
  return base + "/search/searchresults.aspx?" + ctxQ(lib) + (term[0] === "=" ? "type=Boolean&term=" + encodeURIComponent(term.slice(1)) : "type=Advanced&term=" + encodeURIComponent(term)) + "&by=KW&sort=" + sort + "&page=0&limit=" + encodeURIComponent(limit).replace(/%3D/g, "=");
}
async function openSearch(lib, limit, ctx, sort, term) {
  const jar = {};
  // hop 1 gives the cookie + redirect to process.search; hop 2 runs the search (we do not need its html page)
  let url = searchUrl(await baseOf(lib, ctx), lib, limit, sort, term);
  for (let i = 0; i < 4; i++) {
    const res = await ctx.fetch(url, { redirect: "manual", headers: { cookie: cookieHeader(jar), accept: "text/html" } });
    cookiesFrom(res, jar);
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      url = new URL(loc, url).href;
      if (/process\.search/i.test(url)) {
        // the search answers at the site root while the search page still opens under /polaris (Laurel County): follow it
        const real = url.slice(0, url.search(/\/process\.search/i));
        if (real !== BASES.get(lib.id) && new URL(real).host === lib.host) { ctx.log(`  polaris ${lib.host}: searches answer at ${real}`); BASES.set(lib.id, real); }
        continue;
      }
      if (OPEN_PAGE.has(lib.id)) { const p = await ctx.fetch(url, { redirect: "manual", headers: { cookie: cookieHeader(jar), accept: "text/html" } }); cookiesFrom(p, jar); await p.text(); }
      break; // redirect back to searchresults.aspx: search is stored in the session now
    }
    if (res.status >= 400) throw new Error("HTTP " + res.status + " " + url);
    // Washington County, Oregon answers searches with a JavaScript check that keeps programs out. That's a no: leave it.
    if (res.status === 200 && /JavaScript check|cannot run JavaScript/i.test(await res.text())) throw Object.assign(new Error("bot wall (the library checks for a browser)"), { permanent: true });
    break;
  }
  return jar;
}
const r_isCap = (t) => t >= 10000 && t % 10000 === 0; // a list cut at the retrieval limit reports exactly 10000 (or 100000)
async function results(lib, limit, n, ctx, fresh, sort = "PD", term = "*") {
  const key = lib.id + "|" + limit + "|" + sort + "|" + term;
  let jar = !fresh && sessions.get(key);
  if (!jar) { jar = await openSearch(lib, limit, ctx, sort, term); sessions.set(key, jar); }
  const res = await ctx.fetch((await baseOf(lib, ctx)) + "/search/components/ajaxresults.aspx?page=" + n + "&hpp=" + PAGE,
    { headers: { cookie: cookieHeader(jar), accept: "text/html", "x-requested-with": "XMLHttpRequest" } });
  if (res.status >= 400) throw new Error("HTTP " + res.status + " ajaxResults");
  const html = await res.text();
  const m = html.match(/result-count">\s*(?:\d[\d,]*)\s*-\s*(?:\d[\d,]*)\s*of\s*([\d,]+)/i);
  if (!m) {
    if (!/title\.aspx\?[^"]*\bcn=\d+/i.test(html) && html.length < 20000 && fresh) return { html, total: 0 }; // zero hits answers a bare fragment
    if (!fresh) return results(lib, limit, n, ctx, true, sort, term); // session expired
    if (!OPEN_PAGE.has(lib.id)) {
      OPEN_PAGE.add(lib.id);
      try { const r = await results(lib, limit, n, ctx, true, sort, term); ctx.log(`  polaris ${lib.host}: lists answer only after the results page is opened`); return r; }
      catch (e) { OPEN_PAGE.delete(lib.id); throw e; }
    }
    throw new Error("no result list in answer (" + html.length + " bytes): " + html.replace(/\s+/g, " ").slice(0, 400));
  }
  return { html, total: +m[1].replace(/,/g, ""), partial: r_isCap(+m[1].replace(/,/g, "")) };
}

// ---- formats
// "DVD", "DVDs", "DVD discs", and the same with a scope tail: "DVD - All Libraries" (Onondaga), "DVD (all branches)".
// Not "Book + DVD", "Blu-ray and DVD", "Audiobook on DVD".
// One menu entry for every film format ("Video - All Libraries" at SALS, "Movies", "DVD and Blu-ray"): used only when
// the PAC offers no DVD filter of its own. Each row then says what it is through its format icon.
const isVideoLabel = (label) => /^(videos?|movies?|films?|videos? ?(\/|and|&) ?dvds?|dvds? ?(\/|and|&) ?videos?|dvds? ?(\/|and|&) ?blu-?rays?|blu-?rays? ?(\/|and|&) ?dvds?)( discs?)?(\s*(-|–|\(|:)\s*(all|every|any)\b.*)?$/i.test(label);
const iconFormat = (alt) => /blu-?ray|4k|uhd/i.test(alt) ? "b" : /dvd/i.test(alt) ? "d" : /game/i.test(alt) ? "g" : "";
const isDvdLabel = (label) => /^dvds?( discs?)?(\s*(-|–|\(|:)\s*(all|every|any)\b.*)?$/i.test(label);
const LIMIT_CACHE = new Map();
async function limits(lib, ctx) {
  if (LIMIT_CACHE.has(lib.id)) return LIMIT_CACHE.get(lib.id);
  const res = await ctx.fetch((await baseOf(lib, ctx)) + "/search/default.aspx?" + ctxQ(lib) + "type=Advanced", { headers: { accept: "text/html" } });
  if (res.status >= 400) throw new Error("HTTP " + res.status + " advanced search page");
  const html = await res.text();
  const out = { b: [], d: [], g: [], v: [] };
  // value is "TOM=dvd", or the library's own wider filter: "TOM=brd AND AB={list}1,2{/list}", "(TOM=dvd OR TOM=vid) AND AB=..."
  for (const m of html.matchAll(/<option[^>]*value="([^"]*\bTOM=[a-z0-9]{2,4}[^"]*)"[^>]*>\s*([^<]*)/gi)) {
    const val = dec(m[1]), label = m[2].replace(/^[-\s]+/, "").replace(/\s+/g, " ").trim();
    if (/TOM=\*/.test(val)) continue;
    const vs = [/^TOM=[a-z0-9]{2,4}$/i.test(val) ? "TOM=" + val.slice(4).toLowerCase() : val];   // "(TOM=dvd OR TOM=vid) AND ...": split in partsOf if ignored
    const into = /blu/i.test(label) && !/\band\b.*dvd|dvd.*\band\b/i.test(label) ? out.b : isDvdLabel(label) ? out.d : /video ?games?/i.test(label) ? out.g : isVideoLabel(label) ? out.v : null;
    if (into) into.push(...vs);
  }
  const lim = {};
  for (const f of ["b", "d", "g", "v"]) if (out[f].length) lim[f] = [...new Set(out[f])]; // one search per option ("OR" is not honoured everywhere)
  LIMIT_CACHE.set(lib.id, lim);
  return lim;
}

// Polaris's own codes for the three formats. A PAC whose "Limit by" menu does not list one may still answer it
// (Arlington lists no Blu-ray option but honours TOM=brd), or ignore it (Salt Lake County): plan() tries it once.
const STD = { b: "TOM=brd", d: "TOM=dvd", g: "TOM=vgm" };
const TERM = { b: "blu-ray", d: "dvd", g: "video game" };   // the word searched when the PAC has no filter for a format
// Catalogs whose records mostly don't say "dvd": Seattle's word search found 2,995 of about 18,000 DVDs (12.28.26). These words come
// from the description ("1 videodisc"). Extra lists, so only for a library named here; each row's format icon says what it is.
const MORE_TERMS = { "spl.polarislibrary.com": ["videodisc", "videodiscs"] };
const ICON = /c-title-detail-formats__img[^>]*\balt="([^"]*)"/i;
// A list that fills the PAC's retrieval limit (1,000 at Arlington, 2,000, 3,000 or 10,000 elsewhere) is read one
// publication year at a time (12.19.26: Arlington 2015 = 878 DVDs, its whole list stopped at 1,000). That also costs less
// than the older way, the same list in 4 sort orders. null = this PAC doesn't do year searches: use the older way.
const capped = (t) => t >= 1000 && t % 1000 === 0;
async function yearParts(lib, lim, ctx, ignored, cap) {
  if (!/^TOM=[a-z0-9]{2,4}$/i.test(lim)) return null;
  const now = new Date().getFullYear(), out = [];
  const ask = async (cql) => { const term = `=${cql} AND ${lim}`, r = await results(lib, "TOM=*", 1, ctx, true, "PD", term); return { term, r }; };
  const first = await ask("PD=" + (now - 8));
  if (!first.r.total || first.r.total >= cap || ignored(first.r)) return null;
  for (let y = now + 1; y >= 1997; y--) {       // DVDs start in 1997
    const { term, r } = y === now - 8 ? first : await ask("PD=" + y);
    if (!r.total || ignored(r)) continue;
    out.push({ lim: "TOM=*", term, sort: "PD", pages: Math.ceil(r.total / PAGE), count: r.total });
    if (capped(r.total)) out.push({ lim: "TOM=*", term, sort: "TI", pages: Math.ceil(r.total / PAGE), count: 0 });
  }
  return out;
}
const PARTS = new Map();
async function partsOf(lib, f, ctx) {
  const key = lib.id + "|" + f;
  if (PARTS.has(key)) return PARTS.get(key);
  const lim = await limits(lib, ctx);
  const parts = [];
  // a filter the PAC ignores answers the whole catalog (books too): measure that once and skip such searches
  const allKey = lib.id + "|*";
  const ids = (h) => [...h.matchAll(/title\.aspx\?[^"]*\bcn=(\d+)/gi)].map((m) => m[1]).slice(0, 20).join(",");
  if (!PARTS.has(allKey)) { const a = await results(lib, "TOM=*", 1, ctx, true); PARTS.set(allKey, { ids: ids(a.html), total: a.total }); }
  const all = PARTS.get(allKey);
  // same first records as "all formats", or as many hits as the whole catalog = the filter did nothing. (The second test
  // caught Denver, Topeka, Torrance, Pierce County and Davis County, where an ignored TOM=vgm came back in another order
  // and 80,000 to 100,000 books were copied as games until 12.2.26.)
  // "All formats" can stop at the retrieval limit: Cornwall ON says 10,000 for everything and has 9,623 DVDs, so its working
  // DVD filter was skipped (12.24.26, 11,911 titles -> 5,982). A page whose format icons are nearly all this format proves the filter works.
  const proven = (r) => { const icons = r.html.split(ROW).slice(1).map((x) => (x.match(ICON) || [])[1] || ""); return f !== "v" && icons.length > 0 && icons.filter((a) => iconFormat(a) === f).length >= icons.length * 0.9; };
  const ignored = (r) => (!!all.ids && ids(r.html) === all.ids) || (all.total >= 5000 && r.total >= all.total * 0.9 && !(r_isCap(all.total) && proven(r)));
  // A code the menu doesn't list can answer some other list instead: Cobleskill NY gives the same 42,898 books and e-books for
  // dvd, brd and vgm (not its "all formats" list, so the tests above miss it), and 39,000 books were copied as Blu-rays (12.27.26).
  const FITS = f === "g" ? /game|software/i : /dvd|blu-?ray|4k|uhd|video|dis[ck]|movie|film/i;
  const other = (r) => { const icons = r.html.split(ROW).slice(1).map((x) => (x.match(ICON) || [])[1] || "").filter(Boolean); return f !== "v" && icons.length >= 20 && icons.filter((a) => FITS.test(a) && !/music/i.test(a)).length < icons.length * 0.1; };
  const queue = [...(lim[f] || [])];
  const listed = f === "v" || Object.values(lim).flat().some((v) => v.toLowerCase().replace(/\bnot\b.*$/, "").includes(STD[f].toLowerCase()));   // "(TOM=dvd) not (TOM=brd)" lists dvd only
  if (!listed) queue.push(STD[f]);
  while (queue.length) {
    const l = queue.shift();
    let r = await results(lib, l, 1, ctx, true);
    // a slow search can answer "nothing" once: a filter the catalog's own menu lists is asked again before it's believed
    // (Edison NJ, 12.22.26: 14 s per search; its 43,991 DVDs were missed and only 5,511 found by the word "dvd")
    if (!r.total && (lim[f] || []).includes(l)) r = await results(lib, l, 1, ctx, true);
    if (!r.total) continue;
    if (!(lim[f] || []).includes(l) && l === STD[f] && other(r)) { ctx.log(`  polaris ${lib.host}: ${l} isn't in the menu and lists other things, skipped`); continue; }
    if (ignored(r)) {
      const or = l.match(/^\(([^)]*)\)(.*)$/);   // OR not honoured here: one search per code
      if (or) queue.unshift(...or[1].split(/\s+OR\s+/i).map((c) => c.trim() + or[2]));
      else ctx.log(`  polaris ${lib.host}: filter ${l.slice(0, 40)} answers the whole catalog, skipped`);
      continue;
    }
    if (r.total === 1000) ctx.log(`  polaris ${lib.host}: ${l.slice(0, 40)} stops at 1000 hits, the PAC's result limit: only part of that format is copied`);
    const years = capped(r.total) && f !== "v" ? await yearParts(lib, l, ctx, ignored, r.total) : null;
    if (years?.length) {
      const sum = years.reduce((a, p) => a + p.count, 0);
      ctx.log(`  polaris ${lib.host}: ${l.slice(0, 40)} stops at ${r.total}; read year by year = ${sum} titles`);
      // the cut list itself goes first: it also holds discs dated with a typo (9999) or before 1997
      parts.push({ lim: l, sort: "PD", pages: Math.ceil(r.total / PAGE), count: 0 }, ...years);
      continue;
    }
    parts.push({ lim: l, sort: "PD", pages: Math.ceil(r.total / PAGE), count: r.total, ...(f === "v" ? { mixed: 1 } : {}) });
    // The PAC stops a result list at its retrieval limit (10000 at some libraries, flagged "--partial"). Re-run the
    // same search under other sort orders: each shows a different first 10000, so the union reaches further.
    if (r.partial) for (const sort of ["TI", "CALL", "AU_PD"]) parts.push({ lim: l, sort, pages: Math.ceil(r.total / PAGE), count: 0, ...(f === "v" ? { mixed: 1 } : {}) });   // same titles in another order: not more catalog
  }
  // No filter for the format at all (Salt Lake County: Blu-rays have their own format icon but no TOM code the PAC
  // honours, and TOM=dvd leaves them out). Search the word instead and keep only rows whose format icon says so.
  // The same for DVDs and games where the PAC's menu was cut down to a few formats (CCS in Illinois lists books,
  // audiobooks and "Blu-ray + DVD" only, yet "dvd" as a keyword finds its 90,000 DVDs, each with a DVD icon).
  // (CCS also lists only the "Blu-ray + DVD" combo packs, TOM=bdv: its plain Blu-rays are found by the word too.)
  if ((!parts.length || (f === "b" && parts.every((p) => /^TOM=bdv$/i.test(p.lim)))) && TERM[f]) {
    const term = TERM[f];
    const r = await results(lib, "TOM=*", 1, ctx, true, "PD", term);
    const icons = r.html.split(ROW).slice(1).map((x) => (x.match(ICON) || [])[1] || "");
    const share = icons.length ? icons.filter((a) => iconFormat(a) === f).length / icons.length : 0;
    if (r.total && share >= 0.2) {
      parts.push({ lim: "TOM=*", term, keep: f, sort: "PD", pages: Math.ceil(r.total / PAGE), count: Math.round(r.total * share * (f === "b" ? 1 : 0.6)) });   // "dvd" and "video game" also find books and soundtracks, more so on older pages than on page 1
      if (r.partial) for (const sort of ["TI", "CALL", "AU_PD"]) parts.push({ lim: "TOM=*", term, keep: f, sort, pages: Math.ceil(r.total / PAGE), count: 0 });
    }
  }
  if (f === "d" && parts.some((p) => p.keep)) for (const term of MORE_TERMS[lib.host] || []) {
    const r = await results(lib, "TOM=*", 1, ctx, true, "PD", term);
    ctx.log(`  polaris ${lib.host}: the word "${term}" finds ${r.total}`);
    if (!r.total || ignored(r)) continue;
    for (const sort of r.partial ? ["PD", "TI", "CALL", "AU_PD"] : ["PD"]) parts.push({ lim: "TOM=*", term, mixed: 1, sort, pages: Math.ceil(r.total / PAGE), count: 0 });   // the same discs again, partly: not more catalog
  }
  PARTS.set(key, parts);
  return parts;
}

export async function plan(lib, ctx) {
  const out = [];
  const add = (f, parts, key) => { if (parts.length) out.push({ f, ...(key ? { key } : {}), pages: parts.reduce((a, p) => a + p.pages, 0), count: parts.reduce((a, p) => a + p.count, 0), parts }); };
  // no DVD filter of its own but one for all video: copy that list and let each row's format icon say DVD or Blu-ray
  const dvd = await partsOf(lib, "d", ctx);
  const video = dvd.length ? [] : await partsOf(lib, "v", ctx);
  if (video.length) add("d", video, "v");
  else { add("b", await partsOf(lib, "b", ctx)); add("d", dvd); }
  add("g", await partsOf(lib, "g", ctx));
  return out;
}

const dec = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, c) => String.fromCharCode(+c));
const text = (s) => dec(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const PLAT = [[/nintendo switch 2|switch 2/i, "Switch 2"], [/switch/i, "Switch"], [/playstation ?5|\bps5\b/i, "PS5"], [/playstation ?4|\bps4\b/i, "PS4"], [/playstation ?3|\bps3\b/i, "PS3"],
  [/xbox series/i, "Xbox Series X"], [/xbox one/i, "Xbox One"], [/xbox 360/i, "Xbox 360"], [/\bwii u\b/i, "Wii U"], [/\bwii\b/i, "Wii"], [/\b3ds\b/i, "3DS"], [/\bnintendo ds\b/i, "DS"], [/\bpc\b|windows/i, "PC"]];

// one result on the page: the usual wrapper, or Baltimore County's own theme (16,329 DVDs, read as 0 until 12.19.26)
const ROW = /<div class="search__position">|<div class="content-module" id="__pos-\d+">/;
function splitTitle(raw) {
  let t = raw.replace(/\s*\[[^\]]*\]/g, "").replace(/\s*\((?:dvd|blu-?ray(?: disc)?|4k(?: uhd| ultra hd)?)\)\s*$/i, "").replace(/\s+\/\s.*$/, "").replace(/\s*\/$/, "").trim();
  let sub = "";
  const i = t.search(/\s:\s|:\s/);
  if (i > 2) { sub = t.slice(i).replace(/^\s*:\s*/, ""); t = t.slice(0, i); }
  return [t.replace(/[\s.,;:]+$/, ""), sub.replace(/[\s.,;:/]+$/, "")];
}

// "Local Availability: 2 (of 3)", "System Availability (physical copies): 5 (of 6)", "Available Copies At All Libraries: 2 (of 3)".
// The words in brackets hid the shelf status of 48 catalogs (120 libraries: BCCLS, Louisville, Scottsdale, Tempe) until
// 12.19.26. The library's own count comes first; when it owns no copy ("0 (of 0)") the whole system's count is used.
function onShelf(b) {
  let first = null;
  for (const m of b.matchAll(/nsm-brief-label[^>]*>\s*(?:(?:Local |System )?Availability|Available Copies)[^<:]*:[\s\S]{0,300}?nsm-brief-inline-subzone">\s*(\d+)\s*\(of\s*(\d+)/gi)) {
    first ??= +m[1];
    if (+m[2] > 0) return +m[1] > 0 ? 1 : 0;
  }
  return first > 0 ? 1 : 0;
}
export async function page(lib, task, n, ctx) {
  const parts = task.parts || (await partsOf(lib, task.key === "v" ? "v" : task.f, ctx));
  let local = n, part = null;
  for (const p of parts) { if (local <= p.pages) { part = p; break; } local -= p.pages; }
  if (!part) return [];
  const { html } = await results(lib, part.lim, local, ctx, false, part.sort || "PD", part.term || "*");
  const blocks = html.split(ROW).slice(1);
  // An answer without titles in the middle of a list is a failed page, not an empty one: it's asked again later. Counted as
  // read, 70 pages in a row went missing at Eastern Shore MD (28,050 titles -> 19,255, 12.28.26). Only the last page may be
  // empty, when the list got shorter while it was being read.
  if (!blocks.length && !(local > 1 && local === part.pages)) throw new Error(`page ${local} of ${part.pages} came back without titles`);
  const rows = [];
  for (const b of blocks) {
    const cn = b.match(/title\.aspx\?[^"]*?\bcn=(\d+)/i);
    if (!cn) continue;
    if (part.keep && iconFormat((b.match(ICON) || [])[1] || "") !== part.keep) continue;   // keyword hit of another format
    const f = part.mixed ? iconFormat((b.match(ICON) || [])[1] || "") : task.f;
    if (!f) continue;   // a videocassette or a streaming title in the "all video" list
    if (f === "g" && !part.mixed) { const alt = (b.match(ICON) || [])[1] || ""; if (alt && !/game|software/i.test(alt)) continue; }   // a book in a games list
    const link = b.match(/<a class="nsm-brief-action-link"[^>]*>([\s\S]*?)<\/a>/i);
    const rawTitle = link ? text(link[1]) : "";
    if (!rawTitle) continue;
    const [title, sub] = splitTitle(rawTitle);
    let disc = 0;
    const pd = b.match(/Publisher, Date:[\s\S]*?nsm-short-item[^>]*>([\s\S]*?)<\/span>/i);
    const yrs = pd ? (text(pd[1]).match(/\b(19|20)\d\d\b/g) || []) : [];
    const py = b.match(/c-title-detail__pub-year">\s*(\d{4})/);
    if (yrs.length) disc = +yrs[0]; else if (py) disc = +py[1];
    if (disc > new Date().getFullYear() + 1 || disc < 1900) disc = 0; // catalogers' typos (2105, 9999)
    let cover = "";
    const im = b.match(/<img[^>]*id="hover_image_\d+"[^>]*src="([^"]+)"/i);
    if (im && !/upc=&|isbn=&upc=&issn=&/.test(im[1]) && !/nocover|blank|default/i.test(im[1])) cover = dec(im[1]);
    const hm = b.match(/nsm-e8">\s*(\d+)/);
    const on = onShelf(b);
    const sm = b.match(/Subject[^<]*<\/span>[\s\S]*?nsm-short-item[^>]*>([\s\S]*?)<\/span>\s*<\/div>/i);
    let plat = "";
    if (f === "g") { const hay = rawTitle + " " + text(b.match(/Call Number[\s\S]{0,300}/)?.[0] || ""); for (const [re, nm] of PLAT) if (re.test(hay)) { plat = nm; break; } }
    rows.push({ id: cn[1], title, sub, raw: rawTitle, type: (b.match(ICON) || [])[1] || "", f, disc, cover, avail: on, holds: hm ? +hm[1] : 0, subj: sm ? text(sm[1]) : "", plat });
  }
  return rows;
}
