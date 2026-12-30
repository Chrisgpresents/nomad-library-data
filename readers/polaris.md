# Polaris PowerPAC reader (`polaris.mjs`)

Feasibility: YES (no keys, no login, plain GET + a session cookie). Tested with `node try-polaris.mjs <url> [x]` (x also fetches each last page) and `node sum.mjs <url>`.

## How it works
1. `GET {base}/search/searchresults.aspx?[ctx=..&]type=Advanced&term=*&by=KW&sort=PD&page=0&limit=TOM=dvd` -> 302 + `Set-Cookie` (ASP.NET session), then 302 to `{base}/process.search?cmd=FIND...` (this runs the search and stores it in the session), then 302 back to searchresults.aspx (an empty shell, results load by ajax; we skip it).
2. `GET {base}/search/components/ajaxResults.aspx?page=N&hpp=100` with the cookie -> HTML fragment: "1 - 100 of 34459" plus 100 brief records. Needs the session; `hpp` sticks in the session, we send it every time. Some hosts 301 to lowercase `ajaxresults.aspx` (Inland); fetch must follow it.
3. The reader keeps the cookie in memory per (library, limit, sort) and reuses it, so a page costs 1 request (3 only to open or re-open a session; it re-opens itself when the answer lacks a result list).
- Page size: 100 is the max (menu offers 10/20/30/50/100; 200 silently falls back to 10). A 100-record page is 0.9 MB, 0.7 to 1.6 s.
- Term `*` with `by=KW` matches everything; empty term returns nothing. `sort=PD` works (newest first).
- No RSS, no JSON found; ajaxResults is HTML. PAPI not used.
- Record link: `{base}/search/title.aspx?[ctx=..&]cn={id}` (id = bib record number).

## Format filter
`limit=TOM=<code>`. Codes read in `plan()` from the Advanced search page `<option value="TOM=xxx">label`: label Blu-ray -> b (brd, and bdv "Blu-ray + DVD"), DVD -> d (dvd), Video game(s) -> g (vgm). Labels may start with "-- " (CLC). "OR"/"AND" inside `limit` is NOT honoured (CLC: `TOM=brd OR TOM=bdv` returned the whole catalog), so each code is its own search and the reader maps page numbers onto the codes in turn (`task.parts`). Dallas's own "Blu-ray and DVD" combo option is skipped. A DVD label may carry a scope tail ("DVD - All Libraries" at Onondaga).
- A format the menu does not list is tried once with Polaris's own code (TOM=brd / dvd / vgm); the PAC seems to honour only the codes its menu lists for that scope, and an ignored one is skipped as above.
- Salt Lake County: Blu-rays have their own format (icon formatid40 "Blu-ray Disc", call numbers "BLU-RAY ...") but no code the PAC honours, and TOM=dvd leaves them out (measured: KW "blu-ray" in TOM=dvd = 306 hits, all DVD icons). When no Blu-ray filter works, the reader searches KW "blu-ray" in all formats and keeps only rows whose format icon says Blu-ray (count = hits x the Blu-ray share of page 1). SLCO has no console games (KW "nintendo switch" = 31 hits, all books/e-books).
- Arlington TX stops every result list at exactly 1000 (TOM=dvd, TOM=brd, TOM=vid all "of 1000"); other sorts reorder the same 1000 (title sort page 1: 2 of 100 ids new) and AB= / PD= / PY= limits are ignored, so the reader only logs that the copy of that format is partial.

## Row fields
title/sub: from the title link (strips `[videorecording]`, ` / ...`, splits on `: `). disc: first year in "Publisher, Date", else the pub-year badge; years > next year or < 1900 become 0. cover: syndetics/chilifresh URL from the record (empty when no UPC; the URL itself may still return a blank image). avail: first number of "Local Availability: 3 (of 5)" or "Available Copies ...", else 0. holds: "Holds:" line, else 0 (many libraries do not show it). subj: not in the brief list at any library, always "". plat: guessed from title/call number for games (Switch, PS5, Xbox Series X ...), often "".

