import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const HOST = "3lg7zcu3.garymorgan3490.icu";
const BASE = `https://${HOST}/sitemaps/`;
export const SITEMAPS = [
  { name: "pages.xml", kind: "discovery" },
  ...Array.from({ length: 15 }, (_, index) => ({
    name: `videos-${index + 1}.xml`,
    kind: "video",
  })),
];

function decodeXml(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function parseSitemap(xml) {
  if (!/<(?:[\w.-]+:)?(?:urlset|sitemapindex)\b/i.test(xml)) {
    throw new Error("Response is not a sitemap XML document");
  }
  const blocks = [...xml.matchAll(/<(?:[\w.-]+:)?url(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?url\s*>/gi)];
  const childBlocks = [...xml.matchAll(/<(?:[\w.-]+:)?sitemap(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?sitemap\s*>/gi)];
  const locations = blocks.map((match) => {
    const loc = match[1].match(/<(?:[\w.-]+:)?loc(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?loc\s*>/i)?.[1]?.trim();
    return loc ? decodeXml(loc) : "";
  }).filter(Boolean);
  const childSitemaps = childBlocks.map((match) => {
    const loc = match[1].match(/<(?:[\w.-]+:)?loc(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?loc\s*>/i)?.[1]?.trim();
    return loc ? decodeXml(loc) : "";
  }).filter(Boolean);
  return { entryCount: blocks.length, locations, childSitemaps };
}

async function inspect(item) {
  const url = BASE + item.name;
  const started = Date.now();
  try {
    const response = await fetch(url, {
      redirect: "manual",
      headers: {
        accept: "application/xml,text/xml;q=0.9,*/*;q=0.5",
        "user-agent": "HXX-Sitemap-Audit/1.0",
      },
      signal: AbortSignal.timeout(20000),
    });
    if (response.status >= 300 && response.status < 400) {
      return { ...item, httpStatus: response.status, state: "redirect_blocked", entryCount: null, validHostCount: 0, invalidHostCount: 0, duplicateCount: 0, bytes: 0, durationMs: Date.now() - started };
    }
    if (!response.ok) {
      return { ...item, httpStatus: response.status, state: "http_error", error: `HTTP ${response.status}`, entryCount: null, validHostCount: 0, invalidHostCount: 0, duplicateCount: 0, bytes: 0, durationMs: Date.now() - started };
    }
    const xml = await response.text();
    const parsed = parseSitemap(xml);
    const seen = new Set();
    let duplicates = 0;
    let validHostCount = 0;
    let invalidHostCount = 0;
    for (const value of parsed.locations) {
      try {
        const parsedUrl = new URL(value);
        if (parsedUrl.protocol === "https:" && (parsedUrl.hostname === HOST || parsedUrl.hostname.endsWith("." + HOST))) validHostCount++;
        else invalidHostCount++;
      } catch { invalidHostCount++; }
      if (seen.has(value)) duplicates++;
      seen.add(value);
    }
    return {
      ...item,
      httpStatus: response.status,
      state: parsed.childSitemaps.length ? "sitemap_index" : "ok",
      entryCount: parsed.entryCount,
      locationCount: parsed.locations.length,
      locations: parsed.locations,
      validHostCount,
      invalidHostCount,
      duplicateCount: duplicates,
      childSitemapCount: parsed.childSitemaps.length,
      bytes: Buffer.byteLength(xml),
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return { ...item, httpStatus: null, state: "unreachable_or_invalid", error: error instanceof Error ? error.message : String(error), entryCount: null, validHostCount: 0, invalidHostCount: 0, duplicateCount: 0, bytes: 0, durationMs: Date.now() - started };
  }
}

async function mapLimit(items, limit, worker) {
  const output = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      output[index] = await worker(items[index]);
    }
  }));
  return output;
}

const results = await mapLimit(SITEMAPS, 4, inspect);
const videoResults = results.filter((item) => item.kind === "video");
const completeVideoShards = videoResults.filter((item) => item.state === "ok");
const allVideoEntriesKnown = completeVideoShards.length === 15;
const videoEntryCount = allVideoEntriesKnown ? videoResults.reduce((sum, item) => sum + item.entryCount, 0) : null;
const uniqueVideoLocations = allVideoEntriesKnown
  ? new Set(videoResults.flatMap((item) => item.locations || [])).size
  : null;
const report = {
  auditedAt: new Date().toISOString(),
  host: HOST,
  expectedSitemapFiles: 16,
  pagesSitemap: results.find((item) => item.name === "pages.xml"),
  videoShardCount: 15,
  videoShardsAccessible: completeVideoShards.length,
  videoEntryCount,
  uniqueVideoLocations,
  videoShardResults: videoResults,
  allSourcesAccessible: results.every((item) => item.state === "ok"),
  note: "This audit reads sitemap XML only. It does not fetch media, import records, change database rows, approve rights, publish videos, or enable playback.",
};
// Keep URL arrays out of the artifact; only counts and per-shard status are needed.
for (const item of report.videoShardResults) delete item.locations;
const out = resolve(process.argv.find((arg) => arg.startsWith("--out="))?.slice(6) || "artifacts/hxx-sitemap-audit.json");
await mkdir(dirname(out), { recursive: true });
await writeFile(out, JSON.stringify(report, null, 2) + "\n");
const rows = results.map((item) =>
  `| ${item.name} | ${item.state} | ${item.httpStatus ?? "—"} | ${item.entryCount ?? "unknown"} | ${item.duplicateCount ?? "—"} | ${item.error || "—"} |`
).join("\n");
const summary = [
  "# HXX sitemap inventory audit",
  "",
  `- Audited: ${report.auditedAt}`,
  `- Video shards reachable: ${report.videoShardsAccessible}/15`,
  `- Total video sitemap entries: ${report.videoEntryCount ?? "unknown (one or more shards unavailable)"}`,
  `- Unique video page URLs across shards: ${report.uniqueVideoLocations ?? "unknown"}`,
  "",
  "| Sitemap | State | HTTP | Entries | Duplicates in shard | Error |",
  "|---|---:|---:|---:|---:|---|",
  rows,
  "",
  "Sitemap-only audit. No database writes or publication actions were performed.",
].join("\n");
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
console.log(summary);
console.log(`JSON report: ${out}`);
