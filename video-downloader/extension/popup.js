async function init() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const container = document.getElementById("list");
  if (!tab) {
    container.textContent = "No active tab.";
    return;
  }

  const videos = await browser.runtime.sendMessage({ type: "get-videos", tabId: tab.id });
  if (!videos || videos.length === 0) {
    const onYouTube = /^https?:\/\/(?:www\.|m\.)?youtube\.com\//.test(tab.url || "");
    container.textContent = onYouTube
      ? "No video found on this page."
      : "No videos detected yet. Start playing a video and open this popup again.";
    return;
  }

  container.className = "";
  container.textContent = "";

  for (const v of videos) {
    const row = document.createElement("div");
    row.className = "item";

    const meta = document.createElement("div");
    meta.className = "meta";

    const titleEl = document.createElement("div");
    titleEl.className = "title";
    titleEl.textContent = v.title || "Video";

    const qEl = document.createElement("div");
    qEl.className = "quality";
    qEl.textContent = v.quality || v.kind.toUpperCase();

    meta.appendChild(titleEl);
    meta.appendChild(qEl);

    const btn = document.createElement("button");
    btn.textContent = "Download";
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        const res = await browser.runtime.sendMessage({
          type: "download",
          url: v.url,
          audioUrl: v.audioUrl,
          referer: v.referer,
          title: v.title,
          height: v.height,
          kind: v.kind,
          tabId: tab.id,
          formatKey: v.formatKey,
        });
        btn.textContent = res ? "Started" : "Canceled";
        if (!res) btn.disabled = false;
      } catch (err) {
        btn.textContent = "Failed";
        btn.title = String(err);
        btn.disabled = false;
      }
    });

    row.appendChild(meta);
    row.appendChild(btn);
    container.appendChild(row);
  }
}

init();
