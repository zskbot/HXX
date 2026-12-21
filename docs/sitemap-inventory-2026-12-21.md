# HXX sitemap inventory and catalog reconciliation

Audit date: 2026-12-21 (UTC)
Branch: `feat/hxx-admin-metadata-preview`
Pull request: #42

## Sitemap inventory

All 16 configured sitemap files returned HTTP 200. The 15 video shards contain 146,624 video page entries and 146,624 unique page URLs. No duplicate URLs were found within or across the video shards. The separate `pages.xml` file contains 4 discovery-page entries and is not counted as video content.

| Sitemap | HTTP | Entries | Duplicate entries |
|---|---:|---:|---:|
| pages.xml | 200 | 4 | 0 |
| videos-1.xml | 200 | 9,228 | 0 |
| videos-2.xml | 200 | 9,857 | 0 |
| videos-3.xml | 200 | 9,918 | 0 |
| videos-4.xml | 200 | 9,978 | 0 |
| videos-5.xml | 200 | 9,983 | 0 |
| videos-6.xml | 200 | 9,880 | 0 |
| videos-7.xml | 200 | 9,991 | 0 |
| videos-8.xml | 200 | 9,992 | 0 |
| videos-9.xml | 200 | 9,997 | 0 |
| videos-10.xml | 200 | 9,996 | 0 |
| videos-11.xml | 200 | 9,991 | 0 |
| videos-12.xml | 200 | 9,994 | 0 |
| videos-13.xml | 200 | 9,998 | 0 |
| videos-14.xml | 200 | 9,943 | 0 |
| videos-15.xml | 200 | 7,878 | 0 |
| **Video total** | **15/15 reachable** | **146,624** | **0** |

The live count is 197 higher than the previously reported 146,427 URL entries. The audit is a fresh count of the current 15 video sitemap shards.

## Current Supabase catalog snapshot (read-only)

Project connected to the HXX workflow: `HC.Clip` (`sidvcjgfdnmspvwwalmj`). No Supabase Preview Branch exists.

| Metric | Current count |
|---|---:|
| Total catalog rows | 269 |
| `telegram-hub` rows | 269 |
| `external-sitemap-3lg7zcu3` rows | 0 |
| Completed Telegram import jobs | 1 (269 fetched/staged) |
| Sitemap import jobs | 0 |
| Metadata auto-approved | 269 |
| Rights review pending | 269 |
| Rights evidence URL present | 0 |
| Performer age verified | 0 |
| Performer consent verified | 0 |
| Published rows | 0 |
| Playback URLs present | 0 |

The 269 existing records have titles, categories, and posters; 24 have descriptions. Metadata auto-approval is not rights approval. No current record has the rights evidence, age verification, and consent verification needed for publication/playback.

## Reconciliation and safety boundary

- The sitemap inventory is verified, but the 146,624 entries have **not** been imported into the connected catalog.
- The 4 entries in `pages.xml` are discovery pages, not part of the video count.
- The existing Telegram Hub catalog is a separate 269-record source and must not be mistaken for the sitemap import.
- The 4 invalid AI Bot sources remain outside the review scope.
- The sitemap audit reads XML only. No media files were fetched.
- No database rows were changed; no sitemap import was started; no migration or Edge Function was deployed; no video was published; no playback URL was enabled.
- The import and approval changes remain source-only on PR #42. Do not merge or deploy to Production without explicit authorization and a safe environment.
