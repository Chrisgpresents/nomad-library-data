// Brooklyn Public Library (discover.bklynlibrary.org), BPL's own catalog site. The page is a React app over a Solr
// index; it reads that index through an open select proxy, GET /api/select/v2.php?<solr params>, which answers JSON.
// This reader asks the same proxy: DVDs are ts_material_type "DVD", sorted by id, 10,000 records a request (measured
// 12.2.26: 10,000 honoured, 0.5 s, 3.2 MB with the fields below). No 10,000 cap: start=25000 answers like start=0.
// Availability (bs_available) and holds (is_holds) come in the list. BPL files every Blu-ray under DVD and its records
// carry a "Blu-ray discs" genre heading copied onto plain DVDs, so a disc is a Blu-ray only when its physical
// description (MARC 300/338/340/347/538) or its title/edition (245/250) says so; the few candidates are read in one
// request with their MARC fields (task "b"). Video games: BPL has none today (no "Video Game" material type); a
// task appears by itself if one is added.
export const system = "bklyn";
const ORIGIN = "https://discover.bklynlibrary.org";
const API = ORIGIN + "/api/select/v2.php";
const PAGE = 10000;
const FL = "id,ts_title,ts_primary_title,ts_language,is_publish_year,tm_isbn,tm_subjects,bs_available,is_holds";
const BASE = ["ss_type:catalog", "bs_suppressed:false", "is_copies_non_suppressed:[1 TO *]"];
const BLU_Q = 'blu-ray OR bluray OR "blu ray" OR 4k OR uhd OR "ultra hd"';
const TYPE = { d: 'ts_material_type:"DVD"', g: 'ts_material_type:"video game"' };

export function libFromUrl(url) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(String(url).trim()) ? String(url).trim() : "https://" + String(url).trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!/(^|\.)(bklynlibrary\.org|brooklynpubliclibrary\.org)$/.test(host)) return null;
  return { id: "bklyn.discover.bklynlibrary.org", host: "discover.bklynlibrary.org", base: ORIGIN };
}

export function recordTemplate() { return ORIGIN + "/item?b={id}"; }
export async function libraryName() { return "Brooklyn Public Library"; }

async function select(ctx, params) {
  const q = new URLSearchParams();
  for (const [k, v] of params) q.append(k, v);
  const res = await ctx.fetch(API + "?" + q, { headers: { accept: "application/json" } });
  if (!/json/i.test(res.headers.get("content-type") || "") && res.headers.get("content-type")) {
    const e = new Error("BPL catalog did not answer JSON"); e.permanent = true; throw e;
  }
  const d = await res.json();
  if (!d?.response || !Array.isArray(d.response.docs)) throw new Error("BPL catalog answered without a result list" + (d?.error ? ": " + String(d.error).slice(0, 60) : ""));
  return d.response;
}
const fq = (extra) => [...BASE, ...extra].map(v => ["fq", v]);
const params = { d: () => fq([TYPE.d]), g: () => fq([TYPE.g]), b: () => [...fq([TYPE.d]), ["q", BLU_Q]] };

export async function plan(lib, ctx) {
  const out = [];
  const b = (await select(ctx, [...params.b(), ["rows", "0"]])).numFound;
  // count 0: the candidates are only the records that mention Blu-ray; most turn out to be plain DVDs
  if (b) out.push({ key: "b", f: "b", pages: Math.ceil(b / 1000), count: 0, candidates: b });
  const d = (await select(ctx, [...params.d(), ["rows", "0"]])).numFound;
  if (d) out.push({ key: "d", f: "d", pages: Math.ceil(d / PAGE), count: d });
  const g = (await select(ctx, [...params.g(), ["rows", "0"]])).numFound;
  if (g) out.push({ key: "g", f: "g", pages: Math.ceil(g / PAGE), count: g });
  return out;
}

