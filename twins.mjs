// Libraries of a consortium often open the same shared catalog through their own address (Ohio: 36 profiles, the same
// 110,700 titles with the same shelf status). Reading each one was most of what we asked those servers (12.19.26: 61% of
// all Enterprise pages, 35% of all Polaris pages). twins.json lists such groups; one member is read and fills the others.
//   node twins.mjs <folder with <id>.json.gz copies> [twins.json]   finds the groups again from published copies
//
// Two copies are twins only when they list the same titles AND say the same about the shelf. Many catalogs show every
// library the same titles but each its own branch's shelf status (most Polaris scopes): those are never twins.
// Every member is still read through its own address once in OWN_DAYS; one that turns out different leaves the group.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { pathToFileURL } from "node:url";

export const OWN_DAYS = 30;
// ids: share of titles in both; shelf: agreement about "on the shelf" beyond what chance gives (Cohen's kappa), because
// two unrelated shelves with 97% of their titles in would agree 94% of the time. Copies are days apart, so never 1.
export function compare(a, b) {
  const A = new Map(a.map(r => [r[0], r[6] ? 1 : 0]));
  let both = 0, agree = 0, onA = 0, onB = 0;
  for (const r of b) { const x = A.get(r[0]); if (x === undefined) continue; const y = r[6] ? 1 : 0; both++; onA += x; onB += y; if (x === y) agree++; }
  // neither copy has any shelf status: whether they'd agree can't be known, so they are not called twins
  if (!both) return { ids: 0, shelf: 0, gap: 1 };
  const pa = onA / both, pb = onB / both, chance = pa * pb + (1 - pa) * (1 - pb), po = agree / both;
  return { ids: both / Math.max(a.length, b.length), shelf: !onA && !onB ? 0 : chance > 0.9999 ? 0 : (po - chance) / (1 - chance), gap: Math.abs(pa - pb) };
}
export const isTwin = c => c.ids >= 0.985 && c.shelf >= 0.6 && c.gap <= 0.03;
// the monthly check of a member that has been filled by another: the two copies can be a week or two apart
export const stillTwin = c => c.ids >= 0.95 && c.shelf >= 0.3 && c.gap <= 0.08;

// who is read for whom: -> Map(member -> the member that is read). The first healthy member of a group is read.
export function leaders(groups, { index, broken = () => false }) {
  const out = new Map();
  for (const g of groups) {
    const on = g.filter(id => index[id] && !index[id].solo), lead = on.find(id => !broken(id));
    if (lead) for (const id of on) if (id !== lead) out.set(id, lead);
  }
  return out;
}
// which copies are worth comparing: profiles at one address, or Vega libraries of one consortium. Vega gives every member its
// own address (ell-nls.na.iiivega.com, itl-nls.na.iiivega.com), so until 12.21.26 none of its 455 copies was ever compared.
export const familyOf = id => id.split("_")[0].replace(/^vega\.[^.]+-([^.-]+\.[a-z0-9]+\.iiivega\.com)$/, "vega.$1");
export function findTwins(ids, read) {
  const hosts = new Map();
  for (const id of ids) if (id.includes(".")) { const h = familyOf(id); hosts.set(h, [...(hosts.get(h) || []), id]); }
  const groups = [];
  for (const list of hosts.values()) {
    if (list.length < 2) continue;
    let left = list.map(id => ({ id, rows: read(id) })).filter(x => x.rows?.length >= 300).sort((a, b) => b.rows.length - a.rows.length);
    while (left.length > 1) {
      const lead = left.shift(), same = left.filter(x => isTwin(compare(lead.rows, x.rows)));
      // the one that's read should be one that shows hold counts, if any does (Worthington, 12.22.26)
      const holds = x => x.rows.some(r => r[7] > 0), all = [lead, ...same], first = all.find(holds) || lead;
      if (same.length) { groups.push([first.id, ...all.filter(x => x !== first).map(x => x.id)]); left = left.filter(x => !same.includes(x)); }
    }
  }
  return groups.sort((a, b) => b.length - a.length || (a[0] < b[0] ? -1 : 1));
}
// the same library or catalog under two unrelated addresses (an old one, an Encore next to its classic catalog): findTwins
// compares inside one address only, so these are kept by hand in twins-hand.json and join the groups found
export function withHand(groups, hand) {
  const out = groups.map(g => [...g]);
  for (const h of hand) {
    const hit = out.filter(g => g.some(id => h.includes(id))), all = [...new Set([...hit.flat(), ...h])];
    for (const g of hit) out.splice(out.indexOf(g), 1);
    out.push(all);
  }
  return out;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2], to = process.argv[3] || "twins.json";
  const ext = fs.readdirSync(dir).some(f => f.endsWith(".json.gz")) ? ".json.gz" : ".gz";
  const ids = fs.readdirSync(dir).filter(f => f.endsWith(ext)).map(f => f.slice(0, -ext.length));
  const found = findTwins(ids, id => { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, id + ext)))).rows; } catch { return null; } });
  const groups = withHand(found, JSON.parse(fs.readFileSync(new URL("./twins-hand.json", import.meta.url), "utf8")));
  fs.writeFileSync(to, "[\n" + groups.map(g => " " + JSON.stringify(g)).join(",\n") + "\n]\n");
  console.log(`${groups.length} groups, ${groups.reduce((n, g) => n + g.length - 1, 0)} libraries filled by a neighbour's copy`);
}
