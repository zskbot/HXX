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

const previewHtml = await readFile(new URL("../catalog-preview.html", import.meta.url), "utf8");
const previewScript = new Script(previewHtml.match(/<script>([\s\S]*?)<\/script>/)[1], {
  filename: "catalog-preview.html",
});

const adminSession = { access_token: "test-token", user: { app_metadata: { role: "admin" } } };

function setupPreview(t, {
  session = adminSession,
  error = null,
  reply = () => Response.json({ items: [], total: 0, limit: 50, has_more: false }),
} = {}) {
  const elements = Object.fromEntries(
    [...previewHtml.matchAll(/<\w+\b[^>]*\bid="([^"]+)"([^>]*)>/g)].map(([, id, attrs]) => [
      id, { disabled: /\bdisabled\b/.test(attrs), value: "", textContent: "", innerHTML: "" },
    ]),
  );
  const fetch = t.mock.fn(reply);
  const createClient = t.mock.fn(() => ({
    auth: { getSession: async () => ({ data: { session }, error }) },
  }));
  const ready = previewScript.runInNewContext({
    document: { getElementById: id => elements[id] },
    window: { supabase: { createClient } },
    fetch,
  });
  return {
    elements,
    fetch,
    createClient,
    ready,
    async click(id) {
      assert.equal(elements[id].disabled, false, `${id} must be enabled`);
      elements[id].onclick();
      // The inline click handlers do not return the load promise.
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

for (const [claim, app_metadata] of [
  ["role", { role: "admin" }],
  ["roles", { role: "viewer", roles: ["viewer", "admin"] }],
]) {
  test(`metadata preview accepts an admin ${claim} claim and only requests metadata`, async t => {
    const { elements, fetch, createClient, ready } = setupPreview(t, {
      session: { ...adminSession, user: { app_metadata } },
    });
    await ready;

    assert.match(elements.auth.textContent, /Đã xác thực quản trị/);
    assert.equal(elements.q.disabled, false);
    assert.equal(elements.reload.disabled, false);
    assert.equal(fetch.mock.callCount(), 1);
    const [path, options] = fetch.mock.calls[0].arguments;
    const [supabaseUrl, apiKey] = createClient.mock.calls[0].arguments;
    assert.equal(path, new URL("/functions/v1/hxx-catalog-review?offset=0", supabaseUrl).href);
    assert.equal(options.method, "GET");
    assert.equal(options.body, undefined);
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers.Authorization, "Bearer test-token");
    assert.equal(options.headers.Accept, "application/json");
    assert.equal(options.headers.apikey, apiKey);
  });
}

for (const [scenario, options, status] of [
  ["no session", { session: null }, /Cần đăng nhập/],
  ["session lookup error", { error: new Error("Session unavailable") }, /Cần đăng nhập/],
  ["a viewer with an admin user claim", {
    session: {
      ...adminSession,
      user: { app_metadata: { role: "viewer", roles: ["editor"] }, user_metadata: { role: "admin" } },
    },
  }, /không có quyền quản trị/],
  ["roles supplied as a string", {
    session: { ...adminSession, user: { app_metadata: { roles: "admin" } } },
  }, /không có quyền quản trị/],
]) {
  test(`metadata preview denies access with ${scenario}`, async t => {
    const { elements, fetch, ready } = setupPreview(t, options);
    await ready;

    assert.equal(fetch.mock.callCount(), 0);
    assert.match(elements.auth.textContent, status);
    assert.match(elements.list.innerHTML, /chỉ dành cho quản trị viên/);
    for (const id of ["q", "reload", "prev", "next"]) assert.equal(elements[id].disabled, true, id);
  });
}

test("metadata preview escapes display fields and omits media and rights details", async t => {
  const { elements, fetch, ready } = setupPreview(t, {
    reply: () => Response.json({ items: [{
      title: "Catalog <draft>",
      description: "One & two",
      category: `Owner's "notes"`,
      duration_seconds: 125,
      created_at: "2026-12-18T10:00:00Z",
      poster_url: "https://media.example/cover.png",
      playback_url: "https://media.example/movie.mp4",
      rights_status: "pending_review",
      publication_status: "private",
    }], total: 1, limit: 50, has_more: false }),
  });
  await ready;

  const markup = elements.list.innerHTML;
  for (const value of [
    "Catalog &lt;draft&gt;", "One &amp; two", "Owner&#39;s &quot;notes&quot;",
    "2 phút 5 giây", "2026-12-18T10:00:00Z",
  ]) assert.ok(markup.includes(value), `Expected to see ${value}`);
  assert.doesNotMatch(markup, /<draft>|media\.example|pending_review|\bprivate\b|<(?:img|video|audio|iframe)\b/i);
  assert.equal(fetch.mock.callCount(), 1);
});

test("metadata preview supplies labels for missing fields and unknown durations", async t => {
  const { elements, ready } = setupPreview(t, {
    reply: () => Response.json({ items: [
      { duration_seconds: 0 },
      { title: "Unknown runtime", duration_seconds: "unknown" },
    ], total: 2 }),
  });
  await ready;

  const markup = elements.list.innerHTML;
  assert.match(markup, /Chưa có tiêu đề/);
  assert.match(markup, /Chưa phân loại/);
  assert.match(markup, /Chưa có mô tả/);
  assert.equal([...markup.matchAll(/Chưa rõ thời lượng/g)].length, 2);
  assert.doesNotMatch(markup, /undefined|null|NaN/);
});

test("metadata preview filters title, description, and category on the loaded page", async t => {
  const { elements, fetch, ready } = setupPreview(t, {
    reply: () => Response.json({ items: [
      { title: "Điện ảnh" },
      { title: "Second entry", description: "Giới thiệu" },
      { title: "Third entry", category: "Tài liệu", rights_status: "pending_review" },
    ], total: 51, limit: 50, has_more: true }),
  });
  await ready;

  function search(query) {
    elements.q.value = query;
    elements.q.oninput();
    return Array.from(elements.list.innerHTML.matchAll(/<h2>([^<]+)<\/h2>/g), match => match[1]);
  }

  assert.deepEqual(search("  ĐIỆN  "), ["Điện ảnh"]);
  assert.deepEqual(search("GIỚI THIỆU"), ["Second entry"]);
  assert.deepEqual(search("TÀI LIỆU"), ["Third entry"]);
  assert.deepEqual(search("pending_review"), []);
  assert.match(elements.list.innerHTML, /Không có metadata phù hợp trên trang hiện tại/);
  assert.deepEqual(search(""), ["Điện ảnh", "Second entry", "Third entry"]);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(elements.page.textContent, "1 / 2");
  assert.equal(elements.next.disabled, false);
});

test("metadata preview navigates page boundaries and reloads the current offset", async t => {
  let secondPageReads = 0;
  const { elements, fetch, ready, click } = setupPreview(t, {
    reply: path => {
      const firstPage = new URL(path).searchParams.get("offset") === "0";
      return Response.json({
        items: [{ title: firstPage ? "First page" : `Last page read ${++secondPageReads}` }],
        total: 51, limit: 50, has_more: firstPage,
      });
    },
  });
  await ready;

  assert.equal(elements.page.textContent, "1 / 2");
  assert.equal(elements.prev.disabled, true);
  assert.equal(elements.next.disabled, false);
  assert.match(elements.count.textContent, /51 metadata.*1 bản ghi/);

  await click("next");
  assert.equal(elements.page.textContent, "2 / 2");
  assert.equal(elements.prev.disabled, false);
  assert.equal(elements.next.disabled, true);
  assert.match(elements.list.innerHTML, /Last page read 1/);
  assert.doesNotMatch(elements.list.innerHTML, /First page/);

  await click("reload");
  assert.match(elements.list.innerHTML, /Last page read 2/);
  await click("prev");
  assert.match(elements.list.innerHTML, /First page/);
  assert.equal(elements.page.textContent, "1 / 2");
  assert.equal(elements.prev.disabled, true);
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [path, options] }) => [
    options.method, new URL(path).searchParams.get("offset"),
  ]), [["GET", "0"], ["GET", "50"], ["GET", "50"], ["GET", "0"]]);
});

