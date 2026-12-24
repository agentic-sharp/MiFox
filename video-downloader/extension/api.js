"use strict";
/* global ExtensionAPI, ChromeUtils, Cc, Ci, Services, IOUtils */

const { Subprocess } = ChromeUtils.importESModule(
  "resource://gre/modules/Subprocess.sys.mjs"
);
const { Downloads } = ChromeUtils.importESModule(
  "resource://gre/modules/Downloads.sys.mjs"
);
const { DownloadSaver } = ChromeUtils.importESModule(
  "resource://gre/modules/DownloadCore.sys.mjs"
);
const { setInterval, clearInterval } = ChromeUtils.importESModule(
  "resource://gre/modules/Timer.sys.mjs"
);
const { NetUtil } = ChromeUtils.importESModule(
  "resource://gre/modules/NetUtil.sys.mjs"
);

function FfmpegDownloadSaver(options) {
  this.videoUrl = options.videoUrl;
  this.audioUrl = options.audioUrl;
  this.referer = options.referer;
  this.outPath = options.outPath;
  this._proc = null;
  this._canceled = false;
}

FfmpegDownloadSaver.prototype = {
  async execute(aSetProgressBytesFn, aSetPropertiesFn) {
    this._canceled = false;
    aSetPropertiesFn({ contentType: "video/mp4" });

    const args = ["-y"];
    if (this.referer) {
      args.push("-headers", `Referer: ${this.referer}\r\n`);
    }
    args.push("-i", this.videoUrl);

    if (this.audioUrl) {
      if (this.referer) {
        args.push("-headers", `Referer: ${this.referer}\r\n`);
      }
      args.push("-i", this.audioUrl);
    }

    args.push("-c", "copy", "-movflags", "+faststart", this.outPath);

    const proc = await Subprocess.call({
      command: "/usr/bin/ffmpeg",
      arguments: args,
      stderr: "pipe",
    });
    this._proc = proc;

    let statInFlight = false;
    const intervalId = setInterval(() => {
      if (statInFlight || this._canceled) return;
      statInFlight = true;
      IOUtils.stat(this.outPath)
        .then(info => {
          if (info && info.size >= 0 && !this._canceled) {
            aSetProgressBytesFn(info.size, 0, false);
          }
        })
        .catch(() => {})
        .finally(() => {
          statInFlight = false;
        });
    }, 500);

    let stderrText = "";
    let exitCode = -1;
    try {
      let chunk;
      while ((chunk = await proc.stderr.readString())) {
        stderrText += chunk;
      }
      ({ exitCode } = await proc.wait());
    } finally {
      clearInterval(intervalId);
      this._proc = null;
    }

    if (this._canceled) {
      await IOUtils.remove(this.outPath, { ignoreAbsent: true });
      throw new Error("Download canceled");
    }

    if (exitCode !== 0) {
      await IOUtils.remove(this.outPath, { ignoreAbsent: true });
      throw new Error(`ffmpeg failed (${exitCode}): ${stderrText.slice(-300)}`);
    }

    try {
      const finalInfo = await IOUtils.stat(this.outPath);
      aSetProgressBytesFn(finalInfo.size, finalInfo.size, true);
    } catch (_) {}
  },

  cancel() {
    this._canceled = true;
    if (this._proc) {
      this._proc.kill().catch(() => {});
    }
  },

  async removeData() {
    await IOUtils.remove(this.outPath, { ignoreAbsent: true });
  },

  toSerializable() {
    return "copy";
  },
};

Object.setPrototypeOf(FfmpegDownloadSaver.prototype, DownloadSaver.prototype);

function safeDownloadName(filename, ext) {
  const safeName =
    (filename || "video")
      .replace(/[^a-zA-Z0-9._ -]/g, "_")
      .trim()
      .slice(0, 100) || "video";
  return safeName.toLowerCase().endsWith(`.${ext}`) ? safeName : `${safeName}.${ext}`;
}

function referrerInfoFor(referer) {
  if (!referer) return null;
  try {
    const info = Cc["@mozilla.org/referrer-info;1"].createInstance(Ci.nsIReferrerInfo);
    info.init(Ci.nsIReferrerInfo.UNSAFE_URL, true, Services.io.newURI(referer));
    return info;
  } catch (e) {
    return null;
  }
}

