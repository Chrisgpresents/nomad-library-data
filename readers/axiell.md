# Axiell Arena DVDs

DVD retrieval works for the English Arena layout used by [Bedfordshire Libraries](https://beds-arena.culturalservices.net/web/arena/search). Only DVDs are requested. Other installations still need live checks.

## Reading a copy

- `/web/arena/search` uses the search result portlet, Solr query `*` and facet `mediaClass_facet=dvd`. A custom portal path such as `/catalog/web/town` stays in the base and gives the library its own copy id.
- The numbered links depend on a Wicket session. At Bedfordshire's pace, a second request returned an empty page. Setting `arena_search_item_no` repeated the first page. Instead, each search excludes the control numbers already read. The reader splits long exclusion lists into inclusive ranges at an already excluded id. This assumes the displayed ids also work as `recordControlNumber` search terms. Repeated records and incomplete results fail the copy.
- The saved plan contains the public rows and pending ranges. A search page can supply several copier batches. On catalogs that load status separately, each batch has at most three DVDs so the copier can save regularly and resume without cookies.
- Read inline shelf status when present. For a loading indicator, open the public `/results` record by id. Check the returned id and read the count labelled **Available** and the reservation count. Bedfordshire's CSS class ending in `-available` actually labels loans this year. A missing count is an error. Shelf status is as of the copy, across branches.
- Temporary jacket URLs and loading images are discarded. After the usual IMDb and genre matching, the copier fills missing covers from Nomad's existing movie shelf by IMDb id. This can show art from a different edition.

## Checks

`node --test test/axiell.mjs test/polite.mjs` runs offline. `node readers/try-axiell.mjs https://beds-arena.culturalservices.net/web/arena/search` reads the search and the first small batch using the copier's scheduler. Allow about four minutes.

On 16 December 2026 Bedfordshire returned 727 hits at 20 per search. Excluding the first 20 returned 707 hits and 20 different records. A bounded search with exclusions and an empty interval were also checked. The first three record pages reported one or more available copies and zero holds. Observed search responses took about 0.5 to 0.7 seconds. One record took 0.9 seconds.

The host requests 60 seconds between calls. A full copy at that count needs at least 37 searches plus 727 record requests, with some additional searches at interval boundaries. Budget around 13 hours of request spacing, plus scheduling time. The full 727-record pass was simulated offline to limit traffic. Bedfordshire is the only live site tested. Portals with translated availability labels, different media codes or non-searchable control numbers need verification before use.
