# Axiell Arena

**Feasibility: YES for DVDs on the English and German portals below.** Public search results and individual holdings work without a login, cookies or an API key. Blu-rays and games are outside this reader.

## What was measured

Public samples from December 16–17, 2026. Each search returned 20 DVDs. The second search excluded those 20 and returned 20 new ids. Timings are seconds per response, before pacing.

| Catalog | DVD hits → remaining | Search / record | Availability label | Cover |
| --- | ---: | --- | --- | --- |
| [Bedfordshire Libraries](https://beds-arena.culturalservices.net/web/arena/search) | 727 → 707 | 0.3–0.7 / 0.7–0.9 | Available | Loading image |
| [Stadtbücherei Hagen](https://hagen.arena.axiell.de/suche) | 2,047 → 2,027 | 0.7–1.0 / 0.4–0.6 | Verfügbar | Public image URL, sometimes a 1×1 placeholder |
| [Stadtbibliothek Freiburg](https://www.stadtbibliothek.freiburg.de/suche) | 5,464 → 5,444 | 0.4–0.9 / 0.4–0.6 | Ausleihbar | Public image URL, sample JPEG 353×500 |

Hagen returned 2,046 hits on the next check. On that run the first three public records in each catalog gave these (available, reservations) pairs. Bedfordshire had (1, 0), (1, 0), (1, 0). Hagen had (0, 1), (0, 1), (0, 0). Freiburg had (1, 0), (0, 0), (1, 0). Availability means at least one copy across the library at the time of the check.

All three sites request a **60-second Crawl-delay**. They load availability separately, so expect one request per disc plus searches, including some short or empty ranges. Full-size simulations with synthetic ids needed 46 + 727 requests for Bedfordshire, 134 + 2,046 for Hagen and 338 + 5,464 for Freiburg. That is about 13, 36 and 97 hours of spacing respectively, plus robots.txt and scheduling. The number of searches depends on id order. Full live copies have not been run.

## How it works

- GET `/web/arena/search` or `/suche` with `p_p_id=searchResult_WAR_arenaportlet`, type `solr`, query `*` and facet `mediaClass_facet=dvd`. A prefix such as `/catalog/web/town` is part of the copy id. Use the visible result count first. Both German sites put zero beside the hidden sort control.
- Numbered links belong to a Wicket session. At Bedfordshire's pace the next page came back empty, and setting `arena_search_item_no` repeated page one. Use `* NOT recordControlNumber:(id1 OR id2 ...)` instead. Split long queries into inclusive `recordControlNumber:[lo TO hi]` ranges at an already excluded id. Save only public rows and pending ranges. Repeated records fail the copy. So does a total more than 2% off the plan: less than that is a library buying or withdrawing DVDs while we read. Copies refresh every 30 days.
- Read inline status if present. Otherwise GET the public `/results` under the same portal with `p_p_id=crDetailWicket_WAR_arenaportlet` and `p_r_p_arena_urn:arena_search_item_id`. Require the requested id and a labeled availability count. The CSS class ending in `-available` can mean loans this year. Three records per copier batch keep progress resumable and let the site date the holdings.
- Keep public jackets, dropping loading images and session links. Nomad matches IMDb and genres by title and disc year. A suffix such as `Staffel 2` stays in German in the subtitle so the main title matches the series. Missing covers can use the nationwide shelf's art for the same IMDb id, sometimes a different edition. Localized titles can remain unrated. On the first 20 real titles per site the local index matched 18, 9 and 6 respectively. The copier's normal rating threshold still applies to a full copy.

## Reproduce

Run `node --test test/axiell.mjs test/polite.mjs` offline. For a small live check run `node readers/try-axiell.mjs <catalog-url>` with one of the links above. Allow about four minutes per site. The harness uses the copier's scheduler and prints request times, the plan, the first three rows and a record link.

Other installations need the same DVD facet, searchable control numbers, a supported availability label and the same portal paths. Check a sample before queuing a copy.
