# Evergreen reader (`evergreen.mjs`)

Feasibility: YES. KCLS, NC Cardinal, Bridgeport (Bibliomation), PINES and Evergreen Indiana work through the public
OpenSRF gateway: no key, no login, no browser. A full copy costs about 1 request per 200 titles, where the draft's
OpenSearch route cost 1 per 25. C/W MARS sits behind a Cloudflare wall. The reader stops on it cleanly.
Test with `node readers/try-evergreen.mjs <url> [x]` (x also fetches a middle page and the last page of each format)
and `node --test test/evergreen.mjs` (canned answers, no network).

## Route chosen
1. **Ids**: `GET {base}/osrf-gateway-v1?service=open-ils.search&method=open-ils.search.biblio.multiclass.query&param={"limit":25000,"offset":0}&param="<query>"&param=1`.
   The query is `videodisc search_format(blu-ray,four-k-blu-ray) [between(Y1,Y2)] [site(SHORTNAME)] check_limit(25000)`.
   This returns every id of the search in one JSON answer.
2. **Availability**: the same query with `#available` returns the ids that have a copy on a shelf in the scope. That is
   one extra search per slice, not one per title.
3. **Records**: `?service=open-ils.supercat&method=open-ils.supercat.record.object.retrieve&param=[id,id,...]` returns
   the full MARCXML of 200 records in one call (~1.8 MB, 1 to 10 s).
- A page is 200 ids taken from the slice's id list **in record-number order**, so a page is the same whatever order
  pages are fetched in. The last page of a slice also takes any records added since plan(). The id list and the
  #available list are kept in memory per process, so after the first page of a slice each page costs 1 request.
  Evergreen also caches the search on its side (a repeat costs 0.15 s).
- **Fallback**: when the gateway answers 404, 403 or something that isn't JSON (and it isn't a wall), the reader falls
  back to the draft's route: `/opac/extras/opensearch/1.1/{SHORTNAME|-}/html-full/keyword?searchTerms=<filter> <anchor>&count=25&startIndex=N`.
  This gives 25 titles a page, with title, subjects, "Available copies" and cover, but no year. It has no slicing, so
  it stops at the catalog's result limit.