test("metadata preview treats a non-array result as an empty first page", async t => {
  const { elements, ready } = setupPreview(t, {
    reply: () => Response.json({ items: { title: "Unexpected record" }, total: "unknown" }),
  });
  await ready;

  assert.match(elements.list.innerHTML, /Không có metadata phù hợp/);
  assert.match(elements.count.textContent, /0 metadata.*0 bản ghi/);
  assert.equal(elements.page.textContent, "1 / 1");
  assert.equal(elements.prev.disabled, true);
  assert.equal(elements.next.disabled, true);
});

for (const [scenario, unavailable, message] of [
  ["access denied", () => Response.json({ error: "Denied <reason>" }, { status: 403 }), /Denied &lt;reason&gt;/],
  ["non-JSON error", () => new Response("Unavailable", { status: 503 }), /HTTP 503/],
  ["network error", () => { throw new Error("Network unavailable"); }, /Network unavailable/],
]) {
  test(`metadata preview clears stale rows and can reload after ${scenario}`, async t => {
    const replies = [
      () => Response.json({ items: [{ title: "Previously visible" }], total: 51, has_more: true }),
      unavailable,
      () => Response.json({ items: [{ title: "Refreshed metadata" }], total: 1, has_more: false }),
    ].values();
    const { elements, ready, click } = setupPreview(t, { reply: () => replies.next().value() });
    await ready;
    assert.match(elements.list.innerHTML, /Previously visible/);

    await click("reload");
    assert.match(elements.list.innerHTML, message);
    assert.doesNotMatch(elements.list.innerHTML, /Previously visible|<reason>/);
    assert.match(elements.count.textContent, /Không thể tải metadata/);
    assert.equal(elements.prev.disabled, true);
    assert.equal(elements.next.disabled, true);

    await click("reload");
    assert.match(elements.list.innerHTML, /Refreshed metadata/);
    assert.equal(elements.page.textContent, "1 / 1");
  });
}

