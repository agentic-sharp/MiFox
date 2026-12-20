function scanVimeoPage() {
  const title = (document.title || "vimeo-video").replace(/\s+on\s+Vimeo$/i, "").trim();
  const found = [];

  for (const script of document.querySelectorAll("script")) {
    const text = script.textContent || "";
    if (!text) continue;

    const configMatch = text.match(/https?:\\?\/\\?\/player\.vimeo\.com\\?\/video\\?\/\d+\\?\/config[^"'\s<]*/);
    if (configMatch) {
      const configUrl = configMatch[0].replace(/\\\//g, "/").replace(/\\u0026/g, "&");
      browser.runtime.sendMessage({ type: "vimeo-config-url", url: configUrl });
    }

    const mp4Matches = text.matchAll(/"quality"\s*:\s*"([^"]+)"[^}]*?"url"\s*:\s*"(https?:[^"]+?\.mp4[^"]*)"/g);
    for (const m of mp4Matches) {
      found.push({
        url: m[2].replace(/\\\//g, "/").replace(/\\u0026/g, "&"),
        title,
        quality: m[1],
        kind: "mp4",
        downloadable: true,
      });
    }
  }

  for (const video of document.querySelectorAll("video")) {
    const src = video.currentSrc || video.src;
    if (src && /^https?:/.test(src)) {
      found.push({
        url: src,
        title,
        quality: "Video",
        kind: src.includes(".webm") ? "webm" : "mp4",
        downloadable: true,
      });
    }
  }

  if (found.length > 0) {
    browser.runtime.sendMessage({ type: "vimeo-videos", videos: found });
  }
}

scanVimeoPage();
setTimeout(scanVimeoPage, 2500);
