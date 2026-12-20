import test from "node:test";
import assert from "node:assert/strict";
import { providerRightsStatus, streamingRightsApproved, safeHttpsUrl } from "../lib/video-rights.js";
import { listAppleCmsProviderStatuses } from "../lib/applecms-provider.js";
import { appleCmsDetail } from "../lib/applecms-provider-extended.js";
import playback from "../api/provider-playback.js";

const provider = {
  approved: true, enabled: true, rightsHolder: "Rights Holder", licenseReference: "LIC-001",
  evidenceUrl: "https://rights.example/evidence", documentationUrl: "https://rights.example/docs",
  expiresAt: "2099-01-01T00:00:00Z", regions: ["VN"], streamingApproved: true,
  streamingRightsReference: "STREAM-001", streamingEvidenceUrl: "https://rights.example/stream",
  playbackMode: "metadata_and_stream", authMode: "none"
};
const video = {
  providerId: "souavzy", sourceContentId: "123", approved: true, enabled: true,
  rightsHolder: "Rights Holder", licenseReference: "LIC-001", creator: "Creator",
  sourceUrl: "https://api.souavzy.vip/video/123", evidenceUrl: "https://rights.example/video/123",
  expiresAt: "2099-01-01T00:00:00Z", sourceVerified: true, ownershipVerified: true,
  performerAgeVerified: true, performerConsentVerified: true, regions: ["VN"],
  permittedUses: ["metadata_only", "stream"], streamingApproved: true,
  streamingRightsReference: "STREAM-VID-123", streamingEvidenceUrl: "https://rights.example/video-stream/123"
};
const env = {
  APPLECMS_SOUAVZY_URL: "https://api.souavzy.vip/api.php/provide/vod/",
  VIDEO_PROVIDER_RIGHTS_JSON: JSON.stringify({ souavzy: provider }),
  VIDEO_VIDEO_RIGHTS_JSON: JSON.stringify({ "souavzy:123": video })
};
test("all five providers remain pending without rights evidence", () => {
  const statuses = ["souavzy","apiyutu","lbapi9","slapibf","jipinvip1"].map(id => providerRightsStatus({}, id));
  assert.ok(statuses.every(s => !s.streamingApproved && !s.playbackEnabled));
});
test("streaming requires both provider and per-video streaming approval", () => {
  assert.equal(streamingRightsApproved(env, "souavzy", "123"), true);
  const metadataOnly = { ...env, VIDEO_VIDEO_RIGHTS_JSON: JSON.stringify({ "souavzy:123": { ...video, permittedUses: ["metadata_only"], streamingApproved: false } }) };
  assert.equal(streamingRightsApproved(metadataOnly, "souavzy", "123"), false);
});
test("rejects unsafe or non-HTTPS media URLs", () => {
  assert.equal(safeHttpsUrl("https://cdn.example/video.mp4"), true);
  assert.equal(safeHttpsUrl("http://cdn.example/video.mp4"), false);
  assert.equal(safeHttpsUrl("https://user:pass@cdn.example/video.mp4"), false);
  assert.equal(safeHttpsUrl("https://127.0.0.1/video.mp4"), false);
});

test("serves approved playback only through the playback API and configured host", async t => {
  const original = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const url = "https://cdn.example/video.m3u8?token=a$b";
  const upstream = t.mock.method(globalThis, "fetch", async request => {
    assert.equal(request.origin, "https://api.souavzy.vip");
    assert.equal(request.searchParams.get("ids"), "123");
    return Response.json({ code: 1, list: [{
      vod_id: 123, vod_name: "Approved fixture", vod_play_from: "Main",
      vod_play_url: `HD$${url}#Blocked$https://127.0.0.1/video.mp4`
    }] });
  });
  async function getPlayback() {
    const res = {
      setHeader() {},
      status(code) { this.code = code; return this; },
      json(body) { return { code: this.code, body }; }
    };
    return playback({ method: "GET", query: { sourceId: "souavzy", id: "123" } }, res);
  }
  Object.assign(process.env, env, { VIDEO_VIDEO_RIGHTS_JSON: "{}" });
  assert.equal((await getPlayback()).code, 403);
  Object.assign(process.env, env, { APPLECMS_SOUAVZY_URL: "https://wrong.example/api.php/provide/vod/" });
  assert.equal((await getPlayback()).code, 503);
  assert.equal(upstream.mock.callCount(), 0);

  Object.assign(process.env, env);
  assert.equal(listAppleCmsProviderStatuses(env).find(p => p.id === "souavzy").rightsApproved, true);
  const detail = await appleCmsDetail(env, "souavzy", "123");
  assert.equal(detail.playbackAvailable, false);
  assert.ok(!JSON.stringify(detail).includes("cdn.example"));
  const result = await getPlayback();
  assert.equal(result.code, 200);
  assert.deepEqual(result.body.lines, [{ lineName: "Main", episodes: [{ index: 0, name: "HD", url }] }]);
});