test("metadata preview ignores repeated reloads while a request is pending", async t => {
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const { elements, fetch, ready, click } = setupPreview(t, {
    reply: () => {
      started.resolve();
      return pending.promise;
    },
  });

  await started.promise;
  await click("reload");
  await click("reload");
  assert.equal(fetch.mock.callCount(), 1);
  assert.match(elements.list.innerHTML, /Đang tải metadata/);

  pending.resolve(Response.json({ items: [{ title: "Loaded once" }], total: 1 }));
  await ready;
  assert.match(elements.list.innerHTML, /Loaded once/);
});


const approvalHtml = await readFile(new URL("../admin-approval.html", import.meta.url), "utf8");
const approvalFn = await readFile(new URL(
  "../supabase/functions/hxx-admin-approval/index.ts", import.meta.url,
), "utf8");
const approvalMigration = await readFile(new URL(
  "../supabase/migrations/202612210001_hxx_admin_approval_keys.sql", import.meta.url,
), "utf8");

test("private approval page uses a per-admin key and parses", () => {
  const inline = [...approvalHtml.matchAll(/<script\b[^>]*>(.*?)<\/script>/gs)]
    .map(match => match[1]).find(script => script.includes("hxx-admin-approval"));
  assert.ok(inline);
  assert.doesNotThrow(() => new Script(inline, { filename: "admin-approval.html" }));
  assert.match(approvalHtml, /noindex,nofollow,noarchive/);
  assert.match(approvalHtml, /x-hxx-approval-key/);
  assert.doesNotMatch(approvalHtml, /signInWithPassword|localStorage\.setItem|sessionStorage\.setItem/);
});

