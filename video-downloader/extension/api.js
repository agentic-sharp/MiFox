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

this.mifoxFfmpeg = class extends ExtensionAPI {
  getAPI() {
    return {
      mifoxFfmpeg: {
        async downloadHls(videoUrl, audioUrl, filename, referer) {
          const defaultDir = await Downloads.getPreferredDownloadsDirectory();
          const safeName =
            (filename || "video")
              .replace(/[^a-zA-Z0-9._ -]/g, "_")
              .trim()
              .slice(0, 100) || "video";
          const defaultFilename = safeName.toLowerCase().endsWith(".mp4")
            ? safeName
            : `${safeName}.mp4`;

          const win = Services.wm.getMostRecentWindow("navigator:browser");
          const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
          fp.init(win.browsingContext, "Save Video As", Ci.nsIFilePicker.modeSave);
          fp.appendFilter("MP4 Video", "*.mp4");
          fp.defaultExtension = "mp4";
          fp.defaultString = defaultFilename;

          const dirFile = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
          dirFile.initWithPath(defaultDir);
          fp.displayDirectory = dirFile;

          const pickerResult = await new Promise(resolve => fp.open(resolve));
          if (pickerResult === Ci.nsIFilePicker.returnCancel) {
            return "";
          }

          let outPath = fp.file.path;
          if (!outPath.toLowerCase().endsWith(".mp4")) {
            outPath += ".mp4";
          }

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
      },
    };
  }
};