## Quirks
- 10000 result cap (Inland; CLC "100000+" only when the limit was ignored): a list is cut at exactly 10000. The reader then re-runs the same search under sort TI, CALL and AU_PD, giving up to 4 x 10000 rows with overlap (Inland DVD: 800 pages fetched gave ~645 unique ids per 800 sampled rows). `count`/`pages` for such a format are inflated; the copier must dedupe by id. Full coverage of a capped format is not guaranteed.
- ctx: kept in the id as `_1-1033-0-0-1` (dots -> dashes). Without ctx the PAC adds the default ctx itself (fwpl, aberdeen, klamath, knox). CLC `ctx=34` is accepted.
- Base keeps the path case the visitor used (`/POLARIS`, `/Polaris`); the server redirects to lowercase `/polaris`, fine.
- Zero hits returns a bare fragment with no result-count (handled as 0).
- ctx.fetch must pass `init` through (`redirect:"manual"`, `headers.cookie`) and expose `res.headers.getSetCookie()` (standard Node fetch does).
- Availability is a snapshot at copy time; Fairfax, HCPLC (DVD), Klamath show no availability in brief results (avail 0 = unknown).

## Measured (1 req/s pacing, ~0.4 to 1.0 s/request answer time)
| Library | b | d | g | requests for full copy (pages) | covers / avail / holds |
|---|---|---|---|---|---|
| slcolibrary (ctx 1.1033.0.0.1) | none (in DVD) | 34,459 | none | 345 | yes / yes / yes |
| dallaslibrary (ctx ...0.6) | 10,568 | 53,456 | none | 641 | yes / yes / yes |
| hcplc | 3 | 45,091 | 1 | 453 | yes / DVD no / yes |
| clcohio (ctx=34) | 8,870 | 59,545 | 3,173 | 718 | yes / yes / yes |
| knox | 2,385 | 18,151 | 1,426 | 222 | yes / yes / no |
| fwpl | 7,559 | 24,121 | 1,010 | 329 | mostly / yes / yes |
| alexandria | 6 | 10,584 | none | 107 | yes / yes / no |
| aberdeensd | 266 | 4,977 | 0 | 53 | yes / yes / no |
| klamath | 898 | 19,966 | 2,088 | 230 | yes / no / no |
| inland | 2,460 | 10,000 (capped) | 649 | 33 + up to 400 for capped slices | yes / yes / no |
| fairfax (host root, ctx 1.1033.0.0.1) | none | 5,535 | none | 56 | yes / no / yes |
(Counts include every item with that material type, not only the ones listed here; hcplc "Videorecording" vid and CLC vid are not read.) Plan costs 3 to 4 requests per TOM code.

## Added 12.2.26
- **PAC at the site root.** Many hosted PowerPACs (`aberdeensd`, `altoona`, `waggin` ... 38 hosts by 12.2.26) stopped answering under `/polaris` (every request there goes to `error.aspx?BadReq=1`) and now answer at the site root: `https://host/search/default.aspx`. `baseOf()` asks the address the link names first and the other one if that is not a PAC, once per library per run. The record link uses the address found.
- **One "Video" filter instead of DVD and Blu-ray** (SALS `pac.sals.edu`: "Video - All Libraries" `TOM=pgr`, and `TOM=dvd` answers the whole catalog). When the PAC has no DVD filter, a menu entry for all film formats ("Video", "Movies", "DVD and Blu-ray") is copied as one task (key `v`) and each row's format icon says DVD or Blu-ray; videocassettes and anything else are dropped. SALS: 42,061 video records, 421 requests.
- **No filter at all** (CCS `ccs.polarislibrary.com`: the menu lists books, audiobooks and "Blu-ray + DVD" only). The format is then searched as a word in all formats (`dvd`, `blu-ray`, `video game`) and only rows with that format icon are kept; used when page 1 is at least 20% that format. CCS: `dvd` 90,185 hits (99 of 100 on page 1 are DVDs), `blu-ray` 21,566, `video game` about 12,400. Plain Blu-rays are searched by word too when the only Blu-ray filter is the combo code `TOM=bdv`. Counts for `dvd` and `video game` are stated at 60% of hits x page 1's share, because older pages hold more books and soundtracks.
- **The list only after the results page** (Cornwall ON, Rivershare, lpl, New Orleans; 12.23.26): `ajaxresults.aspx` sends you back to the search page until `searchresults.aspx` itself was opened in the session. The reader learns this per library and opens it once per search.
- **"All formats" stops at 10,000** (Cornwall ON, 12.24.26): its 9,623 DVDs then look like "the whole catalog", the sign of an ignored filter. When the total is such a limit, a page with 90% icons of the format proves the filter works.
- **A page without titles in the middle of a list** (Eastern Shore MD, 12.28.26) is a failed page and is asked again; it used to count as read, and 70 pages in a row were lost.
