# Sierra / Millennium classic WebPAC reader (`sierra.mjs`)

Feasibility: YES. Plain GET, no cookie, no session, no key, no login. 7 libraries tested live 12.2.26 (1 request/s, one at a time,
plan + first, middle and last page of each format). No bot wall met. Test: `node readers/try-sierra.mjs <url> [x]`
(x = also the middle and last page); unit test: `node --test test/sierra.mjs` (canned HTML, no network).

## Ids
- Library id: `sierra.<host>` (host lowercased, a leading `www.` dropped), plus `_s<N>` only when the pasted link names a
  search scope: the first `~S<N>` in the path (`/search~S3/X...`, `/record=b1568102~S3`, `/patroninfo~S3/...`, also
  `%7ES3`), else a `searchscope=<N>` query parameter. Leading zeros dropped. No scope = the library's default scope
  (the reader then never sends one). Examples: `https://marinet.lib.ca.us/record=b1568102` -> `sierra.marinet.lib.ca.us`;
  `https://www.coolcat.org/search~S1/X` -> `sierra.coolcat.org_s1`.
  Note: the server's own default scope gets an id of its own when the link spells it out (MARINet's pages all say
  `~S3`, which IS its default): `sierra.marinet.lib.ca.us` and `sierra.marinet.lib.ca.us_s3` are the same shelf.
- Row id: the bib record number exactly as the list gives it, with its `b` and without the check digit: `b1935053`.
  Record link = `{base}/record={id}` (+ `~S<N>` for a scoped library), e.g. `https://classic.cincinnatilibrary.org/record=b1935053`
  (The Changeling, 200), `https://marinet.lib.ca.us/record=b1568102` (The Big Red One), `https://library.cityofdenton.com/record=b1324064`.
  The record page accepts the number without the check digit. Stable: bib numbers never change.

## Endpoints
1. `GET {base}/search[~S<N>]/X` = the Advanced Keyword form. Its `<select name="m">` lists the library's own material type
   codes; its `<title>` gives the name (generic ones like "Millennium Web Catalog" -> no name).
2. Count: `GET {base}/search[~S<N>]/X?SEARCH=%2A[&searchscope=N]&m=<code>&SORT=D`. `*` matches every record.
3. Page: `GET {base}/search[~S<N>]?/X*[&searchscope=N]&m=<code>&SORT=D/X*...same...&SUBKEY=*/<start>%2C<total>%2C<total>%2CB/browse`,
   start = 1 + per x (n-1). This is the link the WebPAC itself writes for "next". It works cold (no session), so every
   page is idempotent and can be fetched in any order. `/search?/...` without `~S` = the default scope. The total inside
   SUBKEY is only echoed back (any number works), the list is rerun from the key.

## Formats
Labels in the m menu (codes differ per library): `/video ?games?|nintendo|playstation|xbox/` -> g (not board/card games);
`/blu-?ray|bluray|4k|uhd/` -> b; `/\bdvds?\b/` -> d; skipped: anything download / e-video / streaming / online / VHS /
cassette / book / audio / music / kit / player / Playaway / CD-ROM, and plain "Video"/"VIDEO/FILM" (MARINet: 197 local
VHS and 16 mm items; eiNetwork "Video" = VHS). Each code is its own search (`task.parts`).
A row read under a DVD type whose title, edition, media icon or call number says Blu-ray/4K/UHD becomes f:"b". This is
needed where the library has no Blu-ray type (Denton, coolcat) and also where it has one but older Blu-rays are typed
DVD (Cincinnati: "BluRay Suspense S9643 2026" under DVD).
Measured codes: Cincinnati DVD g, Blu Ray r (no games); MARINet DVD h, BLU-RAY u, VIDEO GAME vg; Denton DVD d, Video Game vg;
coolcat DVD x; Chula Vista DVD w, BLU-RAY 5; Thousand Oaks DVD g, BLU-RAY n, VIDEO GAME 12; eiNetwork DVD h, Blu-ray 3.

## Page size and deep paging
50 per page at all 7 libraries. The server sets it; there is no URL parameter. plan() measures it anyway (entry anchors
on a full first page) and stores `per` in each part.
- Sort D (relevance) on purpose. Title sort (AX) stops at the server's sort limit: Cincinnati DVD in AX says
  "32000 results found" and start 36901 answers 0 rows; in D the same list goes to its end (start 36901 = 42 rows).
- Size of a list: the relevance line "entries 1-36942" when shown (Cincinnati's "N results found" stops at 32000 while the
  list holds 36,942), else "N results found", else "KEYWORDS (1-50 of N)" (eiNetwork skin).
