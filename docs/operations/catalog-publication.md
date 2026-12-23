# HXX catalog publication workflow

## Goal
Show as many eligible videos as possible without weakening authentication, rights checks, age/consent checks, or playback authorization.

## Current state observed on 2026-12-13
- `public.videos`: 3 published rows.
- `public.hxx_source_catalog`: 269 Telegram Hub rows, all `rights_status=pending_review` and `publication_status=hidden`.
- The homepage reads the public catalog through `hxx_search_catalog`; it intentionally excludes pending and rejected rows.
- `hxx-playback` and `hxx-playback-api` were not changed.

## Admin review
- `catalog-review.html` calls the additive `hxx-catalog-review` Edge Function.
- The Edge Function requires a valid Supabase JWT and a current `app_metadata.role=admin` (or `app_metadata.roles` containing `admin`).
- Each item is reviewed individually. No bulk approval is provided.
- Reject keeps the row hidden.
- Approve metadata publishes only catalog metadata and leaves playback URL null.
- Approve stream publishes the item and sets the HXX playback endpoint only when a Telegram file ID exists.
- Both approval paths require a rights holder, license reference, HTTPS evidence URL, performer age verification, and performer consent verification.
- Optional rights expiry is checked; expired approvals are excluded by catalog RPCs and playback checks.

## Safety invariants
1. Never promote `pending_review` automatically.
2. Never infer rights from a source URL, Telegram file ID, file presence, or metadata alone.
3. Never expose Telegram file IDs or source playback URLs in the public catalog response.
4. Keep Supabase Auth and admin authorization enabled.
5. Keep the existing playback functions unchanged; playback is separately gated by approved_stream and rights evidence.
6. Do not merge the feature branch or alter Production frontend until the preview and admin workflow are reviewed.

## Deployment
The new `hxx-catalog-review` Edge Function is additive and deployed with JWT verification enabled. The HXX frontend changes remain on `feat/hxx-external-source-library` and are served from a Vercel Preview until the pull request is reviewed and merged.