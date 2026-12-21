import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
const SOURCE_ID = "external-sitemap-3lg7zcu3";
const SOURCE_HOST = "3lg7zcu3.garymorgan3490.icu";
const SITEMAPS = Array.from({ length: 15 }, (_, i) => "https://3lg7zcu3.garymorgan3490.icu/sitemaps/videos-" + (i + 1) + ".xml");
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json"
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: cors });
const now = () => new Date().toISOString();

async function adminUser(req: Request) {
  const authorization = req.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) return null;
  const response = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: ANON_KEY, Authorization: authorization }
  });
  if (!response.ok) return null;
  const user = await response.json();
  const meta = user.app_metadata || {};
  return meta.role === "admin" || (Array.isArray(meta.roles) && meta.roles.includes("admin")) ? user : null;
}

async function rest(path: string, init: RequestInit = {}) {
  const response = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      "Content-Type": "application/json",
      ...(init.headers || {})
    }
  });
  const body = await response.text();
  let data: any = null;
  try { data = body ? JSON.parse(body) : null; } catch { data = { message: body }; }
  if (!response.ok) throw new Error(data?.message || data?.hint || ("Database HTTP " + response.status));
  return { data, response };
}

function allowedUrl(value: string, base?: string) {
  try {
    const url = base ? new URL(value, base) : new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password ||
        !(host === SOURCE_HOST || host.endsWith("." + SOURCE_HOST))) return null;
    // Stable identity for source_id + external_id: ignore fragments and
    // tracking parameters, normalize host/default port/path and query order.
    url.hostname = host;
    url.port = "";
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.*|fbclid|gclid|ref|source|campaign)$/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\\/+$/, "");
    return url.toString();
  } catch { return null; }
}

function localText(node: Element | null, name: string) {
  if (!node) return "";
  const found = node.getElementsByTagNameNS("*", name)[0];
  return found?.textContent?.trim() || "";
}

function parseXml(xml: string) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (!doc || doc.getElementsByTagName("parsererror").length) throw new Error("Sitemap XML không hợp lệ.");
  const urls = [...doc.getElementsByTagNameNS("*", "url")];
  const children = [...doc.getElementsByTagNameNS("*", "sitemap")]
    .map((node) => localText(node, "loc")).filter(Boolean);
  return { urls, children };
}

async function fetchText(url: string, timeout = 15000) {
  const response = await fetch(url, {
    redirect: "manual",
    headers: { Accept: "application/xml,text/xml,text/html;q=0.9,*/*;q=0.5", "User-Agent": "HXX-Sitemap-Importer/1.0" },
    signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) throw new Error("Nguồn trả HTTP " + response.status);
  if (response.status >= 300 && response.status < 400) throw new Error("Nguồn chuyển hướng; đã dừng để tránh theo redirect ngoài allowlist.");
  return await response.text();
}

async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]);
    }
  }));
  return results;
}

function titleFromUrl(url: string) {
  try {
    const segment = new URL(url).pathname.split("/").filter(Boolean).pop() || "Video chưa có tiêu đề";
    const decoded = decodeURIComponent(segment).replace(/\.(html?|php)$/i, "");
    return decoded.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 240) || "Video chưa có tiêu đề";
  } catch { return "Video chưa có tiêu đề"; }
}

function safeImage(value: string, pageUrl: string) {
  if (!value) return null;
  try {
    const url = new URL(value, pageUrl);
    if (url.protocol !== "https:") return null;
    return url.toString().slice(0, 2000);
  } catch { return null; }
}

