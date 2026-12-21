# HXX Approval Center (Preview)

This change adds source-only implementation for a private, per-admin approval-key workflow.

## Files
- `admin-approval.html`: noindex/nofollow private approval UI. The key stays in page memory only.
- `supabase/functions/hxx-admin-approval/index.ts`: validates SHA-256 key digests, lists pending metadata, allows metadata-only approval or rejection, and appends an audit event.
- `supabase/migrations/202612210001_hxx_admin_approval_keys.sql`: RLS-protected key and audit tables in the public schema (no anon/authenticated grants) with RLS and no anon/authenticated grants.

## Required secure setup (not performed)
1. Apply the migration to an isolated Supabase Preview project, never Production.
2. Configure `HXX_APPROVAL_BOOTSTRAP_SECRET` as an Edge Function secret in that Preview project.
3. Deploy the function to that Preview project with JWT verification disabled only because the handler authenticates the dedicated key itself.
4. Use the bootstrap-only `issue_key` action to issue one key per existing Admin Auth UUID. The raw key is returned once; only its SHA-256 digest is stored.
5. Keep the bootstrap secret out of Git, browser bundles, and logs; rotate/remove it after provisioning. Revoke keys with `revoke_key`.

## Safety
- Approval action is metadata-only: `publication_status=hidden`, `playback_url=null`. The decision and audit insert are performed in one database transaction.
- No stream approval, playback creation, poster fetch, or public catalog publication.
- The portal is not linked from public navigation. noindex/nofollow is defense-in-depth, not access control.
- Never put Supabase service-role/secret keys in the browser.
- The existing Supabase project has no development branches at inspection time. This source must not be deployed to the connected production project.