// nsIFilePicker.filterVideo lists .avi first. The GTK save dialog then
// rewrites the filename to .avi, so the picker gets a single explicit filter.
async function pickSavePath(defaultFilename, ext) {
  const defaultDir = await Downloads.getPreferredDownloadsDirectory();
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  fp.init(win.browsingContext, "Save Video As", Ci.nsIFilePicker.modeSave);
  fp.appendFilter(ext === "webm" ? "WebM Video" : "MP4 Video", `*.${ext}`);
  fp.defaultExtension = ext;
  fp.defaultString = defaultFilename;

  const dirFile = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  dirFile.initWithPath(defaultDir);
  fp.displayDirectory = dirFile;

  const pickerResult = await new Promise(resolve => fp.open(resolve));
  if (pickerResult === Ci.nsIFilePicker.returnCancel) {
    return "";
  }

  let outPath = fp.file.path;
  if (!outPath.toLowerCase().endsWith(`.${ext}`)) {
    outPath += `.${ext}`;
  }
  return outPath;
}

let sabrReady = false;

function ensureSabr(extension) {
  if (sabrReady && global.MiFoxSabr) return;
  // moz-extension scripts are blocked unless the caller opts in.
  Services.scriptloader.loadSubScriptWithOptions(extension.getURL("youtube-sabr.js"), {
    target: global,
    ignoreCache: true,
    allowUnsafeURL: true,
  });
  if (!global.MiFoxSabr) {
    throw new ExtensionUtils.ExtensionError("YouTube download support failed to load.");
  }
  sabrReady = true;
}

function byteString(bytes) {
  let out = "";
  const size = 8192;
  for (let i = 0; i < bytes.length; i += size) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + size));
    out += String.fromCharCode.apply(null, slice);
  }
  return out;
}

function readStream(inputStream) {
  const binary = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
    Ci.nsIBinaryInputStream
  );
  binary.setInputStream(inputStream);
  const parts = [];
  let total = 0;
  for (;;) {
    let available = 0;
    try {
      available = inputStream.available();
    } catch (e) {
      break;
    }
    if (!available) break;
    const piece = binary.readByteArray(Math.min(available, 1024 * 1024));
    const bytes = piece instanceof Uint8Array ? piece : Uint8Array.from(piece);
    parts.push(bytes);
    total += bytes.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function postSabr(owner, url, body) {
  return new Promise((resolve, reject) => {
    const channel = NetUtil.newChannel({
      uri: url,
      loadUsingSystemPrincipal: true,
      securityFlags: Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
      contentPolicyType: Ci.nsIContentPolicy.TYPE_OTHER,
    });
    channel.QueryInterface(Ci.nsIHttpChannel);
    channel.loadFlags |= Ci.nsIRequest.LOAD_BYPASS_CACHE | Ci.nsIRequest.INHIBIT_CACHING;
    const upload = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(
      Ci.nsIStringInputStream
    );
    upload.setByteStringData(byteString(body));
    channel.QueryInterface(Ci.nsIUploadChannel2);
    channel.explicitSetUploadStream(
      upload,
      "application/vnd.yt-ump",
      body.length,
      "POST"
    );
    try {
      channel.setRequestHeader("Origin", "https://www.youtube.com", false);
    } catch (e) {}
    try {
      channel.setRequestHeader("Referer", "https://www.youtube.com/", false);
    } catch (e) {
      try {
        const info = Cc["@mozilla.org/referrer-info;1"].createInstance(Ci.nsIReferrerInfo);
        info.init(
          Ci.nsIReferrerInfo.UNSAFE_URL,
          true,
          Services.io.newURI("https://www.youtube.com/")
        );
        channel.referrerInfo = info;
      } catch (err) {}
    }

    owner._channel = channel;
    const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    timer.initWithCallback(
      () => {
        try {
          channel.cancel(Cr.NS_ERROR_NET_TIMEOUT);
        } catch (e) {}
      },
      60000,
      Ci.nsITimer.TYPE_ONE_SHOT
    );

    NetUtil.asyncFetch(channel, (inputStream, status) => {
      timer.cancel();
      owner._channel = null;
      if (owner._canceled || status === Cr.NS_BINDING_ABORTED) {
        reject(new Error("Download canceled"));
        return;
      }
      if ((status & 0x80000000) !== 0) {
        reject(new Error("The video request failed."));
        return;
      }
      let httpStatus = 0;
      try {
        httpStatus = channel.responseStatus;
      } catch (e) {
        reject(new Error("The video request failed."));
        return;
      }
      if (httpStatus < 200 || httpStatus >= 300) {
        reject(new Error("The video server refused the request."));
        return;
      }
      try {
        resolve(readStream(inputStream));
      } catch (e) {
        reject(e);
      }
    });
  });
}

function writeAt(path, offset, bytes) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  const stream = Cc["@mozilla.org/network/file-output-stream;1"].createInstance(
    Ci.nsIFileOutputStream
  );
  // PR_WRONLY | PR_CREATE_FILE. Later slices must not truncate the file.
  stream.init(file, 0x02 | 0x08, 0o644, 0);
  try {
    stream.QueryInterface(Ci.nsISeekableStream).seek(0, offset);
    const binary = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(
      Ci.nsIBinaryOutputStream
    );
    binary.setOutputStream(stream);
    const chunkSize = 1024 * 1024;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary.writeByteArray(bytes.subarray(i, Math.min(bytes.length, i + chunkSize)));
    }
  } finally {
    stream.close();
  }
}

