import { listAppleCmsProviderStatuses } from "./applecms-provider.js";
import { providerRightsStatus } from "./video-rights.js";

const SOURCES = {
  souavzy: { host: "api.souavzy.vip", env: "APPLECMS_SOUAVZY_URL" },
  apiyutu: { host: "apiyutu.com", env: "APPLECMS_APIYUTU_URL" },
  lbapi9: { host: "lbapi9.com", env: "APPLECMS_LBAPI9_URL" },
  slapibf: { host: "slapibf.com", env: "APPLECMS_SLAPIBF_URL" },
  jipinvip1: { host: "jipinvip1.com", env: "APPLECMS_JIPINVIP1_URL" }
};
const memoryCache = new Map();
const requestQueues = new Map();
const lastRequestAt = new Map();
const TTL = 60_000;
const str = (v, n = 500) => typeof v === "string" ? v.trim().slice(0, n) : "";
const num = v => Number.isFinite(Number(v)) ? Number(v) : 0;
const jsonObject = raw => { try { const x = JSON.parse(raw || "{}"); return x && typeof x === "object" && !Array.isArray(x) ? x : {}; } catch { return {}; } };
const https = value => { try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password && !u.port && !u.hash && !/^([0-9]{1,3}\\.){3}[0-9]{1,3}$/.test(u.hostname); } catch { return false; } };
const future = value => Number.isFinite(Date.parse(value || "")) && Date.parse(value) > Date.now();
function endpoint(env, id) {
  const spec = SOURCES[id], raw = spec && env[spec.env];
  if (!spec || !raw) throw Object.assign(new Error("Unknown or unconfigured AppleCMS provider."), { status: 503, code: "PROVIDER_NOT_CONFIGURED" });
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.hostname !== spec.host || url.pathname !== "/api.php/provide/vod/" || url.username || url.password || url.port || url.search || url.hash) {
    throw Object.assign(new Error("Provider URL does not match the fixed HTTPS allowlist."), { status: 503, code: "PROVIDER_URL_REJECTED" });
  }
  const approval = jsonObject(env.VIDEO_PROVIDER_RIGHTS_JSON)[id];
  if (!(approval?.approved === true && approval?.enabled === true && str(approval.rightsHolder) && str(approval.licenseReference) && https(approval.evidenceUrl) && https(approval.documentationUrl) && future(approval.expiresAt) && Array.isArray(approval.regions) && (approval.regions.includes("VN") || approval.regions.includes("GLOBAL")) && (approval.playbackMode === "metadata_only" || providerRightsStatus(env, id).streamingApproved))) {
    throw Object.assign(new Error("Provider rights approval is pending."), { status: 403, code: "PROVIDER_RIGHTS_PENDING" });
  }
  return url;
}
function videoAllowed(env, id, row) {
  const videoId = String(row?.vod_id ?? "");
  const rights = jsonObject(env.VIDEO_VIDEO_RIGHTS_JSON)[id + ":" + videoId] || jsonObject(env.VIDEO_VIDEO_RIGHTS_JSON)[videoId];
  return rights?.providerId === id && rights?.sourceContentId === videoId && rights?.approved === true && rights?.enabled === true &&
    str(rights.rightsHolder) && str(rights.licenseReference) && str(rights.creator) && https(rights.sourceUrl) && https(rights.evidenceUrl) &&
    future(rights.expiresAt) && rights.sourceVerified === true && rights.ownershipVerified === true &&
    rights.performerAgeVerified === true && rights.performerConsentVerified === true &&
    Array.isArray(rights.permittedUses) && rights.permittedUses.includes("metadata_only") &&
    Array.isArray(rights.regions) && (rights.regions.includes("VN") || rights.regions.includes("GLOBAL"));
}
function mapVideo(env, id, row) {
  const videoId = str(String(row?.vod_id ?? ""), 120), title = str(row?.vod_name, 240);
  if (!videoId || !title || !videoAllowed(env, id, row)) return null;
  const description = str(row.vod_content, 4000) || str(row.vod_blurb, 1000);
  if (/(?:minor|loli|shota|under[\\s_-]*age|teen[\\s_-]*(?:girl|boy)|thiếu[\\s_-]*niên|vị[\\s_-]*thành[\\s_-]*niên|học[\\s_-]*sinh)/i.test([title, row.type_name, description, row.vod_actor].join(" "))) return null;
  return { id: id + ":" + videoId, providerId: id, sourceContentId: videoId, title, description,
    poster: https(row.vod_pic) ? row.vod_pic : "", posterThumb: https(row.vod_pic_thumb) ? row.vod_pic_thumb : "",
    categoryId: num(row.type_id), parentCategoryId: num(row.type_id_1), categoryName: str(row.type_name, 120),
    year: str(row.vod_year, 8), area: str(row.vod_area, 100), language: str(row.vod_lang, 80),
    remarks: str(row.vod_remarks, 160), duration: str(row.vod_duration, 40), actors: str(row.vod_actor, 500),
    director: str(row.vod_director, 240), updatedAt: str(row.vod_time, 40), views: num(row.vod_hits),
    rightsStatus: "METADATA_APPROVED", playbackAvailable: false };
}
function cacheGet(key) { const v = memoryCache.get(key); if (!v) return null; if (v.until < Date.now()) { memoryCache.delete(key); return null; } return v.value; }
function cacheSet(key, value, ttl = TTL) { memoryCache.set(key, { value, until: Date.now() + ttl }); if (memoryCache.size > 400) for (const [k,v] of memoryCache) if (v.until < Date.now()) memoryCache.delete(k); }
async function throttledFetch(url, id) {
  const previous = requestQueues.get(id) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  requestQueues.set(id, previous.catch(() => {}).then(() => current));
  await previous.catch(() => {});
  const wait = Math.max(0, 200 - (Date.now() - (lastRequestAt.get(id) || 0)));
  if (wait) await new Promise(resolve => setTimeout(resolve, wait));
  lastRequestAt.set(id, Date.now());
  try {
    return await fetch(url, { headers: { Accept: "application/json", "User-Agent": "HXX-AppleCMS-Adapter/1.0" }, redirect: "error", signal: AbortSignal.timeout(15_000) });
  } finally { release(); }
}
async function request(url, id, retries = 1) {
  let error;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await throttledFetch(url, id);
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      if (Number(data?.code) !== 1) throw new Error("AppleCMS code is not 1");
      return data;
    } catch (e) { error = e; if (attempt < retries) await new Promise(r => setTimeout(r, 500)); }
  }
  throw Object.assign(new Error("Provider " + id + " failed after retry: " + (error?.message || "unknown")), { status: 502, code: "PROVIDER_UPSTREAM_ERROR", providerId: id });
}
function makeUrl(base, params) { const u = new URL(base); for (const [k,v] of Object.entries(params)) if (v !== "" && v != null) u.searchParams.set(k, String(v)); return u; }

