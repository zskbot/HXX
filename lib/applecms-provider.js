import { providerRightsStatus } from "./video-rights.js";

const PROVIDERS = [
  { id: "souavzy", name: "Souavzy", role: "primary", envKey: "APPLECMS_SOUAVZY_URL", host: "api.souavzy.vip" },
  { id: "apiyutu", name: "ApiYutu", role: "backup", envKey: "APPLECMS_APIYUTU_URL", host: "apiyutu.com" },
  { id: "lbapi9", name: "LBApi9", role: "backup", envKey: "APPLECMS_LBAPI9_URL", host: "lbapi9.com" },
  { id: "slapibf", name: "Slapibf", role: "backup", envKey: "APPLECMS_SLAPIBF_URL", host: "slapibf.com" },
  { id: "jipinvip1", name: "JipinVIP1", role: "backup", envKey: "APPLECMS_JIPINVIP1_URL", host: "jipinvip1.com" }
];
const EXCLUDED_AGE_LABEL = /(?:under[\s_-]*age|minor|loli|shota|school[\s_-]*(?:girl|boy|student)|teen[\s_-]*(?:girl|boy)|thiếu[\s_-]*niên|vị[\s_-]*thành[\s_-]*niên|học[\s_-]*sinh)/i;
const clean = (value, max = 500) => typeof value === "string" ? value.trim().slice(0, max) : "";
function registry(raw) {
  try { const value = JSON.parse(raw || "{}"); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
  catch { return {}; }
}
function validHttps(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      !url.hash && url.hostname.includes(".") && url.hostname !== "localhost" &&
      !url.hostname.endsWith(".local") && !/^(\d{1,3}\.){3}\d{1,3}$/.test(url.hostname);
  } catch { return false; }
}
function unexpired(value) {
  const timestamp = Date.parse(value || "");
  return Number.isFinite(timestamp) && timestamp > Date.now();
}
function regionsAllow(record) {
  return Array.isArray(record?.regions) && (record.regions.includes("GLOBAL") || record.regions.includes("VN"));
}
function providerApproved(record, env, providerId) {
  return record?.approved === true && record?.enabled === true &&
    Boolean(clean(record.rightsHolder)) && Boolean(clean(record.licenseReference)) &&
    validHttps(record.evidenceUrl) && validHttps(record.documentationUrl) &&
    unexpired(record.expiresAt) && regionsAllow(record) &&
    ["none", "api_key", "oauth2", "signed_request"].includes(record.authMode) &&
    (record.playbackMode === "metadata_only" || providerRightsStatus(env, providerId).streamingApproved);
}
function videoApproved(record, providerId, videoId) {
  return record?.providerId === providerId && record?.approved === true && record?.enabled === true &&
    String(record.sourceContentId || "") === String(videoId) &&
    Boolean(clean(record.rightsHolder)) && Boolean(clean(record.licenseReference)) &&
    Boolean(clean(record.creator)) && validHttps(record.sourceUrl) && validHttps(record.evidenceUrl) &&
    unexpired(record.expiresAt) && record.sourceVerified === true &&
    record.ownershipVerified === true && record.performerAgeVerified === true &&
    record.performerConsentVerified === true && Array.isArray(record.permittedUses) &&
    record.permittedUses.includes("metadata_only") && regionsAllow(record);
}
function configuredProvider(provider, env) {
  const raw = env[provider.envKey];
  if (!raw) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== provider.host ||
      url.pathname !== "/api.php/provide/vod/" || url.username || url.password ||
      url.port || url.search || url.hash) return null;
  return url;
}
export function listAppleCmsProviderStatuses(env = {}) {
  const approvals = registry(env.VIDEO_PROVIDER_RIGHTS_JSON);
  return PROVIDERS.map(provider => {
    const endpoint = configuredProvider(provider, env);
    const approved = providerApproved(approvals[provider.id], env, provider.id);
    return {
      id: provider.id, name: provider.name, role: provider.role,
      configured: Boolean(endpoint), rightsApproved: approved,
      status: !endpoint ? "NOT_CONFIGURED" : !approved ? "PENDING_RIGHTS" : "METADATA_ONLY",
      playbackEnabled: false
    };
  });
}
function mapMetadata(provider, row, approvals) {
  const videoId = clean(String(row?.vod_id ?? ""), 120);
  const title = clean(row?.vod_name, 240);
  if (!videoId || !title) return null;
  const rights = approvals[provider.id + ":" + videoId] || approvals[videoId];
  if (!videoApproved(rights, provider.id, videoId)) return null;
  const description = clean(row.vod_content, 4000) || clean(row.vod_blurb, 1000);
  if (EXCLUDED_AGE_LABEL.test([title, row.type_name, description, row.vod_actor, row.vod_director].join(" "))) return null;
  const poster = validHttps(row.vod_pic) ? new URL(row.vod_pic).href : "";
  const posterThumb = validHttps(row.vod_pic_thumb) ? new URL(row.vod_pic_thumb).href : "";
  return {
    id: provider.id + ":" + videoId, providerId: provider.id, providerName: provider.name,
    sourceContentId: videoId, title, description, poster, posterThumb,
    categoryId: Number(row.type_id) || 0, categoryName: clean(row.type_name, 120),
    year: clean(row.vod_year, 8), area: clean(row.vod_area, 100),
    language: clean(row.vod_lang, 80), duration: clean(row.vod_duration, 40),
    remarks: clean(row.vod_remarks, 160), actors: clean(row.vod_actor, 500),
    director: clean(row.vod_director, 240), score: clean(row.vod_score, 20),
    publishedAt: clean(row.vod_pubdate, 40), updatedAt: clean(row.vod_time, 40),
    views: Number(row.vod_hits) || 0, rightsStatus: "METADATA_APPROVED",
    playbackAvailable: false
  };
}
export async function listApprovedAppleCmsVideos(env, sourceId, { page = 1, limit = 20, keyword = "", categoryId = "" } = {}) {
  const provider = PROVIDERS.find(item => item.id === sourceId);
  if (!provider) throw Object.assign(new Error("Unknown provider."), { status: 404, code: "UNKNOWN_PROVIDER" });
  const endpoint = configuredProvider(provider, env);
  if (!endpoint) throw Object.assign(new Error("Provider endpoint is not configured or does not match its fixed HTTPS host allowlist."), { status: 503, code: "PROVIDER_NOT_CONFIGURED" });
  const providerRights = registry(env.VIDEO_PROVIDER_RIGHTS_JSON)[provider.id];
  if (!providerApproved(providerRights, env, sourceId)) throw Object.assign(new Error("Provider rights are pending review."), { status: 403, code: "PROVIDER_RIGHTS_PENDING" });
  const params = new URLSearchParams({ ac: "detail", pg: String(page) });
  if (categoryId) params.set("t", categoryId);
  if (keyword) params.set("wd", keyword);
  const url = new URL(endpoint);
  url.search = params.toString();
  let response;
  try {
    response = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "HXX-Provider-Adapter/1.0" }, redirect: "error", signal: AbortSignal.timeout(15000) });
  } catch {
    throw Object.assign(new Error("Provider API request failed."), { status: 502, code: "PROVIDER_UPSTREAM_ERROR" });
  }
  if (!response.ok) throw Object.assign(new Error("Provider API returned HTTP " + response.status), { status: 502, code: "PROVIDER_UPSTREAM_ERROR" });
  let payload;
  try { payload = await response.json(); } catch {
    throw Object.assign(new Error("Provider returned invalid JSON."), { status: 502, code: "PROVIDER_INVALID_JSON" });
  }
  if (Number(payload?.code) !== 1 || !Array.isArray(payload.list)) {
    throw Object.assign(new Error("Provider returned an invalid AppleCMS response."), { status: 502, code: "PROVIDER_INVALID_RESPONSE" });
  }
  const approvals = registry(env.VIDEO_VIDEO_RIGHTS_JSON);
  const items = payload.list.map(row => mapMetadata(provider, row, approvals)).filter(Boolean).slice(0, limit);
  return {
    items, page: Number(payload.page) || page, pageCount: Number(payload.pagecount) || 0,
    total: Number(payload.total) || 0, limit: Number(payload.limit) || limit,
    provider: { id: provider.id, name: provider.name, status: "METADATA_ONLY" },
    rightsGate: { policy: "deny-by-default", perVideoApprovalRequired: true, playbackEnabled: false }
  };
}