## Why: routes measured (12.2.26, 1 request per second)
| Route | What it honours | Measured |
|---|---|---|
| OpenSearch html-full / mods3 / atom-full | `count` capped at 25 (count=200 → 25) | NC Cardinal: first page 72 s (over the copier's 60 s timeout), next page 10 s. KCLS mods3: 17 s, then 0.9 s. About 0.4 s of server time per record (holdings rendering). NC Cardinal DVD = 3,788 requests. |
| Gateway multiclass.query, default | `limit` any size, but results come in "superpages" of 600 (KCLS) or 1,000 (NC Cardinal); each uncached superpage is a new database run | 17 to 55 s per superpage. Offset 50,000 at NC Cardinal timed out twice (the gateway's own 60 s timeout answers HTTP 200 with `"payload":[]`). |
| Gateway + `check_limit(N)` in the query | one superpage of N: the whole list in one call | Bridgeport DVD 57,585 ids: 12.8 s, 1.2 MB. NC Cardinal DVD 87,678 ids: 47 s, 1.9 MB. Any offset after that: 0.15 s (cached). |
| `core_limit` (the catalog's result cap) | **cannot be raised**: `core_limit(100000)` in the query is ignored | KCLS 6,000, PINES and Indiana 10,000, NC Cardinal and Bibliomation 100,000. A search over the cap reports exactly the cap. |
| Keyword anchor | a search with only filters scans the whole database | NC Cardinal 50 to 58 s without, 10 to 22 s with `videodisc`. Bridgeport 20 s → 3.5 s. KCLS 16 s → 9.5 s. |
| `open-ils.search.biblio.record.mods_slim.retrieve` [ids] | batch OK | 250 records in 4.7 s, 175 KB. But it merges title and part ("Mission: impossible Ghost protocol"), and has no UPC and no 007. Not used. |
| `open-ils.supercat.record.object.retrieve` [ids] | batch OK | 250 records in 10.3 s, 2.2 MB (NC Cardinal). 100 records in 1.8 s (KCLS). Full MARC. **Used.** |
| `open-ils.search.biblio.record_entry.slim.retrieve` | batch | No MARC in the answer. Useless. |
| copy_count, unAPI, `/opac/extras/supercat/retrieve/...` | one record per request | Rejected: one request per title. |
| `#available` modifier | works with site() | Bibliomation Blu-ray: 5,351 of 5,448 available. |

## Slicing (plan)
A format with fewer than 20,000 hits that stays under `core_limit` (every hit checked: `global_summary.total < core_limit`
and `checked >= total`) is one slice and one search. Bigger formats are cut by publication year (`between(Y1,Y2)`,
date1 of the 008). The cut adds the old range `[1,1889]`, the future `[next year+1, 9999]` and an **undated slice**
`-between(1,9999)`, then halves ranges until each fits. The slices add up exactly: at NC Cardinal,
`between(1,2014)` 2,698 + `between(2015,9999)` 4,008 + `-between(1,9999)` 230 = 6,936, the whole Blu-ray search.
Note that `before()`/`after()` overlap; use `between()`. A single year over the cap would be logged as partial. None was.
Plan costs 18 to 52 requests (2 to 10 minutes), because every search costs 3 to 36 s whatever its size.

## Formats
The reader reads the catalog's own format menu on `/eg/opac/home` (falling back to `/eg/opac/advanced`), from any
`<select name="fi:…">`. `search_format` wins when there are several.
- Label `Blu-ray`, `4k Blu-ray`, `Blu-Ray/DVD Combo Pack` → b; `DVD` → d; `… video games` → g.
- Skipped: E-video, Download/Streaming, VHS, "All Videos", "Films", audio/book/music.
- Codes for one format go in one search: `search_format(four-k-blu-ray,blu-ray)` (comma = OR, measured).
- KCLS uses its own `mattype` filter: `8` Blu-ray and `h8` combo → b, `h` DVD. KCLS has no games format
  (`mattype(m)` Software = 0 records).
- No menu found: the stock codes `search_format(blu-ray)`, `(dvd)`, `(software)`.
- Anchor words: b and d use `videodisc`. Coverage: Bridgeport DVD 57,585 of 57,586, NC Cardinal 87,678 of 87,704,
  KCLS 2025-26 1,345 of 1,345, NC Cardinal Blu-ray 6,936 of 6,936.
- Games use `(computer || game || games)`. Bridgeport software 1,235 of 1,295. The 60 it misses are laptops, CD-ROMs
  and 1 brief game record.
- Per row, from the MARC:
  - A record in the DVD search whose 007/04 is `s` or `t`, or whose 245/250/300/538 says Blu-ray/4K/UHD, becomes b.
    Indiana: 21 of 200 on a middle page.
  - In g, only records whose 245/250/300/338/538/650/655/753 say video game / Nintendo / Xbox / PlayStation / Switch /
    Wii… are kept. "Software and video games" also holds CD-ROMs, laptops and tablets: NC Cardinal page 1 kept 74 of 200.
  - The g `count` is therefore the whole software search, not the games.
- Combo packs are in both the Blu-ray and the DVD search (Bridgeport `dvd,blu-ray` = 61,484 vs 57,585 + 5,448).
  Blu-ray is planned first and the copier keeps the first row per id.

## Rows
- **id**: bib record number (MARC 901 $c), stable.
- **Record link**: `{base}/eg/opac/record/{id}`, plus `?locg=N` when scoped.
- **title/sub**: from 245. title = $a, sub = $b $n $p. "[videorecording]", the " / …" statement and a trailing
  "(DVD)" / "(BLU-RAY)" (KCLS on-order brief records) are dropped. " : " inside $a splits when there is no $b.
  Example: "Mission: impossible" / "Ghost protocol".
- **disc**: first year of 264 _1 $c or 260 $c, else 008 date1. Values above next year or below 1890 → 0.
- **cover**: `{base}/opac/extras/ac/jacket/medium/r/{id}` when the record has an 020 or 024. The catalog's own
  cover proxy answered 200 jpeg at KCLS and Bridgeport, 404 when it has none.
- **avail**: from the #available list.
- **subj**: 650/651/655 $a, up to 12. **plat**: from 753/538/245/250/500 for games. **holds**: 0 (not given).

## Scope (one library of a consortium) and the id rule
`id = "evergreen." + host.toLowerCase() without a leading "www." + ("_" + scope if any)`.
- The scope is the first of `locg`, `org`, `context_org` (query parameters) or the OpenSearch path org that is set:
  - digits, optionally `:location-group` → the number (`locg=309:12` → `_309`);
  - `1` = the consortium root → no scope;
  - otherwise an org shortname, lowercased (`org=ALEXANDER` → `_alexander`).
- Examples:
  - `https://evgcatalog.kcls.org/eg/opac/record/535851` → `evergreen.evgcatalog.kcls.org`
  - `https://evgcatalog.kcls.org/eg/opac/results?query=dune&locg=1492` → `evergreen.evgcatalog.kcls.org_1492`
- How the scope is used:
  - The number is resolved to its shortname with `open-ils.actor.org_tree.retrieve` (public).
  - The aou field order is read from `/reports/fm_IDL.xml?class=aou`, because KCLS's older schema has no
    shipping_hub_ou, so shortname moves from field 10 to 9.
  - Every search then gets `site(SHORTNAME)`, which covers the org and its branches.
  - `org_unit` in the search arguments did NOT scope (NC Cardinal count unchanged), and `site(309)` timed out. Use
    shortnames.
- KCLS Bellevue (`locg=1492`, shortname BE): Blu-ray 225, DVD 9,470.
- libraryName: the scoped org's name, else the root's ("KCLS", "NC Cardinal", "Bibliomation", "PINES",
  "Evergreen Indiana").

## Quirks
- **User-Agent**: never send a browser one. With "Mozilla/5.0 …" NC Cardinal's gateway answers an Anubis page
  ("Making sure you're not a bot!"). The copier's own `NomadLibrary/1.0 (+…)` goes straight through on every host
  tested. The draft sent Mozilla.
- **Walls**: an Anubis page (HTTP 200 HTML), or a 403 whose body says Cloudflare, throws a permanent "bot wall" error
  after 1 to 2 requests.
- **Gateway timeout** = HTTP 200 `{"payload":[],"status":200}` after ~60 s. The reader asks once more, then fails the
  page; the copier retries it.
- **Request times**: slowest request seen 36 s (PINES), usually 1 to 25 s. NC Cardinal was the slowest server
  (filter-only searches 50 to 58 s). The anchor is what keeps it under the copier's 60 s timeout.
- **Undated records**: NC Cardinal has 7,904 DVD records without a date1 (a whole slice, disc = 0 for most).
- The order of ids within a search is not stable across recomputation (relevance ties). Hence the local id sort.
- **Branch subdomains**: unlike the draft, the reader no longer guesses scope from a branch subdomain
  (`x.nccardinal.org`). The host is the id.

## Measured (12.2.26; 1 request/s; plan plus pages first/middle/last per format)
| Library | Blu-ray | DVD | games (software search) | slices | plan | full copy | avg / max s per request | covers / avail / year |
|---|---|---|---|---|---|---|---|---|
| evgcatalog.kcls.org (KCLS) | 610 | 26,665 | none | 11 | 29 req, 197 s | ~193 requests | 5.3 / 9.8 | yes / yes / yes |
| KCLS Bellevue (`locg=1492`) | 225 | 9,470 | none | 6 | 18 req, 180 s | ~84 | not logged (page 1: 18 s for 3 requests) | yes / yes / yes |
| nccardinal.org | 7,020 | 87,678 | 2,885 | 13 | 26 req, 357 s | ~547 (draft: ~3,788) | 10.1 / 26.7 | yes / yes / yes |
| bridgeport.biblio.org (Bibliomation) | 5,448 | 57,586 | 1,235 | 11 | 24 req, 131 s | ~374 (draft: ~2,567) | 4.3 / 10 | yes / yes / yes |
| gapines.org (PINES) | 8,512 | 89,462 | 3,815 | 19 | 39 req, 622 s | ~597 | 11.9 / 36.3 | yes / yes / yes |
| evergreen.lib.in.us (Evergreen Indiana) | 11,571 | 103,225 | 8,637 | 24 | 52 req, 549 s | ~732 | 8.7 / 34.0 | yes / yes / yes |
| catalog.cwmars.org (C/W MARS) | wall | | | | | | | 403 "Attention Required! \| Cloudflare" on /eg/opac and /osrf-gateway-v1 |
| evergreen.noblenet.org (NOBLE) | n/a | | | | | | | 302 → catalog.noblenet.org, whose /osrf-gateway-v1 is a 404 "Page Not Found \| NOBLE": not Evergreen any more |
| search.prairiecat.info | n/a | | | | | | | DNS does not resolve |

Full copy = plan + pages + 2 searches per slice. Counts are search hits: games are the whole software search (rows
are only games), and combo packs are counted in both b and d.
Covers: 32 to 100% of rows carry a jacket URL per page (NC Cardinal DVD pages 64 to 74 of 200: older records lack a UPC/ISBN; Blu-ray and games 85 to 100%). Availability is consortium-wide unless
the link names one library.