async function pageFallback(pageUrl: string) {
  try {
    const html = await fetchText(pageUrl, 5000);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const meta = (selector: string) => doc.querySelector(selector)?.getAttribute("content")?.trim() || "";
    const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute("href") || "";
    const canonicalUrl = canonical ? allowedUrl(canonical, pageUrl) : null;
    const title = doc.querySelector("h1.watch-title")?.textContent?.trim()
      || doc.querySelector('.breadcrumbs [aria-current="page"]')?.textContent?.trim()
      || meta('meta[property="og:title"]') || meta('meta[name="twitter:title"]')
      || doc.querySelector("title")?.textContent?.trim() || "";
    // Read only the poster attribute; never read/store the video element's src.
    const posterAttr = doc.querySelector("video#media[poster]")?.getAttribute("poster")
      || doc.querySelector("video[poster]")?.getAttribute("poster") || "";
    const poster = safeImage(posterAttr || meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]'), pageUrl);
    const description = meta('meta[property="og:description"]') || meta('meta[name="description"]')
      || doc.querySelector(".watch-description")?.textContent?.trim() || "";
    const fact = (label: string) => {
      for (const row of [...doc.querySelectorAll(".watch-facts > div")]) {
        if (row.querySelector("dt")?.textContent?.trim() === label) return row.querySelector("dd")?.textContent?.trim() || "";
      }
      return "";
    };
    const published = meta('meta[property="article:published_time"]') || meta('meta[name="date"]') || fact("发布时间");
    const durationText = fact("时长");
    const durationParts = durationText.split(":").map(Number);
    const durationFromText = durationParts.length === 2 && durationParts.every(Number.isFinite)
      ? durationParts[0] * 60 + durationParts[1]
      : durationParts.length === 3 && durationParts.every(Number.isFinite)
        ? durationParts[0] * 3600 + durationParts[1] * 60 + durationParts[2] : null;
    const durationMeta = Number(meta('meta[property="video:duration"]'));
    const duration = Number.isFinite(durationMeta) && durationMeta > 0 ? Math.floor(durationMeta) : durationFromText;
    const views = Number(doc.querySelector(".watch-views strong")?.textContent?.replace(/[^0-9]/g, "") || 0);
    const tags = [...doc.querySelectorAll(".watch-tags a")].map((a) => a.textContent?.trim() || "").filter(Boolean).slice(0, 30);
    return { canonicalUrl, title, poster, description, published, duration, views, tags };
  } catch {
    return { canonicalUrl: null, title: "", poster: null, description: "", published: "", duration: null, views: 0, tags: [] };
  }
}

const BLOCKED_CONTENT_TERMS = ["未成年","未满18","小学生","中学生","初中","高中","学生","学妹","学姐","校花","学生妹","校服","幼女","萝莉","儿童","小孩","孩子","少女","幼师","女儿","妹妹","表妹","强奸","迷奸","轮奸","强迫","强制","强上","侵犯","偷拍","迷药","下药","昏迷","非自愿","不自愿","强行","灌醉","灌药","被下药","暴力","虐待","威胁","胁迫","睡着","无意识"];
function isBlocked(title: string, tags: string[]) {
  const searchable = (title + " " + tags.join(" ")).toLowerCase();
  return BLOCKED_CONTENT_TERMS.some((term) => searchable.includes(term.toLowerCase()));
}

async function parseEntry(node: Element, sitemapUrl: string) {
  const rawLoc = localText(node, "loc");
  const pageUrl = allowedUrl(rawLoc);
  if (!pageUrl) return null;
  const videoNode = node.getElementsByTagNameNS("*", "video")[0] || null;
  let title = localText(videoNode, "title") || localText(node, "title");
  let description = localText(videoNode, "description") || "";
  let poster = safeImage(localText(videoNode, "thumbnail_loc"), pageUrl);
  const publication = localText(videoNode, "publication_date") || localText(node, "lastmod");
  const durationRaw = Number(localText(videoNode, "duration"));
  let viewsRaw = Number(localText(videoNode, "view_count"));
  let tags = [...(videoNode?.getElementsByTagNameNS("*", "tag") || [])]
    .map((tag) => tag.textContent?.trim() || "").filter(Boolean).slice(0, 20);

  let canonicalUrl = pageUrl;
  let completeness = "sitemap";
  if (!title || !poster) {
    const fallback = await pageFallback(pageUrl);
    title = title || fallback.title;
    description = description || fallback.description;
    poster = poster || fallback.poster;
    canonicalUrl = fallback.canonicalUrl || pageUrl;
    viewsRaw = viewsRaw || fallback.views || 0;
    tags = [...new Set([...tags, ...(fallback.tags || [])])].slice(0, 30);
    if (isBlocked(title, tags)) return null;
    if (fallback.duration && !(durationRaw > 0)) {
      // use the page duration only when the sitemap does not provide one
    }
    if (!publication && fallback.published) {
      // the page date is retained in metadata below
    }
    completeness = title && poster ? "sitemap+page" : (title || poster ? "partial" : "url_only");
    const finalDuration = durationRaw > 0 ? Math.floor(durationRaw) : fallback.duration;
    return buildRecord({ pageUrl, canonicalUrl, sitemapUrl, title, description, poster, publication: publication || fallback.published, duration: finalDuration, viewsRaw, tags, completeness });
  }
  if (isBlocked(title, tags)) return null;
  return buildRecord({ pageUrl, canonicalUrl, sitemapUrl, title, description, poster, publication, duration: durationRaw > 0 ? Math.floor(durationRaw) : null, viewsRaw, tags, completeness });
}

