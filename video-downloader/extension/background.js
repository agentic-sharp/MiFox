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

function cleanTitle(title) {
  return (title || "video").replace(/\s+(on|[-|])\s+Vimeo$/i, "").trim() || "video";
}

async function titleFor(tabId, fallback) {
  try {
    const tab = await browser.tabs.get(tabId);
    if (tab && tab.title) return cleanTitle(tab.title);
  } catch (_) {}
  return fallback || "video";
}

function codecLabelFrom(codecs) {
  const c = codecs || "";
  if (c.includes("avc1")) return "H.264";
  if (c.includes("av01")) return "AV1";
  if (c.includes("hev1") || c.includes("hvc1")) return "HEVC";
  if (c.includes("vp09") || c.includes("vp9")) return "VP9";
  return "HLS";
}

async function parseHlsMaster(tabId, masterUrl, fallbackTitle, referer) {
  const seen = getSeen(tabId);
  if (seen.has(masterUrl)) return;
  seen.add(masterUrl);

  try {
    const headers = {};
    if (referer) headers.Referer = referer;
    const resp = await fetch(masterUrl, { credentials: "include", headers });
    if (!resp.ok) return;
    const text = await resp.text();
    const title = await titleFor(tabId, fallbackTitle || "video");

    if (!text.includes("#EXT-X-STREAM-INF")) {
      if (text.includes("#EXTINF")) {
        addVideo(tabId, {
          url: masterUrl,
          referer,
          title,
          quality: "HLS",
          height: 0,
          kind: "hls",
          dedupeKey: `hls:${masterUrl}`,
        });
      }
      return;
    }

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

    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith("#EXT-X-STREAM-INF:")) continue;
      const attrs = parseAttrs(lines[i].slice("#EXT-X-STREAM-INF:".length));
      const nextUri = lines[i + 1];
      if (!nextUri || nextUri.startsWith("#")) continue;

      const videoUrl = new URL(nextUri, masterUrl).href;
      const audioUrl = attrs.AUDIO ? audioByGroup[attrs.AUDIO] : undefined;
      const res = attrs.RESOLUTION || "";
      const height = res.includes("x") ? parseInt(res.split("x")[1], 10) || 0 : 0;
      const codecLabel = codecLabelFrom(attrs.CODECS || "");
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
        dedupeKey: `hls:${height}:${codecLabel}:${masterUrl}`,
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
          referer,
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

function considerBunnyPlaylist(tabId, url, referer) {
  if (!MiFoxMedia.isStreamRequest(url)) return;
  const playlist = MiFoxMedia.bunnyPlaylistUrl(url);
  if (!playlist || playlist === url.split("#")[0]) return;
  parseHlsMaster(tabId, playlist, "video", referer);
}

function addDirectFile(tabId, url, referer) {
  const kind = MiFoxMedia.mediaPath(url).endsWith(".webm") ? "webm" : "mp4";
  titleFor(tabId, MiFoxMedia.mediaFileName(url)).then(title => {
    addVideo(tabId, {
      url,
      referer,
      title,
      quality: kind === "webm" ? "Direct WEBM" : "Direct MP4",
      height: 0,
      kind,
    });
  });
}

browser.webRequest.onBeforeRequest.addListener(
  details => {
    const { tabId, url } = details;
    if (tabId < 0) return;
    const referer = details.documentUrl || details.originUrl || "";
    const path = MiFoxMedia.mediaPath(url);

    if (/^https:\/\/player\.vimeo\.com\/video\/\d+\/config/i.test(url)) {
      fetchVimeoConfig(tabId, url, referer);
      return;
    }

    if (path.endsWith(".m3u8")) {
      parseHlsMaster(tabId, url, "video", referer);
      considerBunnyPlaylist(tabId, url, referer);
      return;
    }

    if (path.endsWith(".mpd")) {
      titleFor(tabId, "video").then(title => {
        addVideo(tabId, {
          url,
          referer,
          title,
          quality: "DASH",
          height: 0,
          kind: "dash",
          dedupeKey: `dash:${url}`,
        });
      });
      considerBunnyPlaylist(tabId, url, referer);
      return;
    }

    considerBunnyPlaylist(tabId, url, referer);
  },
  { urls: ["<all_urls>"] }
);

browser.webRequest.onHeadersReceived.addListener(
  details => {
    const { tabId, url, statusCode, responseHeaders } = details;
    if (tabId < 0 || !MiFoxMedia.isDirectMediaUrl(url)) return;
    if (!MiFoxMedia.isPlayableDirectResponse(statusCode, responseHeaders)) return;
    const referer = details.documentUrl || details.originUrl || "";
    addDirectFile(tabId, url, referer);
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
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

function isYouTubeUrl(url) {
  try {
    const host = new URL(url).hostname;
    return host === "www.youtube.com" || host === "youtube.com" || host === "m.youtube.com";
  } catch (e) {
    return false;
  }
}

async function youtubeVideos(tabId) {
  try {
    const snap = await browser.tabs.sendMessage(tabId, { type: "youtube-snapshot" });
    if (snap && Array.isArray(snap.formats)) return MiFoxSabr.listFormats(snap);
  } catch (e) {}
  return [];
}

async function startDownload(msg) {
  if (msg.kind === "youtube") {
    let snap;
    try {
      snap = await browser.tabs.sendMessage(msg.tabId, { type: "youtube-snapshot" });
    } catch (e) {
      throw new Error("Open the video page and try again.");
    }
    if (!snap) throw new Error("No video found on this page.");
    const job = MiFoxSabr.planDownload(snap, msg.formatKey);
    const pixels = MiFoxSabr.qualityNumber(job.video);
    const tag = pixels > 1 ? `_${pixels}p` : "";
    const filename = `${MiFoxSabr.safeBase(snap.title || msg.title)}${tag}.${job.ext}`;
    if (job.directUrl) {
      return browser.mifoxFfmpeg.downloadFile(job.directUrl, filename, "https://www.youtube.com/");
    }
    return browser.mifoxFfmpeg.downloadYoutube(
      job.sabrUrl,
      job.ustreamerConfig,
      JSON.stringify(job.video),
      job.audio ? JSON.stringify(job.audio) : "",
      filename,
      job.ext
    );
  }

  const safeBase =
    (msg.title || "video")
      .replace(/\.(mp4|webm|m3u8|mpd)$/i, "")
      .replace(/[^a-zA-Z0-9._ -]/g, "_")
      .trim()
      .slice(0, 80) || "video";
  const tag = msg.height > 1 ? `_${msg.height}p` : "";

  if (msg.kind === "hls" || msg.kind === "dash") {
    return browser.mifoxFfmpeg.downloadHls(
      msg.url,
      msg.audioUrl,
      `${safeBase}${tag}.mp4`,
      msg.referer
    );
  }

  const ext = msg.kind === "webm" ? "webm" : "mp4";
  return browser.mifoxFfmpeg.downloadFile(
    msg.url,
    `${safeBase}${tag}.${ext}`,
    msg.referer
  );
}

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
    return browser.tabs.get(msg.tabId).then(tab => {
      if (tab && isYouTubeUrl(tab.url || "")) return youtubeVideos(msg.tabId);
      return tabVideos.get(msg.tabId) || [];
    }).catch(() => tabVideos.get(msg.tabId) || []);
  }
  if (msg.type === "download") return startDownload(msg);
});