export async function appleCmsCategories(env, id) {
  const base = endpoint(env, id), key = id + ":categories", hit = cacheGet(key);
  if (hit) return hit;
  const data = await request(makeUrl(base, { ac: "list" }), id);
  if (!Array.isArray(data.class)) throw Object.assign(new Error("Missing AppleCMS class[]"), { status: 502, code: "INVALID_CATEGORIES" });
  const all = data.class.map(c => ({ id: num(c.type_id), parentId: num(c.type_pid), name: str(c.type_name, 120) })).filter(c => c.id && c.name);
  const parents = new Set(all.map(c => c.parentId).filter(Boolean));
  const result = { providerId: id, categories: all.filter(c => !parents.has(c.id)) };
  cacheSet(key, result, 300_000); return result;
}
export async function appleCmsList(env, id, { page = 1, limit = 20, keyword = "", categoryId = "" } = {}) {
  const base = endpoint(env, id), url = makeUrl(base, { ac: "detail", pg: page, t: categoryId, wd: keyword });
  const key = id + ":list:" + url.search + ":limit:" + limit, hit = cacheGet(key); if (hit) return hit;
  const data = await request(url, id);
  if (!Array.isArray(data.list)) throw Object.assign(new Error("Missing AppleCMS list[]"), { status: 502, code: "INVALID_LIST" });
  const items = data.list.map(row => mapVideo(env, id, row)).filter(Boolean).slice(0, limit);
  const result = { items, page: num(data.page) || page, pageCount: num(data.pagecount), total: num(data.total), limit: num(data.limit) || limit,
    providerId: id, playbackAvailable: false, rightsGate: "metadata-only" };
  cacheSet(key, result); return result;
}
export async function appleCmsDetail(env, id, videoId) {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(String(videoId || ""))) throw Object.assign(new Error("Invalid video ID"), { status: 400, code: "INVALID_VIDEO_ID" });
  const base = endpoint(env, id), key = id + ":detail:" + videoId, hit = cacheGet(key); if (hit) return hit;
  const data = await request(makeUrl(base, { ac: "detail", ids: videoId }), id);
  if (!Array.isArray(data.list)) throw Object.assign(new Error("Missing AppleCMS detail list"), { status: 502, code: "INVALID_DETAIL" });
  const row = data.list.find(v => String(v.vod_id) === String(videoId));
  const result = row ? mapVideo(env, id, row) : null; cacheSet(key, result); return result;
}
export async function appleCmsHealth(env, { probe = true } = {}) {
  const statuses = listAppleCmsProviderStatuses(env);
  return Promise.all(statuses.map(async status => {
    if (!status.configured || !status.rightsApproved || !probe) return { ...status, health: status.configured ? "NOT_PROBED" : "OFFLINE" };
    try { const data = await request(makeUrl(endpoint(env, status.id), { ac: "list" }), status.id, 0);
      return { ...status, health: Array.isArray(data.class) ? "HEALTHY" : "DEGRADED", checkedAt: new Date().toISOString() };
    } catch (e) { return { ...status, health: "UNHEALTHY", errorCode: e.code || "PROVIDER_ERROR", checkedAt: new Date().toISOString() }; }
  }));
}