function buildRecord(input: {
  pageUrl: string; canonicalUrl: string; sitemapUrl: string; title: string; description: string;
  poster: string | null; publication: string; duration: number | null; viewsRaw: number; tags: string[]; completeness: string;
}) {
  const canonical = allowedUrl(input.canonicalUrl) || input.pageUrl;
  const parsedDate = input.publication ? Date.parse(input.publication) : NaN;
  const sourceUpdatedAt = Number.isFinite(parsedDate) ? new Date(parsedDate).toISOString() : null;
  const year = sourceUpdatedAt ? new Date(sourceUpdatedAt).getUTCFullYear() : null;
  const views = Number.isFinite(input.viewsRaw) && input.viewsRaw >= 0 ? Math.floor(input.viewsRaw) : 0;
  const duration = input.duration && input.duration > 0 && input.duration < 86400 ? Math.floor(input.duration) : null;
  return {
    source_id: SOURCE_ID,
    external_id: canonical,
    title: (input.title || titleFromUrl(input.pageUrl)).trim().slice(0, 500),
    description: (input.description || "").slice(0, 10000),
    category: "Chưa phân loại",
    release_year: year && year >= 1880 && year <= 2200 ? year : null,
    duration_seconds: duration,
    view_count: views,
    poster_url: input.poster,
    playback_url: null,
    rights_status: "pending_review",
    publication_status: "hidden",
    source_updated_at: sourceUpdatedAt,
    last_seen_at: now(),
    updated_at: now(),
    metadata: {
      source_page_url: input.pageUrl,
      source_sitemap_url: input.sitemapUrl,
      import_method: "sitemap_metadata_only",
      metadata_completeness: input.completeness,
      video_tags: input.tags,
      source_published_at: input.publication || null
    }
  };
}

async function exactCount(path: string) {
  const result = await rest(path, { headers: { Prefer: "count=exact", Range: "0-0" } });
  const range = result.response.headers.get("content-range") || "";
  const match = range.match(/\/(\d+)$/);
  return match ? Number(match[1]) : (result.data || []).length;
}

async function summary() {
  const jobsResult = await rest("hxx_import_jobs?select=id,source_id,status,cursor,fetched_count,staged_count,duplicate_count,rejected_count,last_error,started_at,finished_at,updated_at&source_id=eq." + encodeURIComponent(SOURCE_ID) + "&order=updated_at.desc&limit=20");
  const catalogCount = await exactCount("hxx_source_catalog?select=id&source_id=eq." + encodeURIComponent(SOURCE_ID));
  const pendingCount = await exactCount("hxx_source_catalog?select=id&source_id=eq." + encodeURIComponent(SOURCE_ID) + "&rights_status=eq.pending_review");
  const totals = (jobsResult.data || []).reduce((a: any, j: any) => ({
    fetched: a.fetched + Number(j.fetched_count || 0),
    staged: a.staged + Number(j.staged_count || 0),
    duplicates: a.duplicates + Number(j.duplicate_count || 0),
    errors: a.errors + Number(j.rejected_count || 0)
  }), { fetched: 0, staged: 0, duplicates: 0, errors: 0 });
  const latest = jobsResult.data?.[0];
  const total = Number(latest?.cursor?.total_count);
  const remaining = Number.isFinite(total) && total >= 0 ? Math.max(0, total - Number(latest?.fetched_count || 0)) : (latest?.status === "completed" ? 0 : null);
  return { jobs: jobsResult.data || [], catalog_count: catalogCount, pending_review: pendingCount, totals, remaining, source_id: SOURCE_ID };
}

async function startJob() {
  const existing = await rest("hxx_import_jobs?select=id,status,cursor,fetched_count,staged_count,duplicate_count,rejected_count&source_id=eq." + encodeURIComponent(SOURCE_ID) + "&status=in.(queued,running,paused)&order=updated_at.desc&limit=1");
  if (existing.data?.[0]) {
    const job = existing.data[0];
    if (job.status === "paused") await rest("hxx_import_jobs?id=eq." + job.id, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status: "running", updated_at: now() }) });
    return { ...job, status: "running", resumed: true };
  }

  const counts = await mapLimit(SITEMAPS, 6, async (url) => {
    try {
      const parsed = parseXml(await fetchText(url, 12000));
      return parsed.urls.length;
    } catch { return null; }
  });
  const totalCount = counts.every((n) => n !== null) ? counts.reduce((sum: number, n: number | null) => sum + Number(n || 0), 0) : null;
  const created = await rest("hxx_import_jobs", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify([{
      source_id: SOURCE_ID,
      status: "running",
      cursor: { sitemap_urls: SITEMAPS, sitemap_index: 0, url_offset: 0, sitemap_counts: counts, total_count: totalCount },
      fetched_count: 0, staged_count: 0, duplicate_count: 0, rejected_count: 0,
      started_at: now(), updated_at: now()
    }])
  });
  const job = created.data?.[0];
  if (!job?.id) throw new Error("Không tạo được tác vụ nhập sitemap.");
  return { id: job.id, status: "running", cursor: job.cursor, resumed: false };
}

