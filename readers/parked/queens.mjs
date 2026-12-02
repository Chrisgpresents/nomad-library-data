// Queens Public Library (www.queenslibrary.org). QPL's catalog search is its own Drupal site over a SirsiDynix Solr
// index; there is no JSON search. The search page (/search/book) is server-rendered and its "Load More" button asks
// GET /search/call?searchField=*&category=book&searchFilter= FORMAT_facet:<F>&pageParam=<p>&solrsort=TITLE_min_ssort ASC
// which answers an HTML fragment of 12 result cards (fixed: rows/limit parameters are ignored, measured 12.2.26).
// Each card carries its record as JSON in a script: arrJsonData_chamo['<bib id>'] = '<html-escaped JSON>'.
// Formats (FORMAT_facet): BLURAY, DVD, MOVIE (more DVDs, a few VCDs) and VIDEO_GAME (with some old CD-ROM software,
// formatType "eResource", which is skipped). Paging runs to the last card with no cap (pageParam 4529 = card 54,349).
// The list carries no availability, holds, subjects or covers: each of those is one more request per title on the
// record page, so avail/holds are 0 and covers are Amazon images only where the card names an ISBN.
export const system = "queens";
const ORIGIN = "https://www.queenslibrary.org";
const PAGE = 12;
const SORT = "TITLE_min_ssort ASC";
const FORMATS = [["b", "BLURAY"], ["d", "DVD"], ["d", "MOVIE"], ["g", "VIDEO_GAME"]];

export function libFromUrl(url) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(String(url).trim()) ? String(url).trim() : "https://" + String(url).trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (host !== "queenslibrary.org" && host !== "www.queenslibrary.org") return null;
  return { id: "queens.queenslibrary.org", host: "www.queenslibrary.org", base: ORIGIN };
}

// the record page answers for any first two path parts: /dvd/<anything>/<bib id> opens Blu-rays and games too
export function recordTemplate() { return ORIGIN + "/dvd/record/{id}"; }
export async function libraryName() { return "Queens Public Library"; }

const q = (fmt, extra) => "searchField=*&category=book&searchFilter=" + encodeURIComponent(" FORMAT_facet:" + fmt) + extra;
async function get(ctx, url) {
  const res = await ctx.fetch(url, { headers: { accept: "text/html" } });
  return await res.text();
}

export async function plan(lib, ctx) {
  const out = [];
  for (const [f, fmt] of FORMATS) {
    const h = await get(ctx, `${ORIGIN}/search/book?${q(fmt, "")}`);
    const m = h.match(/facetsTotal\s*=\s*'(\d+)'/);
    if (!m) { const e = new Error("Queens search page answered without a result count (not the catalog page)"); e.permanent = /<html/i.test(h) && !/search-results-wrapper/.test(h); throw e; }
    // with no matching record the page shows the whole catalog's total (1.3 million): the format must be named in it
    if (!new RegExp(`FORMAT_facet[\\\\"]*:\\{[\\\\"]*${fmt}[\\\\"]*:`).test(h)) continue;
    const n = +m[1];
    if (n) out.push({ key: fmt === "MOVIE" ? "dm" : f, f, fmt, pages: Math.ceil(n / PAGE), count: n });
  }
  return out;
}

// ---- cards
const ENT = { quot: '"', amp: "&", apos: "'", lt: "<", gt: ">", nbsp: " " };
const unhtml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e.toLowerCase()] ?? all));
const unjs = (s) => s.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (_, e) => e.length === 5 ? String.fromCharCode(parseInt(e.slice(1), 16)) : e === "n" ? "\n" : e === "t" ? "\t" : e);
export function cards(html) {
  const out = [];
  for (const m of html.matchAll(/arrJsonData_chamo\['(\d+)'\]\s*=\s*'((?:[^'\\]|\\[\s\S])*)';/g)) {
    try { out.push(JSON.parse(unhtml(unjs(m[2])))); } catch { /* one broken card does not stop the page */ }
  }
  const code = {};
  for (const m of html.matchAll(/_getImagesSyndetics\(\s*'(\d+)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'\s*\)/g)) code[m[1]] = { id: m[2], type: m[3] };
  for (const c of out) c._code = code[c.id] || null;
  return out;
}

const tidy = (s) => String(s || "").replace(/\s+/g, " ").trim().replace(/^[\s.:;=,/]+|[\s.:;=,/]+$/g, "").trim();
const PLAT = [[/switch ?2/i, "Switch 2"], [/switch/i, "Switch"], [/\bps ?5\b|playstation ?5/i, "PS5"], [/\bps ?4\b|playstation ?4/i, "PS4"],
  [/\bps ?3\b|playstation ?3/i, "PS3"], [/\bps ?2\b|playstation ?2/i, "PS2"], [/xbox series|\bxsx\b/i, "Xbox Series X"], [/xbox one|\bxone\b/i, "Xbox One"],
  [/x ?360|xbox 360/i, "Xbox 360"], [/wii ?u/i, "Wii U"], [/\bwii\b/i, "Wii"], [/3ds/i, "3DS"], [/\bds\b/i, "DS"]];