// ---- rows
const PHYS = new Set(["245", "250", "300", "338", "340", "347", "538"]);
const BLU = /blu-?\s?ray|\b4k\b|\buhd\b|ultra hd/i;
export const isBluRay = (varfields) => (varfields || []).some(v => PHYS.has(String(v).slice(0, 3)) && BLU.test(v));
const tidy = (s) => String(s || "").replace(/\s*\((?:dvd|blu-?ray|video ?game)\)/gi, "").replace(/\[[^\]]*\]/g, "")
  .replace(/\s+/g, " ").trim().replace(/^[\s.:;=,/-]+|[\s.:;=,/]+$/g, "").trim();
export function splitTitle(full, primary) {
  full = String(full || ""); primary = String(primary || "");
  let rest = "";
  if (primary && full.startsWith(primary)) rest = full.slice(primary.length);
  rest = rest.replace(/\s\/\s.*$/, "");   // " / Hanna-Barbera presents ... directed by" (statement of responsibility)
  let title = tidy((primary || full).replace(/\s\/\s.*$/, "")) || tidy(full), sub = tidy(rest);
  const vd = title.match(/^(.*?)\s+vol\/disc\s+(\S+)$/i);   // older item-level records: "Rebecca  vol/disc 4 (DVD)"
  if (vd) { title = vd[1].replace(/[\s,.:;-]+$/, ""); sub = ["Disc " + vd[2], sub].filter(Boolean).join(" "); }
  return { title, sub };
}
function isbn10(raw) {
  const s = String(raw || "").replace(/-/g, "").split(/\s/)[0];
  if (/^\d{9}[\dX]$/i.test(s)) return s.toUpperCase();
  if (/^97[89]\d{10}$/.test(s)) { const b = s.slice(3, 12); let t = 0; for (let i = 0; i < 9; i++) t += (10 - i) * +b[i]; const c = (11 - (t % 11)) % 11; return b + (c === 10 ? "X" : c); }
  return "";
}
const PLAT = [[/switch 2/i, "Switch 2"], [/switch/i, "Switch"], [/playstation ?5|\bps5\b/i, "PS5"], [/playstation ?4|\bps4\b/i, "PS4"],
  [/xbox series/i, "Xbox Series X"], [/xbox one/i, "Xbox One"], [/xbox 360/i, "Xbox 360"], [/\bwii u\b/i, "Wii U"], [/\bwii\b/i, "Wii"], [/\b3ds\b/i, "3DS"]];

function row(doc, f) {
  const { title, sub } = splitTitle(doc.ts_title, doc.ts_primary_title);
  const i10 = (doc.tm_isbn || []).map(isbn10).find(Boolean) || "";
  const lang = String(doc.ts_language || "");
  const subj = [lang && !/^(english|no linguistic content|undetermined|multiple languages)$/i.test(lang) ? "foreign films" : "",
    ...(doc.tm_subjects || [])].filter(Boolean).join(" | ");
  let plat = "";
  if (f === "g") for (const [re, p] of PLAT) if (re.test(doc.ts_title || "")) { plat = p; break; }
  return { id: String(doc.id), title, sub, f, disc: +doc.is_publish_year || 0,
    cover: i10 ? `https://images-na.ssl-images-amazon.com/images/P/${i10}.01.MZZZZZZZ.jpg` : "",
    avail: doc.bs_available === true ? 1 : 0, holds: +doc.is_holds || 0, subj, plat };
}

export async function page(lib, task, n, ctx) {
  const f = task.f;
  if (f === "b") {   // candidates only: keep the real Blu-rays; the DVD task (read after this one) brings the rest
    const r = await select(ctx, [...params.b(), ["rows", "1000"], ["start", String((n - 1) * 1000)], ["sort", "id asc"], ["fl", FL + ",zm_bib_varfields"]]);
    return r.docs.filter(d => d.id && isBluRay(d.zm_bib_varfields)).map(d => row(d, "b")).filter(x => x.title);
  }
  const r = await select(ctx, [...params[f](), ["rows", String(PAGE)], ["start", String((n - 1) * PAGE)], ["sort", "id asc"], ["fl", FL]]);
  return r.docs.filter(d => d.id).map(d => row(d, f)).filter(x => x.title);
}
