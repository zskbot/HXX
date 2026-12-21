import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const importer = await readFile(new URL("../supabase/functions/hxx-sitemap-import/index.ts", import.meta.url), "utf8");

test("the sitemap importer covers all 15 video shards and batches every URL", () => {
  assert.match(importer, /Array\.from\(\{ length: 15 \}/);
  assert.match(importer, /const batchSize = 250/);
  assert.match(importer, /parsed\.urls\.slice\(urlOffset, urlOffset \+ batchSize\)/);
  assert.match(importer, /url_offset: sitemapDone \? 0 : nextOffset/);
});

test("safe URLs without usable page titles are retained for manual metadata review", () => {
  assert.match(importer, /function titleFromUrl\(url: string\)/);
  assert.match(importer, /title: \(input\.title \|\| titleFromUrl\(input\.pageUrl\)\)/);
  assert.doesNotMatch(importer, /isBlocked\(title, tags\) \|\| !title/);
});

test("sitemap imports never publish or attach playback automatically", () => {
  assert.match(importer, /playback_url: null/);
  assert.match(importer, /rights_status: "pending_review"/);
  assert.match(importer, /publication_status: "hidden"/);
  assert.match(importer, /import_method: "sitemap_metadata_only"/);
});

test("sitemap URL host allowlist and unsafe-content filter remain enforced", () => {
  assert.match(importer, /host === SOURCE_HOST \|\| host\.endsWith\("\." \+ SOURCE_HOST\)/);
  assert.match(importer, /function isBlocked\(title: string, tags: string\[\]\)/);
  assert.match(importer, /if \(isBlocked\(title, tags\)\) return null/);
});

test("URL identity is normalized before source_id + external_id deduplication", () => {
  assert.match(importer, /url\.hostname = host/);
  assert.match(importer, /url\.port = ""/);
  assert.match(importer, /url\.pathname = url\.pathname\.replace/);
  assert.match(importer, /url\.searchParams\.sort\(\)/);
  assert.match(importer, /on_conflict=source_id,external_id/);
  assert.match(importer, /resolution=ignore-duplicates/);
});

test("the importer stores cover metadata only and never reads a playback source", () => {
  assert.match(importer, /poster_url: input\.poster/);
  assert.match(importer, /posterAttr/);
  assert.match(importer, /never read\/store the video element's src/);
  assert.match(importer, /playback_url: null/);
  assert.doesNotMatch(importer, /querySelector\(["']video[^"']*src|\.getAttribute\(["']src["']\)/i);
});
