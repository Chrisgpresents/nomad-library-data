// Atriuum (Book Systems) reader: the OPAC at https://<library>.booksys.net/opac/<code>/ is a Dart web app that reads
// a public JSON API at /api/v3/<code>/. No session, cookie, token or key: the app's own calls are plain GET/POST.
//   GET  /api/v3/<code>/item_types/material_types   the library's material types (codes differ per library)
//   POST /api/v3/<code>/searches                     {criteria: [], material_types: [...], offset, limit, sort_by}
//        an empty criteria list with a material type limit lists every title of those types; 1,000 per request.
//   GET  /api/v3/<code>/library_name                 {"library_name": "Lincoln Parish Library"}
// One host can serve several separate libraries (narls.booksys.net: 5, sumnercountypl.booksys.net: 5), each with its
// own database and material types under its own /opac/<code>/: a link that names the code keeps it in the id.
export const system = "atriuum";
const PAGE = 1000;   // measured 12.2.26 on mylpl: 200 / 1,000 / 5,000 all honoured; 1,000 = ~9 s and ~2.8 MB

export function libFromUrl(url) {
  let u;
  try { u = new URL(String(url).trim()); } catch { try { u = new URL("https://" + String(url).trim()); } catch { return null; } }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) return null;
  const host = u.hostname.toLowerCase();
  if (host === "booksys.net" || host === "www.booksys.net") return null;
  // /opac/<code>/..., /libs/<code>/LogOn.html (staff), /api/v3/<code>/... ; a bare host means "the host's only library"
  const m = u.pathname.match(/^\/(?:opac|libs)\/([A-Za-z0-9_-]+)(?:\/|$)/) || u.pathname.match(/^\/api\/v\d+\/([A-Za-z0-9_-]+)(?:\/|$)/);
  const code = m ? m[1].toLowerCase() : "";
  return { id: ("atriuum." + host + (code ? "_" + code : "")).replace(/[^a-z0-9._-]/g, "-"), host, base: "https://" + host };
}

const perm = (msg) => Object.assign(new Error(msg), { permanent: true });

