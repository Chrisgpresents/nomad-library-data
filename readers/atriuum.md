# atriuum

Feasibility: YES (12.2.26), through the public JSON API that Atriuum's own OPAC (a Dart web app, `main.dart.js`) calls.
No session, cookie, token or key: the API answers plain requests, and `Access-Control-Allow-Origin: *`.

## Endpoints (all under `https://<host>/api/v3/<code>/`)

- `GET item_types/material_types`: the library's material types, `{code, value}` (codes and names differ per library).
- `POST searches` with JSON
  `{"criteria":[],"offset":0,"limit":1000,"sort_by":"title","sort_descend":false,"material_types":["102","119"],
  "age_groups":[],"locations":[],"sublocations":[],"item_status":[],"report_class_grouping":[],"is_overdrive":false,
  "is_hoopla":false,"isBookList":false,"isCarousel":false,"uid":"..."}`.
  An empty criteria list with a material type limit lists every title of those types; several types in one search
  are OR'd. Answers `total` plus `bibs[]` (brief records with availability, cover, physical description) and facets.
- `GET library_name`: `{"library_name":"Lincoln Parish Library"}`.
- Record page (checked): `https://<host>/opac/<code>/#/details/<bib id>`. This is the app's own `details/:itemID` route.
  The app's result links use the same `basic.id`, and the route calls `GET bibs/<id>` (200 for the ids tested).
  Old `FullDisp?itemID=` links are sent to the same route.
- An unknown `<code>` answers 404 (HTML). The reader treats this as a permanent error.

## Library code and ids

- The host root (`https://<host>/`) is a "Select A Library" table linking `/opac/<code>/index.html`. Most hosts list
  one library. **Some list several separate libraries, each with its own database and material types**:
  narls.booksys.net (corning, greene, piggott, randolph, rector) and sumnercountypl.booksys.net (gpl, hpl, mpl, ppl, wpl).
- id rule: `atriuum.<host>` (lowercase), plus `_<code>` when the link names one: `/opac/<code>/...`,
  `/libs/<code>/...` or `/api/v3/<code>/...`. A bare host link reads the root to find the code. If the host lists
  several libraries, the reader stops with a permanent error that names the `/opac/<code>/` links to use.
  `booksys.net` and `www.booksys.net` give null.
- Note: on a single-library host, the bare host and an `/opac/<code>/` link give two different ids for the same
  library (`atriuum.mylpl.booksys.net` vs `atriuum.mylpl.booksys.net_lpl`). Either one copies correctly.

## Formats

- The reader sorts material types by name and ignores the API's `type` field. That field can't be trusted: Blount
  marks its Blu-ray type "eBook", and Brookline does the same for DVD.
  - Skipped: names containing VHS, cassette, audio, book, CD, CD-ROM, music, Playaway, Vox, board, card, kit,
    equipment, device, hotspot, laptop, Launchpad, realia, software, computer, e-video/stream/digital, or microfilm/form.
  - `g`: game, Switch, Xbox, PlayStation, PS*n*, Wii, Nintendo ("PS4 Game", "X-Box Series X Game", "Video Games").
  - `b`: Blu-ray, 4K, UHD ("Blu-Ray", "Bluray DVD", "Blu-ray DVD", "Blu Ray").
  - `d`: DVD, video, movie, film ("DVD", "Video", "Videos", "Video Recording", "DVD Series", "Juv DVD").
- Per row:
  - A `d` row whose physical description says videocassette / VHS / 1/2 in. (and no disc) is dropped. This covers
    tapes under a "Video" type.
  - A `d` row whose extended title or physical description says Blu-ray/4K/UHD becomes `b`. Cleveland and Brookline
    file Blu-rays as DVD; about 2-8% of their DVD rows move.
  - A `g` row that describes pieces/cards and no disc is dropped (in case a plain "Games" type holds board games).