test("approval Edge Function stores only key digests and verifies Admin identity", () => {
  assert.match(approvalFn, /crypto\.subtle\.digest\("SHA-256"/);
  assert.match(approvalFn, /auth\/v1\/admin\/users\//);
  assert.match(approvalFn, /appMeta\.role !== "admin"/);
  assert.match(approvalFn, /HXX_APPROVAL_BOOTSTRAP_SECRET/);
  assert.match(approvalFn, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.doesNotMatch(approvalFn, /const URL =/);
});

test("approval decisions remain hidden and are audited transactionally", () => {
  assert.match(approvalFn, /rpc\/hxx_apply_admin_decision/);
  assert.match(approvalMigration, /enable row level security/);
  assert.match(approvalMigration, /from anon, authenticated/);
  assert.match(approvalMigration, /publication_status = 'hidden'/);
  assert.match(approvalMigration, /playback_url = null/);
  assert.match(approvalMigration, /insert into public\.hxx_admin_approval_audit/);
});



const sitemapImporter = await readFile(new URL(
  "../supabase/functions/hxx-sitemap-import/index.ts", import.meta.url,
), "utf8");

test("sitemap importer covers all 15 video shards in bounded batches", () => {
  assert.ok(sitemapImporter.includes("Array.from({ length: 15 }"));
  assert.ok(sitemapImporter.includes("const batchSize = 250"));
  assert.ok(sitemapImporter.includes("parsed.urls.slice(urlOffset, urlOffset + batchSize)"));
});

test("safe sitemap entries without page titles remain in the hidden review queue", () => {
  assert.ok(sitemapImporter.includes("title: (input.title || titleFromUrl(input.pageUrl))"));
  assert.ok(!sitemapImporter.includes("isBlocked(title, tags) || !title"));
  assert.ok(sitemapImporter.includes('rights_status: "pending_review"'));
  assert.ok(sitemapImporter.includes('publication_status: "hidden"'));
  assert.ok(sitemapImporter.includes("playback_url: null"));
});


const sitemapAudit = await readFile(new URL("../scripts/audit-hxx-sitemaps.mjs", import.meta.url), "utf8");
const approvalPage = await readFile(new URL("../admin-approval.html", import.meta.url), "utf8");
const approvalFunction = await readFile(new URL(
  "../supabase/functions/hxx-admin-approval/index.ts", import.meta.url,
), "utf8");
const approvalKeysMigration = await readFile(new URL(
  "../supabase/migrations/202612210001_hxx_admin_approval_keys.sql", import.meta.url,
), "utf8");

test("sitemap inventory covers pages.xml and all 15 video shards", () => {
  assert.match(sitemapAudit, /name: "pages\.xml"/);
  assert.match(sitemapAudit, /length: 15/);
  assert.match(sitemapAudit, /videoEntryCount/);
  assert.match(sitemapAudit, /uniqueVideoLocations/);
  assert.match(sitemapAudit, /duplicateCount/);
});

test("private approval queue includes Telegram Hub and sitemap records only", () => {
  assert.match(approvalFunction, /source_id=in\.\(telegram-hub,external-sitemap-3lg7zcu3\)/);
  assert.match(approvalKeysMigration, /source_id in \('telegram-hub', 'external-sitemap-3lg7zcu3'\)/);
  assert.match(approvalPage, /Nguồn:/);
  assert.doesNotMatch(approvalFunction, /source_id=eq\.telegram-hub/);
});

test("metadata approval cannot publish or enable playback", () => {
  assert.match(approvalKeysMigration, /publication_status = 'hidden'/);
  assert.match(approvalKeysMigration, /playback_url = null/);
  assert.match(approvalFunction, /approve_metadata/);
});