// "Star wars Jedi [video game Xbox One] : Fallen order" -> f g, title "Star wars Jedi", sub "Fallen order", plat "Xbox One"
export function parseTitle(raw, fallbackF) {
  const s = String(raw || "");
  const br = s.match(/\[([^\]]*)\]/);
  let f = fallbackF, plat = "", head, tail;
  if (br) {
    const tag = br[1].toLowerCase();
    if (/vcd|vhs|videocassette|cd-rom|sound ?recording|audio|book|kit/.test(tag) && !/video ?game/.test(tag)) return null;
    if (/video ?game/.test(tag)) { f = "g"; for (const [re, p] of PLAT) if (re.test(tag)) { plat = p; break; } }
    else if (/blu-?\s?ray|4k|uhd|ultra hd/.test(tag)) f = "b";
    else if (/dvd/.test(tag)) f = "d";
    head = s.slice(0, br.index); tail = s.slice(br.index + br[0].length).replace(/\[[^\]]*\]/g, "");
  } else {
    const i = s.indexOf(" : ");
    head = i > 0 ? s.slice(0, i) : s; tail = i > 0 ? s.slice(i + 3) : "";
  }
  let title = head, par = "";
  const j = head.indexOf(" / ");   // " 蓝蝶之谜 / Lan die zhi mi [DVD]": the romanized parallel title goes to the sub
  if (j > 0) { title = head.slice(0, j); par = head.slice(j + 3); }
  const k = title.search(/\.\s+(?:the complete|complete|season|series|volume|vol\.|part|disc|chapter)\b/i);   // "Heat guy J. The complete series"
  if (k > 0) { par = [title.slice(k + 1), par].filter(Boolean).join(" "); title = title.slice(0, k); }
  title = tidy(title); const sub = tidy([tidy(par), tidy(tail)].filter(Boolean).join(" "));
  return title ? { f, title, sub, plat } : null;
}
function isbn10(raw) {
  const s = String(raw || "").replace(/-/g, "");
  if (/^\d{9}[\dX]$/i.test(s)) return s.toUpperCase();
  if (/^97[89]\d{10}$/.test(s)) { const b = s.slice(3, 12); let t = 0; for (let i = 0; i < 9; i++) t += (10 - i) * +b[i]; const c = (11 - (t % 11)) % 11; return b + (c === 10 ? "X" : c); }
  return "";
}
const yearOf = (v) => { const m = String(v || "").match(/\b(1[89]\d\d|20\d\d)\b/); return m ? +m[1] : 0; };

export function toRow(c, taskF) {
  if (!c?.id) return null;
  const call = String(c.callNumber || ""), type = String(c.formatType || "");
  if (/\b(vcd|vhs|cd-rom)\b/i.test(call)) return null;
  const t = parseTitle(c.title, taskF);
  if (!t) return null;
  // no [DVD]/[Blu-ray]/[video game] tag in the title: keep it only if its type or call number names a disc
  if (!/\[[^\]]*\]/.test(c.title) && !/dvd|blu-?ray|video ?game/i.test(type + " " + call)) return null;
  if (t.f === "g" && !/video ?game/i.test(type + " " + call + " " + c.title)) return null;   // CD-ROM software under VIDEO_GAME
  const i10 = isbn10(c._code?.type === "isbn" ? c._code.id : c.ebsco_type === "isbn" ? c.ebsco_code : "");
  const lang = String(c.language || "");
  return { id: String(c.id), title: t.title, sub: t.sub, f: t.f, disc: yearOf(c.publicationData?.date) || yearOf(c.publicationData?.publication),
    cover: i10 ? `https://images-na.ssl-images-amazon.com/images/P/${i10}.01.MZZZZZZZ.jpg` : "", avail: 0, holds: 0,
    subj: lang && !/^(english|no linguistic content|undetermined|multiple languages)$/i.test(lang) ? "foreign films" : "", plat: t.plat };
}

export async function page(lib, task, n, ctx) {
  const p = n - 1;   // pageParam 0 = cards 1-12
  const h = await get(ctx, `${ORIGIN}/search/call?${q(task.fmt, `&pageParam=${p}&solrsort=${encodeURIComponent(SORT)}`)}`);
  // pageParam 1 on: a fragment <div class="test">... that says how many cards it holds; pageParam 0: the whole page
  const m = h.match(new RegExp(`prTotalNum${p}"\\s+value="(\\d+)"`));
  if (!m && !/<div class="test">|id="search-results-wrapper"/.test(h)) throw new Error("Queens search answered without its result list");
  const list = cards(h);
  if (m && list.length < +m[1]) ctx.log(`  queens ${task.fmt} page ${n}: ${list.length} of ${m[1]} cards read`);
  if (n < task.pages && list.length < PAGE) ctx.log(`  queens ${task.fmt} page ${n} of ${task.pages}: only ${list.length} cards`);
  return list.map(c => toRow(c, task.f)).filter(Boolean);
}
