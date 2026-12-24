// Shared by the YouTube content script, the background script, and the
// parent experiment (loaded with loadSubScript). No browser APIs.
// One chosen format is one file. Byte slices of that file are not a quality change.
var MiFoxSabr = (function () {
  "use strict";

  var VB_MARKER = [0x0a, 0x02, 0x76, 0x62, 0x12, 0x01, 0x31];
  var DRC_MARKER = [0x0a, 0x03, 0x64, 0x72, 0x63];

  function concatBytes(parts) {
    var total = 0;
    for (var i = 0; i < parts.length; i++) total += parts[i].length;
    var out = new Uint8Array(total);
    var offset = 0;
    for (var j = 0; j < parts.length; j++) {
      out.set(parts[j], offset);
      offset += parts[j].length;
    }
    return out;
  }

  // Modulo, not a bitwise mask: lastModified is larger than 2^31, and
  // JavaScript bitwise operators truncate to 32 bits.
  function writeVarint(value) {
    var bytes = [];
    var n = value;
    if (n < 0) n = 0;
    while (n > 127) {
      var low = n % 128;
      bytes.push(low + 128);
      n = Math.floor(n / 128);
    }
    bytes.push(n);
    return Uint8Array.from(bytes);
  }

  function fieldVarint(field, value) {
    return concatBytes([writeVarint((field << 3) | 0), writeVarint(value)]);
  }

  function fieldBytes(field, payload) {
    return concatBytes([
      writeVarint((field << 3) | 2),
      writeVarint(payload.length),
      payload,
    ]);
  }

  function asciiBytes(text) {
    var out = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
    return out;
  }

  function bytesToAscii(bytes) {
    var out = "";
    for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }

  function readVarint(buf, index) {
    var value = 0;
    var mul = 1;
    var i = index;
    while (i < buf.length) {
      var bite = buf[i];
      i++;
      value += (bite & 0x7f) * mul;
      if ((bite & 0x80) === 0) return { value: value, index: i };
      mul *= 128;
    }
    throw new Error("truncated varint");
  }

  function readUmpVarint(buf, index) {
    var first = buf[index];
    if (first < 128) return { value: first, index: index + 1 };
    if (first < 192) {
      return { value: (first & 0x3f) + buf[index + 1] * 64, index: index + 2 };
    }
    if (first < 224) {
      return {
        value: (first & 0x1f) + buf[index + 1] * 32 + buf[index + 2] * 8192,
        index: index + 3,
      };
    }
    if (first < 240) {
      return {
        value:
          (first & 0x0f) +
          buf[index + 1] * 16 +
          buf[index + 2] * 4096 +
          buf[index + 3] * 1048576,
        index: index + 4,
      };
    }
    return {
      value:
        buf[index + 1] +
        buf[index + 2] * 256 +
        buf[index + 3] * 65536 +
        buf[index + 4] * 16777216,
      index: index + 5,
    };
  }

  function parseUmp(buf) {
    var parts = [];
    var i = 0;
    while (i < buf.length) {
      var type;
      var size;
      try {
        type = readUmpVarint(buf, i);
        size = readUmpVarint(buf, type.index);
      } catch (e) {
        break;
      }
      if (size.index + size.value > buf.length) break;
      parts.push({
        type: type.value,
        payload: buf.subarray(size.index, size.index + size.value),
      });
      i = size.index + size.value;
    }
    return parts;
  }

  function decodeProto(buf) {
    var fields = {};
    var i = 0;
    while (i < buf.length) {
      var key;
      try {
        key = readVarint(buf, i);
      } catch (e) {
        break;
      }
      var field = key.value >>> 3;
      var wire = key.value & 7;
      i = key.index;
      if (wire === 0) {
        var num = readVarint(buf, i);
        fields[field] = num.value;
        i = num.index;
      } else if (wire === 2) {
        var len = readVarint(buf, i);
        var start = len.index;
        var end = start + len.value;
        if (end > buf.length) break;
        fields[field] = buf.subarray(start, end);
        i = end;
      } else if (wire === 1) {
        i += 8;
      } else if (wire === 5) {
        i += 4;
      } else {
        break;
      }
    }
    return fields;
  }

  function readMediaHeader(buf) {
    var fields = decodeProto(buf);
    var xtags = "";
    if (fields[5] instanceof Uint8Array) xtags = bytesToAscii(fields[5]);
    return {
      headerId: typeof fields[1] === "number" ? fields[1] : 0,
      itag: typeof fields[3] === "number" ? fields[3] : 0,
      lastModified: typeof fields[4] === "number" ? String(fields[4]) : "",
      xtags: xtags,
      start: typeof fields[6] === "number" ? fields[6] : 0,
      compression: typeof fields[7] === "number" ? fields[7] : 0,
      isInit: fields[8] === 1,
      sequence: typeof fields[9] === "number" ? fields[9] : 0,
      startMs: typeof fields[11] === "number" ? fields[11] : 0,
      durationMs: typeof fields[12] === "number" ? fields[12] : 0,
    };
  }

  function clientState(playerMs) {
    return concatBytes([
      fieldVarint(18, 1920),
      fieldVarint(19, 1080),
      fieldVarint(23, 8000000),
      fieldVarint(28, playerMs),
      fieldVarint(34, 1),
      fieldVarint(40, 0),
    ]);
  }

  function formatIdMessage(fmt) {
    var parts = [
      fieldVarint(1, Number(fmt.itag) || 0),
      fieldVarint(2, Number(fmt.lastModified) || 0),
    ];
    if (fmt.xtags) parts.push(fieldBytes(3, asciiBytes(fmt.xtags)));
    return concatBytes(parts);
  }

  function bufferedRangeMessage(fmt, startMs, durationMs, startSeg, endSeg) {
    var body = concatBytes([
      fieldBytes(1, formatIdMessage(fmt)),
      fieldVarint(2, startMs),
      fieldVarint(3, durationMs),
      fieldVarint(4, startSeg),
      fieldVarint(5, endSeg),
    ]);
    return fieldBytes(3, body);
  }

  function createTrack(fmt) {
    return {
      fmt: fmt,
      expected: Number(fmt.contentLength) || 0,
      ranges: [],
      segs: [],
      contiguous: 0,
    };
  }

  function addCoverage(track, start, length) {
    var s = start;
    var e = start + length;
    if (s < 0) return;
    if (e > track.expected) e = track.expected;
    if (e <= s) return;
    var merged = [];
    var placed = false;
    for (var i = 0; i < track.ranges.length; i++) {
      var rs = track.ranges[i][0];
      var re = track.ranges[i][1];
      if (re < s) {
        merged.push([rs, re]);
        continue;
      }
      if (rs > e) {
        if (!placed) {
          merged.push([s, e]);
          placed = true;
        }
        merged.push([rs, re]);
        continue;
      }
      if (rs < s) s = rs;
      if (re > e) e = re;
    }
    if (!placed) merged.push([s, e]);
    track.ranges = merged;
    track.contiguous = merged.length && merged[0][0] === 0 ? merged[0][1] : 0;
  }

  function frontier(track) {
    var max = 0;
    for (var i = 0; i < track.segs.length; i++) {
      var end = track.segs[i].startMs + track.segs[i].durationMs;
      if (end > max) max = end;
    }
    return max;
  }

  // The server follows this clock. It has to be the earliest unfinished
  // track. The later track would otherwise jump the playhead to the end
  // and the earlier file would stop arriving in order.
  function playerTimeMs(tracks) {
    var pending = [];
    for (var i = 0; i < tracks.length; i++) {
      if (tracks[i].contiguous < tracks[i].expected) pending.push(frontier(tracks[i]));
    }
    if (!pending.length) return 0;
    var min = pending[0];
    for (var j = 1; j < pending.length; j++) {
      if (pending[j] < min) min = pending[j];
    }
    return min;
  }

  function rangeMessageFor(track) {
    if (!track.segs.length) return null;
    var segs = track.segs.slice().sort(function (a, b) {
      return a.sequence - b.sequence;
    });
    var startMs = segs[0].startMs;
    var endMs = startMs;
    for (var i = 0; i < segs.length; i++) {
      var end = segs[i].startMs + segs[i].durationMs;
      if (end > endMs) endMs = end;
    }
    return bufferedRangeMessage(
      track.fmt,
      startMs,
      Math.max(0, endMs - startMs),
      segs[0].sequence,
      segs[segs.length - 1].sequence
    );
  }

  function matchesFormat(fmt, header) {
    if (Number(header.itag) !== Number(fmt.itag)) return false;
    if (String(header.lastModified || "") !== String(fmt.lastModified || "")) return false;
    if (header.xtags && header.xtags !== (fmt.xtags || "")) return false;
    return true;
  }

  function printableError(bytes) {
    var text = bytesToAscii(bytes).slice(0, 120);
    if (/^[\t\n\r\x20-\x7e]+$/.test(text)) return text;
    return "The video server refused the request.";
  }

  function redirectUrl(bytes) {
    var text = bytesToAscii(bytes);
    var match = /https?:\/\/[^\s\u0000-\u001f]+/.exec(text);
    return match ? match[0] : "";
  }

  function consumeResponse(tracks, responseBytes) {
    var parts = parseUmp(responseBytes);
    var headers = new Map();
    var chunks = new Map();
    var writes = [];
    var cookie = null;
    var redirect = "";
    var error = "";
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (part.type === 44) {
        error = printableError(part.payload);
      } else if (part.type === 35) {
        var policy = decodeProto(part.payload);
        if (policy[7] instanceof Uint8Array) cookie = policy[7];
      } else if (part.type === 43) {
        var next = redirectUrl(part.payload);
        if (next) redirect = next;
      } else if (part.type === 20) {
        var header = readMediaHeader(part.payload);
        if (header.compression === 1 || header.compression === 2) {
          error = "Compressed media is not a video file.";
        }
        headers.set(header.headerId, header);
        chunks.set(header.headerId, []);
      } else if ((part.type === 21 || part.type === 22) && part.payload.length) {
        var hid = part.payload[0];
        if (part.type === 21 && part.payload.length > 1) {
          var list = chunks.get(hid) || [];
          list.push(part.payload.subarray(1));
          chunks.set(hid, list);
        }
        if (part.type === 22 && headers.has(hid)) {
          var doneHeader = headers.get(hid);
          var blob = concatBytes(chunks.get(hid) || []);
          var track = null;
          for (var t = 0; t < tracks.length; t++) {
            if (matchesFormat(tracks[t].fmt, doneHeader)) {
              track = tracks[t];
              break;
            }
          }
          if (!error && track && blob.length) {
            var start = doneHeader.start;
            var count = Math.min(blob.length, Math.max(0, track.expected - start));
            if (start >= 0 && start < track.expected && count > 0) {
              addCoverage(track, start, count);
              if (!doneHeader.isInit) {
                track.segs.push({
                  sequence: doneHeader.sequence,
                  startMs: doneHeader.startMs,
                  durationMs: doneHeader.durationMs,
                });
              }
              writes.push({
                track: track,
                start: start,
                bytes: blob.subarray(0, count),
              });
            }
          }
          headers.delete(hid);
          chunks.delete(hid);
        }
      }
    }
    return { writes: writes, cookie: cookie, redirect: redirect, error: error };
  }

  function buildRequest(options) {
    var parts = [
      fieldBytes(1, clientState(options.playerMs || 0)),
      fieldBytes(5, options.ustreamer),
    ];
    if (options.audio) parts.push(fieldBytes(16, formatIdMessage(options.audio)));
    parts.push(fieldBytes(17, formatIdMessage(options.video)));
    var tracks = options.tracks || [];
    for (var i = 0; i < tracks.length; i++) {
      var range = rangeMessageFor(tracks[i]);
      if (range) parts.push(range);
    }
    if (options.cookie && options.cookie.length) {
      parts.push(fieldBytes(19, fieldBytes(3, options.cookie)));
    }
    return concatBytes(parts);
  }

  // String edit on purpose. The experiment parent sandbox has no URL.
  function withRequestNumber(url, rn) {
    var text = String(url || "");
    var hash = "";
    var hashAt = text.indexOf("#");
    if (hashAt !== -1) {
      hash = text.slice(hashAt);
      text = text.slice(0, hashAt);
    }
    var q = text.indexOf("?");
    var base = q === -1 ? text : text.slice(0, q);
    var query = q === -1 ? "" : text.slice(q + 1);
    var parts = query ? query.split("&") : [];
    var kept = [];
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i] || parts[i].split("=")[0] === "rn") continue;
      kept.push(parts[i]);
    }
    kept.push("rn=" + String(rn));
    return base + "?" + kept.join("&") + hash;
  }

  function decodeUstreamer(b64) {
    var text = String(b64 || "").replace(/-/g, "+").replace(/_/g, "/");
    if (!text) return new Uint8Array(0);
    var pad = text.length % 4 === 0 ? "" : "=".repeat(4 - (text.length % 4));
    return decodeBase64(text + pad);
  }

  function decodeBase64(text) {
    var table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var out = [];
    var buffer = 0;
    var bits = 0;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === "=") break;
      var value = table.indexOf(ch);
      if (value < 0) continue;
      buffer = (buffer << 6) | value;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out.push((buffer >> bits) & 0xff);
      }
    }
    return Uint8Array.from(out);
  }

  function containsBytes(hay, needle) {
    if (!needle.length || hay.length < needle.length) return false;
    for (var i = 0; i <= hay.length - needle.length; i++) {
      var found = true;
      for (var j = 0; j < needle.length; j++) {
        if (hay[i + j] !== needle[j]) {
          found = false;
          break;
        }
      }
      if (found) return true;
    }
    return false;
  }

  function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // The player minifies the n-parameter call. Discover it from the loaded
  // player source instead of hardcoding the current names.
  function discoverSabrCall(source) {
    var callRe = /g\.([A-Za-z$][\w$]*)\(1,h\^(\d+),m,c\)/g;
    var calls = [];
    var call;
    while ((call = callRe.exec(source))) calls.push(call);
    if (calls.length !== 1) return null;
    var funcName = calls[0][1];
    var num = parseInt(calls[0][2], 10);
    var before = source.slice(0, calls[0].index);
    var fnRe = /([A-Za-z$][\w$]*)=function\(a,b/g;
    var enclosing = "";
    var fn;
    while ((fn = fnRe.exec(before))) enclosing = fn[1];
    if (!enclosing) return null;
    var siteRe = new RegExp(
      escapeRegExp(enclosing) + "\\(f\\^(\\d+),f\\^(\\d+),c\\)",
      "g"
    );
    var sites = [];
    var site;
    while ((site = siteRe.exec(source))) sites.push(site);
    if (sites.length !== 1) return null;
    var bArg = (parseInt(sites[0][1], 10) ^ parseInt(sites[0][2], 10) ^ num) | 0;
    return { funcName: funcName, bArg: bArg };
  }

  function containerOf(mime) {
    var text = String(mime || "").toLowerCase();
    if (text.indexOf("webm") !== -1) return "webm";
    if (text.indexOf("mp4") !== -1) return "mp4";
    return "";
  }

  function codecName(mime) {
    var text = mime || "";
    if (text.indexOf("avc1") !== -1) return "H.264";
    if (text.indexOf("av01") !== -1) return "AV1";
    if (text.indexOf("vp09") !== -1 || text.indexOf("vp9") !== -1) return "VP9";
    if (text.indexOf("hev1") !== -1 || text.indexOf("hvc1") !== -1) return "HEVC";
    return "Video";
  }

  function isAudioMime(mime) {
    return String(mime || "").indexOf("audio/") === 0;
  }

  function isVideoMime(mime) {
    return String(mime || "").indexOf("video/") === 0;
  }

  function isMuxed(fmt) {
    var mime = fmt && fmt.mime ? fmt.mime : "";
    if (!isVideoMime(mime)) return false;
    return /mp4a|opus|vorbis|ac-3|ec-3|flac/i.test(mime);
  }

  function qualityNumber(fmt) {
    var match = /(\d+)/.exec(String((fmt && fmt.qualityLabel) || ""));
    if (match) return parseInt(match[1], 10) || 0;
    if (fmt && fmt.width && fmt.height) return Math.min(fmt.width, fmt.height);
    return 0;
  }

  function formatKey(fmt) {
    return String(fmt.itag) + ":" + (fmt.lastModified || "") + ":" + (fmt.xtags || "");
  }

  function isDrcFormat(fmt) {
    if (fmt.isDrc) return true;
    return containsBytes(decodeBase64(fmt.xtags || ""), DRC_MARKER);
  }

  function isVbFormat(fmt) {
    return containsBytes(decodeBase64(fmt.xtags || ""), VB_MARKER);
  }

  function isOriginalAudio(fmt) {
    var track = fmt.audioTrack || {};
    var name = String(track.displayName || "").toLowerCase();
    return name.indexOf("original") !== -1 || !!track.audioIsDefault;
  }

  function selectAudio(formats, video) {
    var want = containerOf(video.mime);
    var list = [];
    for (var i = 0; i < formats.length; i++) {
      var fmt = formats[i];
      if (!isAudioMime(fmt.mime) || containerOf(fmt.mime) !== want) continue;
      if (!(Number(fmt.contentLength) > 0)) continue;
      if (isDrcFormat(fmt) || isVbFormat(fmt)) continue;
      list.push(fmt);
    }
    var original = list.filter(isOriginalAudio);
    if (original.length) list = original;
    var prefer = want === "webm" ? 251 : 140;
    var preferred = list.filter(function (fmt) {
      return Number(fmt.itag) === prefer;
    });
    if (preferred.length) list = preferred;
    list.sort(function (a, b) {
      return (b.bitrate || 0) - (a.bitrate || 0);
    });
    return list[0] || null;
  }

  function cleanTitle(title) {
    return String(title || "video").replace(/\s+-\s+YouTube$/i, "").trim() || "video";
  }

  function safeBase(title) {
    var base = cleanTitle(title)
      .replace(/\.(mp4|webm|m3u8|mpd)$/i, "")
      .replace(/[^a-zA-Z0-9._ -]/g, "_")
      .trim()
      .slice(0, 80);
    return base || "video";
  }

  function qualityText(fmt, peers) {
    var q = fmt.qualityLabel || (qualityNumber(fmt) ? qualityNumber(fmt) + "p" : "Video");
    var codec = codecName(fmt.mime);
    var label = q + " (" + codec + ")";
    var dup = false;
    for (var i = 0; i < peers.length; i++) {
      if (peers[i] === fmt) continue;
      if ((peers[i].qualityLabel || "") === (fmt.qualityLabel || "") && codecName(peers[i].mime) === codec) {
        dup = true;
        break;
      }
    }
    if (!dup) return label;
    var kbps = Math.round((fmt.bitrate || 0) / 1000);
    return kbps ? label + ", " + kbps + " kbps" : label;
  }

  function listFormats(snap) {
    var formats = (snap && snap.formats) || [];
    var videos = [];
    for (var i = 0; i < formats.length; i++) {
      if (isVideoMime(formats[i].mime) && Number(formats[i].contentLength) > 0) {
        videos.push(formats[i]);
      }
    }
    var rows = videos.map(function (fmt) {
      return {
        title: cleanTitle(snap.title),
        quality: qualityText(fmt, videos),
        height: qualityNumber(fmt),
        kind: "youtube",
        formatKey: formatKey(fmt),
      };
    });
    rows.sort(function (a, b) {
      return b.height - a.height || a.quality.localeCompare(b.quality);
    });
    return rows;
  }

  function planDownload(snap, wantedKey) {
    var formats = (snap && snap.formats) || [];
    var video = null;
    for (var i = 0; i < formats.length; i++) {
      if (formatKey(formats[i]) === wantedKey) {
        video = formats[i];
        break;
      }
    }
    if (!video) throw new Error("That quality is no longer available.");
    var ext = containerOf(video.mime) || "mp4";
    if (isMuxed(video) && video.url) {
      return {
        video: video,
        audio: null,
        directUrl: video.url,
        sabrUrl: "",
        ustreamerConfig: "",
        ext: ext,
      };
    }
    var audio = isMuxed(video) ? null : selectAudio(formats, video);
    if (!isMuxed(video) && !audio) {
      throw new Error("No matching audio track for this video.");
    }
    if (!snap.sabrUrl) throw new Error("This video has no stream URL.");
    if (!snap.ustreamerConfig) throw new Error("This video is missing player data.");
    return {
      video: video,
      audio: audio,
      directUrl: "",
      sabrUrl: snap.sabrUrl,
      ustreamerConfig: snap.ustreamerConfig,
      ext: ext,
    };
  }

  function requestCap(tracks) {
    var total = 0;
    for (var i = 0; i < tracks.length; i++) total += tracks[i].expected;
    return Math.min(8000, Math.max(8, Math.ceil(total / (256 * 1024)) + 4));
  }

  function hexToBytes(hex) {
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  function bytesToHex(bytes) {
    var out = "";
    for (var i = 0; i < bytes.length; i++) {
      var hex = bytes[i].toString(16);
      if (hex.length < 2) hex = "0" + hex;
      out += hex;
    }
    return out;
  }

  return {
    parseUmp: parseUmp,
    readMediaHeader: readMediaHeader,
    createTrack: createTrack,
    consumeResponse: consumeResponse,
    playerTimeMs: playerTimeMs,
    buildRequest: buildRequest,
    withRequestNumber: withRequestNumber,
    decodeUstreamer: decodeUstreamer,
    discoverSabrCall: discoverSabrCall,
    containerOf: containerOf,
    isMuxed: isMuxed,
    qualityNumber: qualityNumber,
    formatKey: formatKey,
    selectAudio: selectAudio,
    safeBase: safeBase,
    listFormats: listFormats,
    planDownload: planDownload,
    requestCap: requestCap,
    hexToBytes: hexToBytes,
    bytesToHex: bytesToHex,
  };
})();