function tempMediaPath(suffix) {
  const file = Services.dirsvc.get("TmpD", Ci.nsIFile).clone();
  file.append(`mifox-yt-${Date.now()}-${Math.random().toString(16).slice(2)}.${suffix}`);
  return file.path;
}

function YoutubeDownloadSaver(options) {
  this.sabrUrl = options.sabrUrl;
  this.ustreamer = options.ustreamer;
  this.video = options.video;
  this.audio = options.audio;
  this.outPath = options.outPath;
  this.ext = options.ext;
  this._canceled = false;
  this._channel = null;
  this._proc = null;
  this._temps = [];
}

YoutubeDownloadSaver.prototype = {
  async execute(aSetProgressBytesFn, aSetPropertiesFn) {
    this._canceled = false;
    aSetPropertiesFn({
      contentType: this.ext === "webm" ? "video/webm" : "video/mp4",
    });
    const tracks = [global.MiFoxSabr.createTrack(this.video)];
    if (this.audio) tracks.push(global.MiFoxSabr.createTrack(this.audio));
    const total = tracks.reduce((sum, track) => sum + track.expected, 0);
    const paths = new Map();
    for (const track of tracks) {
      const suffix = track === tracks[0] ? this.ext : this.ext === "webm" ? "webm" : "m4a";
      const path = tempMediaPath(suffix);
      paths.set(track, path);
      this._temps.push(path);
    }

    try {
      await this._fetchTracks(tracks, paths, total, aSetProgressBytesFn);
      await this._mux(paths.get(tracks[0]), this.audio ? paths.get(tracks[1]) : "", aSetProgressBytesFn);
    } catch (err) {
      await IOUtils.remove(this.outPath, { ignoreAbsent: true });
      throw err;
    } finally {
      for (const path of this._temps) {
        await IOUtils.remove(path, { ignoreAbsent: true });
      }
    }
  },

  async _fetchTracks(tracks, paths, total, aSetProgressBytesFn) {
    let url = this.sabrUrl;
    let cookie = null;
    let rn = 1;
    let redirects = 0;
    const cap = global.MiFoxSabr.requestCap(tracks);
    while (tracks.some(track => track.contiguous < track.expected)) {
      if (this._canceled) throw new Error("Download canceled");
      if (rn > cap) throw new Error("The download did not finish.");
      const before = tracks.map(track => track.contiguous);
      const body = global.MiFoxSabr.buildRequest({
        playerMs: global.MiFoxSabr.playerTimeMs(tracks),
        ustreamer: this.ustreamer,
        video: this.video,
        audio: this.audio,
        tracks,
        cookie,
      });
      const response = await postSabr(this, global.MiFoxSabr.withRequestNumber(url, rn), body);
      rn++;
      const result = global.MiFoxSabr.consumeResponse(tracks, response);
      if (result.error) throw new Error(result.error);
      for (const write of result.writes) {
        writeAt(paths.get(write.track), write.start, write.bytes);
      }
      if (result.cookie) cookie = result.cookie;
      if (result.redirect) {
        redirects++;
        if (redirects > 4) throw new Error("The video server refused the request.");
        url = result.redirect;
      }
      const progressed = tracks.some((track, index) => track.contiguous > before[index]);
      if (!progressed && !result.redirect) throw new Error("The download stalled.");
      const done = tracks.reduce((sum, track) => sum + track.contiguous, 0);
      try {
        aSetProgressBytesFn(done, total, true);
      } catch (e) {}
    }
  },

  async _mux(videoPath, audioPath, aSetProgressBytesFn) {
    if (this._canceled) throw new Error("Download canceled");
    const args = ["-y", "-i", videoPath];
    if (audioPath) args.push("-i", audioPath);
    args.push("-c", "copy");
    if (this.ext === "mp4") args.push("-movflags", "+faststart");
    args.push(this.outPath);

    const proc = await Subprocess.call({
      command: "/usr/bin/ffmpeg",
      arguments: args,
      stderr: "pipe",
    });
    this._proc = proc;

    let statInFlight = false;
    const intervalId = setInterval(() => {
      if (statInFlight || this._canceled) return;
      statInFlight = true;
      IOUtils.stat(this.outPath)
        .then(info => {
          if (info && info.size >= 0 && !this._canceled) {
            aSetProgressBytesFn(info.size, 0, false);
          }
        })
        .catch(() => {})
        .finally(() => {
          statInFlight = false;
        });
    }, 500);

    let stderrText = "";
    let exitCode = -1;
    try {
      let chunk;
      while ((chunk = await proc.stderr.readString())) {
        stderrText += chunk;
      }
      ({ exitCode } = await proc.wait());
    } finally {
      clearInterval(intervalId);
      this._proc = null;
    }

    if (this._canceled) throw new Error("Download canceled");
    if (exitCode !== 0) {
      throw new Error(`ffmpeg failed (${exitCode}): ${stderrText.slice(-300)}`);
    }
    try {
      const finalInfo = await IOUtils.stat(this.outPath);
      aSetProgressBytesFn(finalInfo.size, finalInfo.size, true);
    } catch (e) {}
  },

  cancel() {
    this._canceled = true;
    if (this._channel) {
      try {
        this._channel.cancel(Cr.NS_BINDING_ABORTED);
      } catch (e) {}
    }
    if (this._proc) this._proc.kill().catch(() => {});
  },

  async removeData() {
    await IOUtils.remove(this.outPath, { ignoreAbsent: true });
    for (const path of this._temps) {
      await IOUtils.remove(path, { ignoreAbsent: true });
    }
  },

  toSerializable() {
    return "copy";
  },
};

