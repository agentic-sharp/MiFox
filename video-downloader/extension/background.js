const tabVideos = new Map();
const tabSeenUrls = new Map();

function getSeen(tabId) {
  if (!tabSeenUrls.has(tabId)) tabSeenUrls.set(tabId, new Set());
  return tabSeenUrls.get(tabId);
}

function updateBadge(tabId) {
  const list = tabVideos.get(tabId) || [];
  const text = list.length > 0 ? String(list.length) : "";
  browser.browserAction.setBadgeText({ tabId, text }).catch(() => {});
  browser.browserAction.setBadgeBackgroundColor({ tabId, color: "#ff7139" }).catch(() => {});
}

function addVideo(tabId, item) {
  if (tabId < 0 || !item || !item.url) return;
  if (!tabVideos.has(tabId)) tabVideos.set(tabId, []);
  const list = tabVideos.get(tabId);
  const key = item.dedupeKey || item.url;
  if (list.some(v => (v.dedupeKey || v.url) === key)) return;
  list.push(item);
  list.sort((a, b) => (b.height || 0) - (a.height || 0));
  updateBadge(tabId);
}

function parseAttrs(str) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    attrs[m[1]] = m[3] !== undefined ? m[3] : m[4];
  }
  return attrs;
}

async function parseHlsMaster(tabId, masterUrl, fallbackTitle, referer) {
  const seen = getSeen(tabId);
  if (seen.has(masterUrl)) return;
  seen.add(masterUrl);

  try {
    const resp = await fetch(masterUrl, { credentials: "include" });
    if (!resp.ok) return;
    const text = await resp.text();
    if (!text.includes("#EXT-X-STREAM-INF")) return;

    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const audioByGroup = {};

    for (const line of lines) {
      if (line.startsWith("#EXT-X-MEDIA:")) {
        const a = parseAttrs(line.slice("#EXT-X-MEDIA:".length));
        if (a.TYPE === "AUDIO" && a["GROUP-ID"] && a.URI) {
          if (!audioByGroup[a["GROUP-ID"]] || a.DEFAULT === "YES") {
            audioByGroup[a["GROUP-ID"]] = new URL(a.URI, masterUrl).href;
          }
        }
      }
    }

    let title = fallbackTitle || "video";
    try {
      const tab = await browser.tabs.get(tabId);
      if (tab && tab.title) {
        title = tab.title.replace(/\s+(on|[-|])\s+Vimeo$/i, "").trim() || title;
      }
    } catch (_) {}

    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith("#EXT-X-STREAM-INF:")) continue;
      const attrs = parseAttrs(lines[i].slice("#EXT-X-STREAM-INF:".length));
      const nextUri = lines[i + 1];
      if (!nextUri || nextUri.startsWith("#")) continue;

      const videoUrl = new URL(nextUri, masterUrl).href;
      const audioUrl = attrs.AUDIO ? audioByGroup[attrs.AUDIO] : undefined;
      const res = attrs.RESOLUTION || "";
      const height = res.includes("x") ? parseInt(res.split("x")[1], 10) || 0 : 0;
      const codecs = attrs.CODECS || "";
      const codecLabel = codecs.includes("avc1")
        ? "H.264"
        : codecs.includes("av01")
        ? "AV1"
        : codecs.includes("hev1") || codecs.includes("hvc1")
        ? "HEVC"
        : "HLS";
      const codecTag = codecLabel === "HLS" ? "mp4 file" : `${codecLabel} codec in mp4 file`;
      const quality = height ? `${height}p (${codecTag})` : codecTag;

      addVideo(tabId, {
        url: videoUrl,
        audioUrl,
        referer,
        title,
        quality,
        height,
        kind: "hls",
        dedupeKey: `hls:${height}:${codecLabel}`,
      });
    }
  } catch (e) {
    console.warn("MiFox Video Downloader: HLS parse failed", e);
  }
}

async function fetchVimeoConfig(tabId, configUrl, referer) {
  const seen = getSeen(tabId);
  if (seen.has(configUrl)) return;
  seen.add(configUrl);
  try {
    const resp = await fetch(configUrl, { credentials: "include" });
    if (!resp.ok) return;
    const data = await resp.json();
    const title = (data.video && data.video.title) || "vimeo-video";
    const files = (data.request && data.request.files) || {};

    if (Array.isArray(files.progressive)) {
      for (const p of files.progressive) {
        if (!p.url) continue;
        addVideo(tabId, {
          url: p.url,
          title,
          quality: `${p.quality || (p.height ? `${p.height}p` : "MP4")} (Direct MP4)`,
          height: p.height || 0,
          kind: "mp4",
          dedupeKey: `mp4:${p.height || p.url}`,
        });
      }
    }

    if (files.hls && files.hls.cdns) {
      const firstCdn = Object.values(files.hls.cdns).find(c => c && c.url);
      if (firstCdn) {
        parseHlsMaster(tabId, firstCdn.url, title, referer);
      }
    }
  } catch (e) {
    console.warn("MiFox Video Downloader: failed to parse Vimeo config", e);
  }
}

browser.webRequest.onBeforeRequest.addListener(
  details => {
    const { tabId, url, originUrl } = details;
    if (tabId < 0) return;

    if (/^https:\/\/player\.vimeo\.com\/video\/\d+\/config/i.test(url)) {
      fetchVimeoConfig(tabId, url, originUrl);
      return;
    }

    const lower = url.split("?")[0].toLowerCase();
    if (lower.endsWith(".m3u8")) {
      parseHlsMaster(tabId, url, "video", originUrl);
      return;
    }

    const isFragment =
      /\/(avf|parcel|range|sep|seg|chunk)\//i.test(lower) || lower.endsWith(".m4s");
    if (!isFragment && (lower.endsWith(".mp4") || lower.endsWith(".webm"))) {
      addVideo(tabId, {
        url,
        title: lower.split("/").pop() || "video",
        quality: lower.endsWith(".webm") ? "Direct WEBM" : "Direct MP4",
        height: 1,
        kind: lower.endsWith(".webm") ? "webm" : "mp4",
      });
    }
  },
  { urls: ["<all_urls>"] }
);

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" && changeInfo.url) {
    tabVideos.delete(tabId);
    tabSeenUrls.delete(tabId);
    updateBadge(tabId);
  }
});

browser.tabs.onRemoved.addListener(tabId => {
  tabVideos.delete(tabId);
  tabSeenUrls.delete(tabId);
});

browser.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === "vimeo-config-url" && sender.tab) {
    fetchVimeoConfig(sender.tab.id, msg.url, sender.tab.url);
    return;
  }
  if (msg.type === "vimeo-videos" && sender.tab && Array.isArray(msg.videos)) {
    for (const v of msg.videos) addVideo(sender.tab.id, v);
    return;
  }
  if (msg.type === "get-videos") {
    return Promise.resolve(tabVideos.get(msg.tabId) || []);
  }
  if (msg.type === "download") {
    const safeBase =
      (msg.title || "video")
        .replace(/[^a-zA-Z0-9._ -]/g, "_")
        .trim()
        .slice(0, 80) || "video";
    const tag = msg.height ? `_${msg.height}p` : "";

    if (msg.kind === "hls") {
      return browser.mifoxFfmpeg.downloadHls(
        msg.url,
        msg.audioUrl,
        `${safeBase}${tag}.mp4`,
        msg.referer
      );
    }

    const ext = msg.kind === "webm" ? "webm" : "mp4";
    return browser.downloads.download({
      url: msg.url,
      filename: `${safeBase}${tag}.${ext}`,
      saveAs: true,
    });
  }
});
