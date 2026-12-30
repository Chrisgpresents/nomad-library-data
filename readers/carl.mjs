// CARL (TLC) LS2 PAC / "CARL.Connect Discovery" reader. POST JSON to <base>/search.
export const system = "carl";

export function libFromUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) return null;
  const host = u.hostname.toLowerCase();
  return { id: "carl." + host.replace(/[^a-z0-9._-]/g, "-"), host, base: u.origin };
}

const PAGE = 50; // 200 is honoured too but costs 4x the time per request, so no gain
const GAME = /game|playstation|ps[2-5]\b|xbox|nintendo|switch|\bwii/i;

async function search(lib, ctx, term, startIndex, hits, filters = []) {
  const body = JSON.stringify({
    searchTerm: term, hitsPerPage: hits, startIndex, facetFilters: filters, branchFilters: [],
    sortCriteria: "Title", dbCodes: [],
  });
  const r = await ctx.fetch(lib.base + "/search", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8", accept: "application/json" },
    body,
  });
  if (!r.ok) throw new Error("carl search " + r.status);
  const txt = await r.text();
  try { return JSON.parse(txt); } catch { throw new Error("carl: not JSON: " + txt.slice(0, 120)); }
}

// Handley files console games as format "Software", title "1-2-Switch [Nintendo Switch electronic game (chip)]."
const GAME_NOTE = /\[([^\]]*(?:electronic game|video ?game|playstation|xbox|nintendo|switch|\bwii)[^\]]*)\]/i;
function kind(fmt, title = "") {
  const f = String(fmt || "");
  if (/blu|uhd|4k/i.test(f)) return "b";
  if (/dvd/i.test(f)) return "d";
  if (GAME.test(f)) return "g";
  if (/software|cd-?rom|computer|electronic/i.test(f) && GAME_NOTE.test(title)) return "g";
  return "";
}
// New Braunfels, Oberlin and Calloway County file most discs as just "Video Recording" (12.19.26: 1,039 of New Braunfels'
// 10,832 were kept). The shelf says which: collection "BLU-RAY SERIES", shelf mark "BLU BOB"; "DVD SER BLU S13" is Blue Bloods.
function kindOf(r) {
  const f = kind(r.format, r.shortTitle);
  if (f || !/^video ?recordings?$/i.test(String(r.format || "").trim())) return f;
  const copies = (r.holdingsInformations || []).filter(h => !h.hideFromPublic), where = h => (h.collectionName || "") + " | " + (h.shelfLocation || "");
  const about = (r.extent || "") + " " + (r.shortTitle || ""), all = about + " " + copies.map(where).join(" ");
  const blu = copies.filter(h => /blu-?ray/i.test(where(h)) || /^\s*blu\b/i.test(h.shelfLocation || "")).length;
  if (/blu-?ray/i.test(about) || (blu && blu * 2 >= copies.length)) return "b";
  if (/\bdvds?\b/i.test(all)) return "d";
  if (/vhs|video ?cassette|online|streaming/i.test(all)) return "";
  return /dis[ck]/i.test(about) ? "d" : "";
}

// Disc search term: LS2 PAC has no "match all" or format qualifier; "dvd" hits every DVD/Blu-ray (subject
// "DVDs"/"Blu-ray DVDs" + call number). Each resource carries its own `format`, so we classify per row.
export async function plan(lib, ctx) {
  const d = await search(lib, ctx, "dvd", 0, 1);
  const out = [];
  const total = d.totalHits || 0;
  // one entry; page() returns both DVD and Blu-ray rows from the same stream (rows carry their own f)
  if (total) out.push({ f: "d", pages: Math.ceil(total / PAGE), count: total, q: "dvd", note: "rows include f:b too" });
  // Los Angeles files Blu-rays without the word "dvd" anywhere (5 of them in a copy of 38,588, nomad-library #19): when
  // the word "blu-ray" finds titles that "blu-ray dvd" doesn't, its list is read too (the copier skips repeats)
  const blu = await search(lib, ctx, "blu-ray", 0, 20), bn = blu.totalHits || 0;
  if (bn && (blu.resources || []).some(r => kindOf(r) === "b")) {
    const both = (await search(lib, ctx, "blu-ray dvd", 0, 1)).totalHits || 0;
    if (bn - both > Math.max(20, bn * 0.05)) out.push({ f: "b", pages: Math.ceil(bn / PAGE), count: bn, q: "blu-ray" });
  }
  const g = await search(lib, ctx, "video game", 0, 20);
  const gn = (g.resources || []).filter(r => kind(r.format, r.shortTitle) === "g").length;
  if (gn >= 3) out.push({ f: "g", pages: Math.ceil((g.totalHits || 0) / PAGE), count: g.totalHits || 0, q: "video game" });
  return out;
}

const clean = s => String(s || "").replace(/\s*\[[^\]]*\]\s*/g, " ").replace(/\s*[\/:;,.]\s*$/, "").replace(/\s+/g, " ").trim();

export async function page(lib, task, n, ctx) {
  const d = await search(lib, ctx, task.q || "dvd", (n - 1) * PAGE, PAGE);
  const rows = [];
  for (const r of d.resources || []) {
    if (r.rtype && r.rtype !== 1) continue;
    const f = kindOf(r);
    if (!f) continue;
    if (task.f === "g" ? f !== "g" : f === "g") continue;
    if (task.f === "b" && f !== "b") continue;
    const year = parseInt(r.publicationDate && r.publicationDate.publicationDate, 10) || 0;
    const avail = (r.holdingsInformations || []).some(h => h.onshelf && !h.hideFromPublic) ? 1 : 0;
    rows.push({
      id: String(r.id), title: clean(r.shortTitle), sub: "", raw: String(r.shortTitle || ""), type: String(r.format || ""), f, disc: year, cover: "",
      avail, holds: 0, subj: r.mainSeries || "", plat: f === "g" ? (GAME.test(r.format) ? String(r.format) : (String(r.shortTitle || "").match(GAME_NOTE) || [])[1] || "") : "",
    });
  }
  return rows;
}

// "?section=", not "#section=": version 3.7 (Los Angeles, Loudoun, Volusia, Berkeley) shows an empty page for the "#" form;
// version 5 opens both (14 catalogs opened in a browser, 12.27.26).
export function recordTemplate(lib) {
  return lib.base + "/?section=resource&resourceid={id}&pageIndex=0&pageSize=10";
}

export async function libraryName(lib, ctx) { return null; }
