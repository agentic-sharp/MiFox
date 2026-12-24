"use strict";

// Files smaller than this are placeholders or fMP4 init segments, not a movie.
// The silent clip previously saved from a page was 1,493 bytes.
var MIN_DIRECT_MEDIA_BYTES = 64 * 1024;

var VIDEO_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mediaPath(url) {
  return url.split("?")[0].split("#")[0].toLowerCase();
}

function mediaFileName(url) {
  const path = mediaPath(url);
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(slash + 1) : path;
}

function isInitSegment(url) {
  const name = mediaFileName(url);
  return (
    name === "init.mp4" ||
    name === "init.m4s" ||
    name === "init.cmfv" ||
    name === "init.cmfa"
  );
}

function isFragmentUrl(url) {
  const path = mediaPath(url);
  return (
    /\/(avf|parcel|range|sep|seg|chunk)\//.test(path) ||
    path.endsWith(".m4s") ||
    path.endsWith(".ts") ||
    isInitSegment(url)
  );
}

function isDirectMediaUrl(url) {
  if (isFragmentUrl(url)) return false;
  const path = mediaPath(url);
  return path.endsWith(".mp4") || path.endsWith(".webm");
}

function isStreamRequest(url) {
  const path = mediaPath(url);
  return (
    path.endsWith(".m3u8") ||
    path.endsWith(".mpd") ||
    path.endsWith(".mp4") ||
    path.endsWith(".m4s") ||
    path.endsWith(".webm") ||
    path.endsWith(".ts")
  );
}

function headerValue(headers, name) {
  if (!headers) return "";
  const wanted = name.toLowerCase();
  const found = headers.find(h => h.name && h.name.toLowerCase() === wanted);
  return found && found.value ? String(found.value) : "";
}

// Bytes in the whole resource, not just this range. Null when the response
// does not say.
function responseMediaBytes(statusCode, headers) {
  if (statusCode === 206) {
    const match = headerValue(headers, "content-range").match(/\/(\d+)\s*$/);
    return match ? parseInt(match[1], 10) : null;
  }
  const len = headerValue(headers, "content-length");
  if (/^\d+$/.test(len)) return parseInt(len, 10);
  return null;
}

function isPlayableDirectResponse(statusCode, headers) {
  if (statusCode && (statusCode < 200 || statusCode >= 300)) return false;
  const bytes = responseMediaBytes(statusCode, headers);
  return bytes !== null && bytes >= MIN_DIRECT_MEDIA_BYTES;
}

// Bunny Stream keeps the CDN token in the path and stores the movie at
// /{token}/{videoId}/playlist.m3u8. Players also request init.mp4 under a
// rendition directory; that file is only the fMP4 header.
function bunnyPlaylistUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return null;
  }
  if (!parsed.hostname.endsWith(".b-cdn.net")) return null;
  const parts = parsed.pathname.split("/").filter(Boolean);
  const idx = parts.findIndex(part => VIDEO_ID_RE.test(part));
  if (idx < 0) return null;
  const prefix = parts.slice(0, idx + 1).join("/");
  return `${parsed.origin}/${prefix}/playlist.m3u8${parsed.search}`;
}

globalThis.MiFoxMedia = {
  MIN_DIRECT_MEDIA_BYTES,
  mediaPath,
  mediaFileName,
  isInitSegment,
  isFragmentUrl,
  isDirectMediaUrl,
  isStreamRequest,
  responseMediaBytes,
  isPlayableDirectResponse,
  bunnyPlaylistUrl,
};
