# bklyn (Brooklyn Public Library, discover.bklynlibrary.org)

Feasibility: YES (12.2.26). JSON, no key, no login, no bot wall. robots.txt allows everything.

- How the site gets its data: discover.bklynlibrary.org is a React app (`/assets/index-*.js`) over a Solr index. Its
  config names `searchAPI: /api/search/v2.php` (answers `{"error":"access denied"}` to a plain request: it wants the
  page's session) and `selectAPI: /api/select/v2.php`, an open Solr select proxy the record pages and booklists use
  (`?fq=id:<bib>`). The reader uses the select proxy with plain Solr parameters.
- Endpoint: `GET https://discover.bklynlibrary.org/api/select/v2.php?fq=ss_type:catalog&fq=bs_suppressed:false&fq=is_copies_non_suppressed:[1 TO *]&fq=ts_material_type:"DVD"&rows=10000&start=<(n-1)*10000>&sort=id asc&fl=id,ts_title,ts_primary_title,ts_language,is_publish_year,tm_isbn,tm_subjects,bs_available,is_holds`
- Format detection: `ts_material_type` (text field). BPL files every disc as "DVD" (31,494 records, 27,709 not
  suppressed and with a copy). There is no Blu-ray type and no video game type ("game" = 1,377 board games).
  Blu-ray: about 145 DVD records mention Blu-ray / 4K / UHD anywhere (`q=blu-ray OR bluray OR "blu ray" OR 4k OR uhd OR "ultra hd"`).
  Task "b" reads just those, with their MARC fields (`zm_bib_varfields`), and keeps a record as Blu-ray only when
  245/250/300/338/340/347/538 says Blu-ray/4K/UHD. The copied genre heading "655 Blu-ray discs." is NOT trusted: on all
  10 records that carry it, 538/300/347 say "DVD" (Heathers, Renfield, 1992...). Today that gives 0 Blu-rays. Task "b"
  runs first, so a real Blu-ray found later keeps "b" (the copier keeps the first row per id). Task "g" appears only if
  a `ts_material_type:"video game"` search ever finds something (0 today).
- Page size: 10,000 honoured (also 5,000 and 1,000). No result cap: `start=25000` answers like `start=0`. Sorted by id
  (8-digit bib numbers), so pages are stable and safe out of order. No splitting needed.
- id: the bib number (`id`, e.g. `11238638`). Record link: `https://discover.bklynlibrary.org/item?b={id}` (checked:
  the server answers 200 with `<title>The hitch-hiker - Brooklyn Public Library`).
- Rows: title = `ts_primary_title` cleaned ("(DVD)", "[...]", trailing " =", ".", " / statement" removed); sub = the
  rest of `ts_title` after it ("Rescue me. The complete second season." -> "Rescue me" / "The complete second season");
  older item-level records "Rebecca  vol/disc 4 (DVD)" -> "Rebecca" / "Disc 4". disc = `is_publish_year`.
  avail = `bs_available` (true when a copy is on a shelf; 25,938 of 27,745 true on 12.2.26). holds = `is_holds`.
  subj = `tm_subjects` joined, plus "foreign films" when `ts_language` is not English.
- Covers: BPL's own jacket proxy (`/api/covers/jacket?client=...&isbn=...`, client id is in the public page) answers
  an image only with a `discover.bklynlibrary.org` Referer and an empty 200 otherwise (checked with our site as
  referer and with none), so it can't be shown on library.nomadovernormal.com. Covers are the Amazon image by ISBN
  when `tm_isbn` holds a real ISBN (most hold UPCs), else "" (title card).

Measured 12.2.26 (`node readers/try.mjs bklyn https://discover.bklynlibrary.org/ 1 3`):

| | count | pages | notes |
|---|---|---|---|
| Blu-ray | 0 (145 candidates read) | 1 | none with a Blu-ray physical description |
| DVD | 27,709 | 3 | page 1: 9,997 rows (3 with no title) |
| Video games | 0 | 0 | BPL doesn't lend them |

Full copy: 7 requests (3 plan + 1 Blu-ray candidates + 3 DVD pages). 0.03 s for a count, 0.36-0.53 s and ~3.2 MB per
10,000-record page. Availability yes, holds yes, subjects yes, covers partly (Amazon by ISBN).