Object.setPrototypeOf(YoutubeDownloadSaver.prototype, DownloadSaver.prototype);

this.mifoxFfmpeg = class extends ExtensionAPI {
  getAPI(context) {
    const extension = context.extension;
    return {
      mifoxFfmpeg: {
        async downloadHls(videoUrl, audioUrl, filename, referer) {
          const outPath = await pickSavePath(safeDownloadName(filename, "mp4"), "mp4");
          if (!outPath) return "";

          const download = await Downloads.createDownload({
            source: { url: videoUrl },
            target: { path: outPath },
          });
          download.saver = new FfmpegDownloadSaver({
            videoUrl,
            audioUrl,
            referer,
            outPath,
          });
          download.saver.download = download;

          const list = await Downloads.getList(Downloads.PUBLIC);
          await list.add(download);
          download.start().catch(err => {
            console.warn("MiFox Video Downloader: download ended with error", err);
          });

          return outPath;
        },

        async downloadFile(url, filename, referer) {
          const ext = (filename || "").toLowerCase().endsWith(".webm") ? "webm" : "mp4";
          const outPath = await pickSavePath(safeDownloadName(filename, ext), ext);
          if (!outPath) return "";

          const source = { url };
          const referrerInfo = referrerInfoFor(referer);
          if (referrerInfo) source.referrerInfo = referrerInfo;

          const download = await Downloads.createDownload({
            source,
            target: { path: outPath },
          });
          const list = await Downloads.getList(Downloads.PUBLIC);
          await list.add(download);
          download.start().catch(err => {
            console.warn("MiFox Video Downloader: download ended with error", err);
          });

          return outPath;
        },

        async downloadYoutube(sabrUrl, ustreamerConfig, videoJson, audioJson, filename, ext) {
          try {
            ensureSabr(extension);
            const container = ext === "webm" ? "webm" : "mp4";
            const video = JSON.parse(videoJson);
            const audio = audioJson ? JSON.parse(audioJson) : null;
            if (!sabrUrl || !video || !(Number(video.contentLength) > 0)) {
              throw new ExtensionUtils.ExtensionError("This video has no stream URL.");
            }
            const ustreamer = global.MiFoxSabr.decodeUstreamer(ustreamerConfig);
            if (!ustreamer.length) {
              throw new ExtensionUtils.ExtensionError("This video is missing player data.");
            }
            const outPath = await pickSavePath(safeDownloadName(filename, container), container);
            if (!outPath) return "";

            const download = await Downloads.createDownload({
              source: { url: sabrUrl },
              target: { path: outPath },
            });
            download.saver = new YoutubeDownloadSaver({
              sabrUrl,
              ustreamer,
              video,
              audio,
              outPath,
              ext: container,
            });
            download.saver.download = download;

            const list = await Downloads.getList(Downloads.PUBLIC);
            await list.add(download);
            download.start().catch(err => {
              console.warn("MiFox Video Downloader: download ended with error", err);
            });
            return outPath;
          } catch (e) {
            if (e instanceof ExtensionUtils.ExtensionError) throw e;
            const message = e && e.message ? e.message : "The download could not start.";
            console.error("MiFox Video Downloader:", e);
            throw new ExtensionUtils.ExtensionError(message);
          }
        },
      },
    };
  }
};
