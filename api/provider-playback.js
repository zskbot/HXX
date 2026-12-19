import { getProviderSpec, providerRightsStatus, safeHttpsUrl, streamingRightsApproved } from "../lib/video-rights.js";
import { parsePlayUrls } from "../lib/applecms-playback.js";

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ success: false, error: "Method not allowed" }); }
  const providerId = typeof req.query.sourceId === "string" ? req.query.sourceId : "";
  const videoId = typeof req.query.id === "string" ? req.query.id : "";
  const spec = getProviderSpec(providerId);
  if (!spec || !/^[A-Za-z0-9_-]{1,120}$/.test(videoId)) return res.status(400).json({ success: false, code: "INVALID_REQUEST" });
  const providerStatus = providerRightsStatus(process.env, providerId);
  if (!providerStatus.streamingApproved || !streamingRightsApproved(process.env, providerId, videoId)) {
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(403).json({ success: false, code: "STREAMING_RIGHTS_PENDING", playbackAvailable: false,
      message: "Video chưa có đủ hồ sơ quyền phát trực tuyến." });
  }
  if (!providerStatus.configured) {
    return res.status(503).json({ success: false, code: "PROVIDER_NOT_CONFIGURED", playbackAvailable: false });
  }
  const endpoint = process.env[spec.envKey];
  const url = new URL(endpoint);
  url.searchParams.set("ac", "detail");
  url.searchParams.set("ids", videoId);
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("AppleCMS HTTP " + response.status);
    const payload = await response.json();
    if (Number(payload?.code) !== 1 || !Array.isArray(payload.list)) throw new Error("Invalid AppleCMS response");
    const row = payload.list.find(item => String(item.vod_id) === videoId);
    if (!row) return res.status(404).json({ success: false, code: "VIDEO_NOT_FOUND" });
    const lines = parsePlayUrls(row.vod_play_url, row.vod_play_from).map(line => ({
      lineName: line.lineName,
      episodes: line.episodes.filter(ep => {
        if (!safeHttpsUrl(ep.url)) return false;
        const path = new URL(ep.url).pathname.toLowerCase();
        return path.endsWith(".m3u8") || path.endsWith(".mp4") || path.endsWith(".m4v");
      })
    })).filter(line => line.episodes.length);
    if (!lines.length) return res.status(422).json({ success: false, code: "NO_SUPPORTED_PLAYBACK", playbackAvailable: false });
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).json({ success: true, providerId, sourceContentId: videoId, playbackAvailable: true,
      formats: ["mp4", "hls"], lines, rightsStatus: "STREAM_APPROVED" });
  } catch (error) {
    return res.status(502).json({ success: false, code: "PROVIDER_PLAYBACK_ERROR", playbackAvailable: false,
      error: "Không lấy được dữ liệu phát từ nhà cung cấp.", detail: error.message });
  }
}
