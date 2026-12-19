import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const adminMigration = await readFile(new URL(
  "../supabase/migrations/20261213093413_sync_admin_authorization_to_app_metadata.sql", import.meta.url,
), "utf8");
const playbackMigration = await readFile(new URL(
  "../supabase/migrations/20261213093511_route_approved_catalog_playback_through_edge_function.sql", import.meta.url,
), "utf8");

test("the homepage catalog and player script parses", () => {
  const inline = [...html.matchAll(/<script\b[^>]*>(.*?)<\/script>/gs)]
    .map(match => match[1]).find(script => script.includes("const SUPABASE_URL"));
  assert.ok(inline);
  assert.doesNotThrow(() => new Script(inline, { filename: "index.html" }));
});

test("HXX homepage reads the approved Supabase catalog", () => {
  assert.match(html, /hxx_search_catalog/);
  assert.match(html, /hxx_catalog_categories/);
  assert.doesNotMatch(html, /fetch\(["']\/api\/videos\?/);
});

test("catalog uses bounded pages and server-side search", () => {
  assert.match(html, /CATALOG_PAGE_SIZE\s*=\s*24/);
  assert.match(html, /p_query:\s*catalogQuery/);
  assert.match(html, /p_category:\s*catalogCategory/);
  assert.match(html, /p_offset:\s*catalogPage\s*\*\s*CATALOG_PAGE_SIZE/);
  assert.match(html, /function renderPagination\(\)/);
});

test("approved playback is routed through the rights-checked Edge Function", () => {
  assert.match(html, /rightsStatus\s*===\s*["']approved_stream["']/);
  assert.match(
    html,
    /SUPABASE_URL\s*\+\s*["']\/functions\/v1\/hxx-playback\?id=["']\s*\+\s*encodeURIComponent\(String\(v\.id\)\)/,
  );
  assert.doesNotMatch(html, /v\.playback_url/);
  assert.doesNotMatch(html, /playback\.startsWith\(["']https:\/\//);
  assert.match(html, /v\.video_sources\.length\)playSource/);
  assert.match(html, /Nguồn phát chưa được duyệt hoặc chưa cấu hình/);
});

test("RLS admin authorization uses trusted app_metadata claims only", () => {
  assert.match(adminMigration, /auth\.jwt\(\)\s*->\s*'app_metadata'/);
  assert.doesNotMatch(adminMigration, /user_metadata/);
});

test("public catalog RPC does not return raw media URLs", () => {
  assert.match(playbackMigration, /NULL::text/);
});