// ---- which library on the host (the code in /opac/<code>/)
const CODES = new Map();
async function codeOf(lib, ctx) {
  const named = lib.id.split("_").slice(1).join("_");
  if (named) return named;
  if (CODES.has(lib.id)) return CODES.get(lib.id);
  // the host root is a "Select A Library" table: one row per library, each linking /opac/<code>/index.html
  const res = await ctx.fetch(lib.base + "/", { headers: { accept: "text/html" } });
  const html = await res.text();
  const codes = [...new Set([...html.matchAll(/href="(?:https?:\/\/[^"/]+)?\/opac\/([A-Za-z0-9_-]+)\//gi)].map((x) => x[1].toLowerCase()))];
  const fromUrl = (String(res.url || "").match(/\/opac\/([A-Za-z0-9_-]+)\//) || [])[1];
  if (!codes.length && fromUrl) codes.push(fromUrl.toLowerCase());
  if (!codes.length) throw perm(`no Atriuum catalog listed at ${lib.host}`);
  if (codes.length > 1) throw perm(`${lib.host} serves ${codes.length} libraries: use the link of one (${codes.map((c) => "/opac/" + c + "/").join(", ")})`);
  CODES.set(lib.id, codes[0]);
  return codes[0];
}
export function recordTemplate(lib) {
  const code = lib.id.split("_").slice(1).join("_") || CODES.get(lib.id) || "";
  return lib.base + "/opac/" + code + "/#/details/{id}";
}

async function api(lib, code, path, ctx, body) {
  const init = body ? { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) }
    : { headers: { accept: "application/json" } };
  const res = await ctx.fetch(lib.base + "/api/v3/" + code + "/" + path, init);
  if (res.status === 404) throw perm(`no Atriuum library "${code}" at ${lib.host}`);
  if (res.status >= 400) throw new Error("HTTP " + res.status + " " + path);
  const txt = await res.text();
  try { return JSON.parse(txt); } catch { throw new Error(`atriuum ${path}: not JSON (${txt.length} bytes)`); }
}

export async function libraryName(lib, ctx) {
  const d = await api(lib, await codeOf(lib, ctx), "library_name", ctx);
  return String(d?.library_name || "").trim();
}

// ---- formats: the library's own material types, by name. The "type" field (Book/eBook) is unreliable (Blount files
// its Blu-ray type as eBook, Brookline its DVD type), so it is not used.
export function kindOf(name) {
  const s = String(name || "").toLowerCase();
  if (/vhs|cassette|audio|book|\bcd\b|cd-?rom|music|playaway|\bvox\b|board|card|kit|equipment|device|hotspot|laptop|launchpad|realia|software|computer|e-?video|stream|digital|player|console only|micro(film|form|fiche)/.test(s)) return "";
  if (/video ?games?|\bgames?\b|switch|x-?box|playstation|\bps ?\d|\bwii\b|nintendo/.test(s)) return "g";
  if (/blu-? ?ray|\b4k\b|\buhd\b/.test(s)) return "b";
  if (/dvd|video|movie|film|motion picture/.test(s)) return "d";
  return "";
}
const sortedSearch = (types, offset, limit) => ({ criteria: [], offset, limit, sort_by: "title", sort_descend: false, material_types: types,
  age_groups: [], locations: [], sublocations: [], item_status: [], report_class_grouping: [], is_overdrive: false, is_hoopla: false,
  isBookList: false, isCarousel: false, uid: "nomad" + types.join("-") });

export async function plan(lib, ctx) {
  const code = await codeOf(lib, ctx);
  const mt = await api(lib, code, "item_types/material_types", ctx);
  const by = { b: [], d: [], g: [] }, names = {};
  for (const t of mt?.material_types || []) {
    const f = kindOf(t.value);
    names[t.code] = t.value;
    if (f) by[f].push(String(t.code));
    if (/dvd|blu|video|game|movie|film/i.test(t.value)) ctx.log(`  atriuum ${lib.host}/${code}: material type ${t.code} "${t.value}" -> ${f || "skipped"}`);
  }
  const out = [];
  for (const f of ["b", "d", "g"]) {   // Blu-ray first: the copier keeps the first row for an id
    if (!by[f].length) continue;
    const d = await api(lib, code, "searches", ctx, sortedSearch(by[f], 0, 1));
    const total = +d?.total || 0;
    if (total) out.push({ f, pages: Math.ceil(total / PAGE), count: total, code, mt: by[f], plat: Object.fromEntries(by[f].map((c) => [c, platOf(names[c])])) });
  }
  return out;
}

// ---- rows
const PLAT = [[/switch ?2/i, "Switch 2"], [/switch/i, "Switch"], [/playstation ?5|\bps ?5\b/i, "PS5"], [/playstation ?4|\bps ?4\b/i, "PS4"],
  [/playstation ?3|\bps ?3\b/i, "PS3"], [/x-?box series|series x/i, "Xbox Series X"], [/x-?box one/i, "Xbox One"], [/x-?box 360/i, "Xbox 360"],
  [/\bwii u\b/i, "Wii U"], [/\bwii\b/i, "Wii"], [/\b3ds\b/i, "3DS"], [/\bnintendo ds\b/i, "DS"]];
function platOf(s) { for (const [re, p] of PLAT) if (re.test(String(s || ""))) return p; return ""; }
// the API escapes each UTF-8 byte as its own \u00XX: "Addamsâ\u0080\u0099s" -> "Addams’s"
function fixText(s) {
  s = String(s || "");
  if (!/[Â-ô][\u0080-¿]/.test(s) || /[^\u0000-ÿ]/.test(s)) return s;
  const t = Buffer.from(s, "latin1").toString("utf8");
  return t.includes("�") ? s : t;
}
const tidy = (s) => fixText(s).replace(/\s*\[[^\]]*\]/g, "").replace(/\s+/g, " ").replace(/^[\s:;\/.,=]+|[\s:;\/.,=]+$/g, "").trim();
const BLU = /\bblu[- ]?ray\b|\b4k\b|\buhd\b/i;
const VHS = /videocassette|\bvhs\b|1\/2 in\b/i;

export function rowOf(b, task) {
  const basic = b?.basic || {};
  if (!basic.id || basic.origin && basic.origin !== "catalog") return null;
  const phys = String(b.aacr2_physical_description || ""), ext = String(b.extended_title || "");
  const shelf = (b.sublocations || []).map((x) => x.readable || x.value || "").join(" ");
  let f = task.f;
  if (f === "d" && VHS.test(phys) && !/videodisc|dvd|blu/i.test(phys)) return null;   // tapes filed under a "Video" or DVD type
  if (f === "d" && (BLU.test(ext) || BLU.test(phys))) f = "b";
  // a plain "Games" type can hold board games: those describe pieces/cards, never a disc or cartridge
  if (f === "g" && /\b(board|pieces|playing cards|game board|tiles|dice)\b/i.test(phys) && !/disc|cartridge|electronic|computer|digital/i.test(phys)) return null;
  // basic.title is title + subtitle without the part ("Andor."), extended_title has the part and a "/ director" tail
  // ("Andor. The complete first season / created by ..."): main title from the first, the rest of the second is sub.
  const full = String(basic.title || "").replace(/\s+/g, " ");
  const i = full.indexOf(" : ");
  const title = tidy(i > 0 ? full.slice(0, i) : full).replace(/\s*\((?:blu-?ray|dvd|4k|uhd)[^)]{0,20}\)$/i, "");
  let sub = i > 0 ? tidy(full.slice(i + 3)) : "";
  const e = fixText(ext).replace(/\s*\[[^\]]*\]/g, "").split(" / ")[0].replace(/\s+/g, " ").trim();
  if (title && e.toLowerCase().startsWith(title.toLowerCase())) { const rest = tidy(e.slice(title.length)); if (rest) sub = rest; }
  if (/^\(?(blu-? ?ray|dvd|4k|uhd)( ?(\+|\/|and|&) ?(blu-? ?ray|dvd|digital))*( (edition|combo|version))?\)?$/i.test(sub)) sub = "";   // "John Carter : Blu ray"
  if (!title) return null;
  const year = +((String(b.copyright_date || "") + " " + String(b.publication_date || "") + " " + String(b.aacr2_publisher || "")).match(/(?<!\d)(1[89]\d\d|20\d\d)(?!\d)/) || [])[1] || 0;
  const dj = basic.dust_jacket || {};
  const cover = !dj.is_generic && /^https?:\/\//.test(dj.medium || dj.large || "") ? String(dj.medium || dj.large).replace(/^(https:\/\/[^/:]+):443\//, "$1/") : "";
  const avail = (+b.availability?.available_copies || 0) > 0 ? 1 : 0;
  let plat = "";
  if (f === "g") plat = (task.plat || {})[basic.material_type?.code] || platOf(ext + " " + phys + " " + shelf + " " + (b.call_numbers || []).join(" "));
  return { id: String(basic.id), title, sub, f, disc: year, cover, avail, holds: 0, subj: "", plat };
}

export async function page(lib, task, n, ctx) {
  let t = task;
  if (!t.mt || !t.code) t = (await plan(lib, ctx)).find((x) => x.f === task.f);
  if (!t) return [];
  const d = await api(lib, t.code, "searches", ctx, sortedSearch(t.mt, (n - 1) * PAGE, PAGE));
  if (!Array.isArray(d?.bibs)) throw new Error("atriuum: no result list in answer");
  return d.bibs.map((b) => rowOf(b, t)).filter(Boolean);
}