- A real result limit: eiNetwork stops its DVD list at exactly 32,000 (start 32001 answers 0 rows). A round count
  (>= 10,000, a multiple of 1000, with no "entries" line) is read in publication-year slices with the form's own
  `Da=`/`Db=` limits (<=1979, 1980-99, 2000-04, ... 2020+), bisected further while a slice is still capped. eiNetwork:
  7 slices = 64,432 dated DVDs (1 + 7 plan requests). Records with no usable year are not in any slice (measured on Denton:
  dated 4,910 + 7,413 = 12,323 of 12,702, so about 3%); this only matters at a library with a capped list.
- Last pages checked at every library: row counts match the plan (minus stub records, below).

## Rows
title/sub from the first title link (frameset link) of each brief citation; `[videorecording]`, `[video/DVD]`, `(DVD)`,
`(Blu-ray ...)`, ` / director...` tails removed; subtitle split at ` : `. disc: first year in the publisher line, else the
`<b>2026</b>` column (coolcat); 0 when the brief list shows none (Denton shows no year for most). cover: Syndetics image
of the list, `SC.GIF` -> `MC.GIF`; Syndetics answers a 1x1 blank for some (Cincinnati puts UPC pieces in `isbn=`).
avail: 1 when any copy line in the brief list says AVAILABLE / CHECK SHELVES / CHECKED IN / IN LIBRARY / ON SHELF; libraries
whose brief list has no copy lines give 0 (unknown); no per-title requests. holds: "3 holds on first copy returned of 2
copies" when shown (MARINet). subj "": not in the brief list. plat: Switch/PS5/... from title, call number, location.
Brief lists only show the first few copies of a title ("View additional copies"), so avail can miss a copy on a shelf.
Skins seen: Rel 2009B (`div.briefcitRow`, Cincinnati/MARINet/Denton), coolcat and eiNetwork (`td.briefCitRow`, checkbox
before the anchor), Thousand Oaks "Skyline". Blocks are split at `briefcitRow` (case ignored), else at the entry anchors; id from
`name="save" value=`, `?save=`, `requestbrowse~` or `record=`.

## Quirks
- Stub records with an empty title (on order, brief bibs) are skipped: MARINet last DVD page 45 of 48, Blu-ray 42 of 43.
- Slow hosts: coolcat 6-12 s per page, Cincinnati 3-15 s. The copier resumes across runs.
- Default scope differs: Cincinnati S1, MARINet S3, Denton S4, coolcat S14 (all of COOLcat, incl. Christian County;
  S1 = Springfield-Greene only: 19,745 DVDs vs 29,476).
- Zero hits answer "No matches found" -> 0, format skipped. A page without a result list throws (retried by the copier).
- Not tried: Encore, Vega or BiblioCommons fronts on these hosts; this reader only reads the classic WebPAC.

## Measured (12.2.26, 1 request/s)
| Library (link tested) | b | d | g | requests for a full copy (pages + plan) | s / request | covers | avail |
|---|---|---|---|---|---|---|---|
| classic.cincinnatilibrary.org (default S1) | 740 (+ Blu-rays typed DVD) | 36,942 | none | 754 + 3 = 757 | 3.5-6, up to 15 | yes (some blank) | yes |
| same, `/search~S9` (Main Library) | 725 | 12,658 | none | 269 + 3 | 7-15 | yes | yes |
| marinet.lib.ca.us (S3) | 1,893 | 19,598 | 385 | 438 + 4 = 442 | 2.3-4.3 | yes (newest DVDs no) | no (holds yes) |
| library.cityofdenton.com (S4) | in DVD (flagged) | 12,702 | 53 | 257 + 3 = 260 | 1.2-3.1 | yes | yes |
| coolcat.org (default S14) | in DVD (flagged) | 29,476 | none | 590 + 2 = 592 | 6-12 | yes (UPC) | no |
| coolcat.org `/search~S1` | in DVD | 19,745 | none | 395 + 2 | 8-13 | yes | no |
| catalog.chulavistaca.gov (small) | 1,778 | 8,711 | none | 211 + 3 = 214 | 1.4-2.5 | no (none in list) | yes |
| search.tolibrary.org (Thousand Oaks, CA) | 1,925 | 16,744 | 236 | 379 + 4 = 383 | 2.0-2.9 | yes | no |
| catalog.einetwork.net (Allegheny County, large consortium) | 4,887 | 64,432 (list capped at 32,000: 7 year slices) | none | 1,390 + 9 = 1,399 | 2.0-3.1 | yes | no |
Counts are bib records (titles) of that material type, not copies. Not Sierra classic or not reachable: catalog.saclibrary.org
(403 to /search/X), catalog.lapl.org, catalog.spokanelibrary.org, catalog.bccls.org, catalog.wccls.org (404: other systems).