- Platform: from the material type name (Greene's "PS5 Game"), else from the title, description, shelf or call number.

## Rows

- id: `basic.id` (the bib number).
- title: the main title from `basic.title`, with any `(Blu-ray)` tail removed. sub: the extended title after the main
  title and before " / ". This keeps "The complete first season" and "Part II", which `basic.title` drops. A sub that
  is only "Blu ray"/"DVD" is emptied.
- Text arrives with each UTF-8 byte escaped as its own `\u00XX` ("mamÃ¡"). The reader re-decodes it.
- disc: the first year in copyright_date, publication_date or the publisher line. Some libraries leave all three
  empty: Jonesboro is ~15% year 0.
- cover: `basic.dust_jacket.medium` when it isn't generic (mostly Syndetics by UPC/ISBN).
- avail: `availability.available_copies > 0`.
- holds: 0 (only in the per-record answer). subj: "" (subjects are only in the facets, not per row).

## Page size and paging

- Measured on mylpl: limit 200, 1,000 and 5,000 are all honoured (5,000 = 6.6 MB in 25 s). The reader uses 1,000:
  7-11 s and 2.2-2.8 MB a page. A deep offset (12,000) took the same 9 s.
- Sorted by title. The same page asked twice gave the same ids in the same order (madisonlibraryky d page 4).
  page() keeps the code and type list in the task, so it needs no plan() and makes one request a page.
- Plan cost: root page (bare host links only) + material_types + one `limit:1` search per format.
- `count` = the API total, which includes tapes under a "Video" type. Jonesboro and Cleveland lose 1-2% to the VHS
  filter.

## Measured 12.2.26

Pages tested: first, middle and last of each format (14 page requests in all), plus plan on 9 more libraries.
"Requests" is for a full copy: plan + pages.

| Library (link) | b / d / g titles | Requests | s / page | Covers | Avail |
|---|---|---|---|---|---|
| mylpl (Lincoln Parish), `lpl` | 2,279 / 12,985 / 0 | ~20 | 7.4-8.4 | yes (~90%) | yes |
| madisonlibraryky, `mcpl` | 1,248 / 7,883 / 582 | ~16 | 8.3-9.2 | yes | yes |
| libraryinjonesboro (CCJPL), `jpl` | 157 / 11,884 (DVD + Video) / 0 | ~17 | 7.4-9.8 | yes (~95%) | yes |
| rogersplar, `rpl` | 1,592 / 9,327 (DVD + Video) / 843 | ~18 | 4.3-11.4 | yes (~95%) | yes |
| blountcpltn, `blountcpltn` | 109 / 10,934 / 0 | ~16 | plan only | | |
| harrisoncls, `hcls` | 0 / 18,842 (DVD + DVD Series) / 0 | ~22 | plan only | | |
| narls `_greene` | 600 / 6,268 / 391 (PS4/PS5/Xbox One/Series X types) | ~13 | 2.3-7.1 | yes (~95%) | yes |
| sumnercountypl `_gpl` (Gallatin) | 608 / 6,398 / 0 | ~11 | plan only | | |
| sumnercountypl `_hpl` (Hendersonville) | 0 / 4,136 / 44 | ~9 | 9.7 | yes | yes |
| rowancountylibrary, `rcpl` | 0 / 8,663 / 789 | ~14 | plan only | | |
| mclsms, `mclsms` | 236 / 5,453 / 0 | ~11 | plan only | | |
| clevelandlibrarytn, `cbcpl` | (Blu-rays inside DVD) / 8,815 (DVD + Video) / 139 | ~14 | 9.3-11.1 | yes (~90%) | yes |
| ncplky, `ncpl` | 0 / 5,498 / 272 | ~11 | plan only | | |
| brookline, `bplnh` | (Blu-rays inside DVD) / 2,240 (DVD + Video) / 39 | ~8 | 2.5-9.1 | yes (~95%) | yes |

The bare host links narls.booksys.net and sumnercountypl.booksys.net are refused by design: they list 5 libraries
each.

Test: `node --test test/atriuum.mjs` (canned answers). Live: `node readers/try.mjs atriuum <link> [pages]`.
