export function parsePlayUrls(raw, playFrom = "") {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const names = String(playFrom || "").split("$$$");
  return raw.split("$$$").map((line, lineIndex) => ({
    lineName: names[lineIndex] || `线路${lineIndex + 1}`,
    episodes: line.split("#").filter(Boolean).map((segment, index) => {
      // Split at the URL boundary so "$" in a label or signed URL is kept.
      const pos = /^(?:https?|ftp):\/\//i.test(segment) ? -1 : segment.search(/\$https?:\/\//i);
      const name = pos >= 0 ? segment.slice(0, pos) : "";
      const url = pos >= 0 ? segment.slice(pos + 1) : segment;
      return { index, name: name || `第 ${index + 1} 集`, url };
    }).filter(episode => /^https:\/\//i.test(episode.url))
  })).filter(line => line.episodes.length);
}
export function isHlsUrl(url) { return /\.m3u8(?:$|[?#])/i.test(String(url || "")); }
export class HxxHlsPlayer {
  constructor(video, status, controls = {}) {
    this.video = video; this.status = status; this.controls = controls;
    this.hls = null; this.timeout = null; this.sources = []; this.sourceIndex = 0; this.episodeIndex = 0;
    this.onError = () => this.fail("Trình duyệt không tải được video.");
    this.video.addEventListener("error", this.onError);
  }
  destroy() {
    clearTimeout(this.timeout);
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    this.video.pause(); this.video.onloadeddata = null; this.video.onerror = null; this.video.removeAttribute("src"); this.video.load();
  }
  dispose() { this.destroy(); this.video.removeEventListener("error", this.onError); }
  setSources(lines, approved = false) {
    if (!approved) { this.status.textContent = "Phát video đang khóa: chưa xác minh quyền phân phối."; return; }
    this.sources = Array.isArray(lines) ? lines : [];
    this.sourceIndex = 0; this.episodeIndex = 0; this.playCurrent();
  }
  playCurrent() {
    clearTimeout(this.timeout);
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    const episode = this.sources[this.sourceIndex]?.episodes?.[this.episodeIndex];
    if (!episode || !/^https:\/\//i.test(episode.url)) { this.fail("Không có tuyến phát hợp lệ."); return; }
    this.video.pause(); this.video.removeAttribute("src"); this.video.load();
    this.status.textContent = "Đang tải " + episode.name + "…";
    const url = episode.url;
    this.timeout = setTimeout(() => { if (this.video.readyState < 2) this.fail("Nguồn phát quá thời gian chờ."); }, 12_000);
    if (isHlsUrl(url) && window.Hls && window.Hls.isSupported()) {
      this.hls = new window.Hls({ manifestLoadingTimeOut: 10_000, fragLoadingTimeOut: 10_000 });
      this.hls.attachMedia(this.video); this.hls.loadSource(url);
      this.hls.on(window.Hls.Events.ERROR, (_event, data) => { if (data.fatal) this.fail("Nguồn HLS bị lỗi."); });
    } else if (!isHlsUrl(url) || this.video.canPlayType("application/vnd.apple.mpegurl")) {
      this.video.src = url;
    } else { this.fail("Thiết bị không hỗ trợ HLS."); }
    this.video.onloadeddata = () => { clearTimeout(this.timeout); this.status.textContent = "Đã tải video."; };
  }
  fail(message) {
    clearTimeout(this.timeout); this.status.textContent = message;
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    if (this.sources.length > this.sourceIndex + 1) this.controls.offerLine?.(() => { this.sourceIndex++; this.playCurrent(); });
  }
  nextLine() { if (this.sourceIndex + 1 < this.sources.length) { this.sourceIndex++; this.playCurrent(); } }
  playLine(index) { if (index >= 0 && index < this.sources.length) { this.sourceIndex = index; this.episodeIndex = 0; this.playCurrent(); } }
  playEpisode(index) { this.episodeIndex = index; this.playCurrent(); }
}