async function stepJob(jobId: string) {
  const selected = await rest("hxx_import_jobs?id=eq." + encodeURIComponent(jobId) + "&source_id=eq." + encodeURIComponent(SOURCE_ID) + "&select=*");
  const job = selected.data?.[0];
  if (!job) throw new Error("Không tìm thấy job sitemap.");
  if (job.status === "completed") return { done: true, job_id: jobId };
  if (job.status === "paused") return { paused: true, job_id: jobId };
  const cursor = job.cursor || {};
  const sitemapUrls: string[] = cursor.sitemap_urls || SITEMAPS;
  let sitemapIndex = Number(cursor.sitemap_index || 0);
  let urlOffset = Number(cursor.url_offset || 0);
  if (sitemapIndex >= sitemapUrls.length) {
    await rest("hxx_import_jobs?id=eq." + jobId, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status: "completed", finished_at: now(), updated_at: now() }) });
    return { done: true, job_id: jobId };
  }

  const sitemapUrl = sitemapUrls[sitemapIndex];
  const xml = await fetchText(sitemapUrl);
  const parsed = parseXml(xml);
  if (parsed.urls.length === 0 && parsed.children.length > 0) {
    const allowedChildren = parsed.children.map((url) => allowedUrl(url)).filter(Boolean) as string[];
    const merged = [...new Set([...sitemapUrls, ...allowedChildren])];
    const nextIndex = sitemapIndex + 1;
    const nextCursor = { ...cursor, sitemap_urls: merged, sitemap_index: nextIndex, url_offset: 0, total_count: null };
    await rest("hxx_import_jobs?id=eq." + jobId, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ cursor: nextCursor, updated_at: now() }) });
    return { job_id: jobId, fetched: 0, staged: 0, duplicates: 0, rejected: 0, remaining: null, next_sitemap: nextIndex };
  }

  const batchSize = 250;
  const batch = parsed.urls.slice(urlOffset, urlOffset + batchSize);
  if (!batch.length) {
    const nextIndex = sitemapIndex + 1;
    const done = nextIndex >= sitemapUrls.length;
    const nextCursor = { ...cursor, sitemap_index: nextIndex, url_offset: 0 };
    await rest("hxx_import_jobs?id=eq." + jobId, {
      method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ cursor: nextCursor, status: done ? "completed" : "running", finished_at: done ? now() : null, updated_at: now() })
    });
    return { job_id: jobId, fetched: 0, staged: 0, duplicates: 0, rejected: 0, done, remaining: done ? 0 : null };
  }

  const records = await mapLimit(batch, 24, async (node) => {
    try { return await parseEntry(node, sitemapUrl); } catch { return null; }
  });
  const valid = records.filter(Boolean) as any[];
  const rejected = records.length - valid.length;
  let inserted = 0;
  if (valid.length) {
    const result = await rest("hxx_source_catalog?on_conflict=source_id,external_id", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify(valid)
    });
    inserted = Array.isArray(result.data) ? result.data.length : 0;
  }
  const duplicates = Math.max(0, valid.length - inserted);
  const nextOffset = urlOffset + batch.length;
  const sitemapDone = nextOffset >= parsed.urls.length;
  const nextIndex = sitemapDone ? sitemapIndex + 1 : sitemapIndex;
  const done = nextIndex >= sitemapUrls.length;
  const nextCursor = {
    ...cursor,
    sitemap_index: nextIndex,
    url_offset: sitemapDone ? 0 : nextOffset,
    total_count: cursor.total_count ?? null
  };
  const patch = {
    status: done ? "completed" : "running",
    cursor: nextCursor,
    fetched_count: Number(job.fetched_count || 0) + batch.length,
    staged_count: Number(job.staged_count || 0) + inserted,
    duplicate_count: Number(job.duplicate_count || 0) + duplicates,
    rejected_count: Number(job.rejected_count || 0) + rejected,
    last_error: rejected ? rejected + " URL không hợp lệ hoặc không đọc được." : null,
    finished_at: done ? now() : null,
    updated_at: now()
  };
  await rest("hxx_import_jobs?id=eq." + jobId, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch) });
  const total = Number(cursor.total_count);
  const remaining = Number.isFinite(total) && total >= 0 ? Math.max(0, total - Number(patch.fetched_count)) : (done ? 0 : null);
  return { job_id: jobId, fetched: batch.length, staged: inserted, duplicates, rejected, done, remaining, sitemap_index: nextIndex, url_offset: nextCursor.url_offset };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (!SUPABASE_URL || !SERVICE_KEY || !ANON_KEY) return json({ error: "Thiếu cấu hình Supabase." }, 503);
  const user = await adminUser(req);
  if (!user) return json({ error: "Tài khoản chưa có quyền admin trong app_metadata." }, 403);
  try {
    if (req.method === "GET") return json(await summary());
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");
    if (action === "pending") {
      const offset = Math.max(0, Math.floor(Number(body.offset || 0)));
      const result = await rest("hxx_source_catalog?select=id,title,description,category,release_year,duration_seconds,poster_url,source_updated_at,metadata,created_at&source_id=eq." + encodeURIComponent(SOURCE_ID) + "&rights_status=eq.pending_review&order=created_at.desc&limit=50", { headers: { Prefer: "count=exact", Range: offset + "-" + (offset + 49) } });
      const range = result.response.headers.get("content-range") || "";
      const match = range.match(/\/(\d+)$/);
      return json({ items: result.data || [], source_id: SOURCE_ID, offset, total: match ? Number(match[1]) : null });
    }
    if (action === "review") {
      const id = String(body.id || "");
      const decision = String(body.decision || "");
      if (!id) return json({ error: "Thiếu mã bản ghi." }, 400);
      const selected = await rest("hxx_source_catalog?id=eq." + encodeURIComponent(id) + "&source_id=eq." + encodeURIComponent(SOURCE_ID) + "&select=id,rights_status");
      if (!selected.data?.[0] || selected.data[0].rights_status !== "pending_review") return json({ error: "Bản ghi không còn ở hàng chờ duyệt." }, 409);
      if (decision === "reject") {
        await rest("hxx_source_catalog?id=eq." + encodeURIComponent(id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ rights_status: "rejected", publication_status: "hidden", playback_url: null, reviewed_at: now(), reviewed_by: user.id, updated_at: now() }) });
        return json({ ok: true, decision });
      }
      if (decision !== "metadata") return json({ error: "Quyết định duyệt không hợp lệ." }, 400);
      const rightsHolder = String(body.rights_holder || "").trim().slice(0, 240);
      const licenseReference = String(body.license_reference || "").trim().slice(0, 240);
      const evidenceUrl = String(body.rights_evidence_url || "").trim();
      if (!rightsHolder || !licenseReference || !/^https:\/\//i.test(evidenceUrl) || body.performer_age_verified !== true || body.performer_consent_verified !== true) {
        return json({ error: "Cần chủ sở hữu quyền, mã giấy phép, bằng chứng HTTPS và xác nhận đủ tuổi/đồng thuận." }, 400);
      }
      await rest("hxx_source_catalog?id=eq." + encodeURIComponent(id), { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
        rights_status: "approved_metadata", publication_status: "published", playback_url: null,
        rights_holder: rightsHolder, license_reference: licenseReference, rights_evidence_url: evidenceUrl,
        performer_age_verified: true, performer_consent_verified: true,
        reviewed_at: now(), reviewed_by: user.id, updated_at: now()
      }) });
      return json({ ok: true, decision });
    }
    if (action === "start") return json(await startJob());
    if (action === "pause") {
      const id = String(body.job_id || "");
      if (!id) return json({ error: "Thiếu job_id." }, 400);
      await rest("hxx_import_jobs?id=eq." + encodeURIComponent(id) + "&source_id=eq." + encodeURIComponent(SOURCE_ID), {
        method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status: "paused", updated_at: now() })
      });
      return json({ paused: true, job_id: id });
    }
    if (action === "step") {
      const id = String(body.job_id || "");
      if (!id) return json({ error: "Thiếu job_id." }, 400);
      return json(await stepJob(id));
    }
    return json({ error: "Action không hợp lệ." }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Lỗi nhập sitemap." }, 500);
  }
});
