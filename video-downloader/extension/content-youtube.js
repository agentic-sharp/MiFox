// One snapshot of the current YouTube video. Playback is never started.
var sabrDiscoveryCache = new Map();
var urlTools = null;

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

function videoIdFromLocation() {
  var url = new URL(location.href);
  if (url.pathname === "/watch") return url.searchParams.get("v") || "";
  var shorts = /^\/shorts\/([^/?]+)/.exec(url.pathname);
  if (shorts) return shorts[1];
  var embed = /^\/embed\/([^/?]+)/.exec(url.pathname);
  if (embed) return embed[1];
  var live = /^\/live\/([^/?]+)/.exec(url.pathname);
  if (live) return live[1];
  return "";
}

function pageHasVideo() {
  return videoIdFromLocation() !== "";
}

// Records a SABR URL the player already requested. Used only when the
// loaded player no longer matches the n-call pattern. Never starts playback.
function installRequestHook() {
  var page = window.wrappedJSObject;
  if (!page || page.__mifoxHooked) return;
  try {
    var note = exportFunction(function (url) {
      try {
        var text = String(url || "");
        if (text.indexOf("videoplayback") !== -1 && text.indexOf("sabr=1") !== -1) {
          page.__mifoxSabrUrl = text;
        }
      } catch (e) {}
    }, page);
    var origFetch = page.fetch;
    if (typeof origFetch === "function") {
      page.fetch = exportFunction(function (input) {
        try {
          note(typeof input === "string" ? input : input && input.url);
        } catch (e) {}
        return origFetch.apply(page, arguments);
      }, page);
    }
    var origOpen = page.XMLHttpRequest.prototype.open;
    page.XMLHttpRequest.prototype.open = exportFunction(function (method, url) {
      try {
        note(url);
      } catch (e) {}
      return origOpen.apply(this, arguments);
    }, page);
    page.__mifoxHooked = true;
  } catch (e) {}
}

function playerScriptUrl() {
  var re = /\/player\/[^/]+\/.*base\.js(?:\?|$)/;
  var scripts = document.getElementsByTagName("script");
  for (var i = 0; i < scripts.length; i++) {
    if (scripts[i].src && re.test(scripts[i].src)) return scripts[i].src;
  }
  try {
    var entries = window.wrappedJSObject.performance.getEntriesByType("resource");
    for (var j = entries.length - 1; j >= 0; j--) {
      var name = String(entries[j].name || "");
      if (re.test(name)) return name;
    }
  } catch (e) {}
  return "";
}

async function discoveryFor(src) {
  if (!src) return null;
  if (sabrDiscoveryCache.has(src)) return sabrDiscoveryCache.get(src);
  var text = await fetch(src).then(function (resp) {
    if (!resp.ok) throw new Error("player script");
    return resp.text();
  });
  var found = MiFoxSabr.discoverSabrCall(text);
  sabrDiscoveryCache.set(src, found);
  return found;
}

function urlCandidates(sampleUrl, sampleN) {
  var found = [];
  var wantSabr = String(sampleUrl).indexOf("sabr=1") !== -1;
  var g = window.wrappedJSObject._yt_player;
  if (!g) return found;
  var names;
  try {
    names = Object.keys(g);
  } catch (e) {
    return found;
  }
  for (var i = 0; i < names.length; i++) {
    var Ctor;
    try {
      Ctor = g[names[i]];
    } catch (e) {
      continue;
    }
    if (typeof Ctor !== "function" || !Ctor.prototype) continue;
    if (typeof Ctor.prototype.get !== "function" || typeof Ctor.prototype.set !== "function") continue;
    var obj;
    try {
      obj = new Ctor(sampleUrl);
      if (String(obj.get("n")) !== sampleN) continue;
    } catch (e) {
      continue;
    }
    var proto = obj;
    while (proto && proto !== Object.prototype) {
      var methodNames;
      try {
        proto = Object.getPrototypeOf(proto);
        if (!proto || proto === Object.prototype) break;
        methodNames = Object.getOwnPropertyNames(proto);
      } catch (e) {
        break;
      }
      for (var j = 0; j < methodNames.length; j++) {
        var name = methodNames[j];
        if (name === "constructor" || name === "get" || name === "set") continue;
        var fn = proto[name];
        if (typeof fn !== "function") continue;
        if (typeof fn.length === "number" && fn.length !== 0) continue;
        try {
          var text = String(fn.call(obj));
          if (text.indexOf("n=" + sampleN) === -1) continue;
          if (wantSabr && text.indexOf("sabr=1") === -1) continue;
          found.push({ Ctor: Ctor, stringify: name });
        } catch (e) {}
      }
    }
  }
  return found;
}

function nParam(url) {
  try {
    return new URL(url).searchParams.get("n") || "";
  } catch (e) {
    return "";
  }
}

function callDecipher(cipherUrl, discovery, tools) {
  var before = nParam(cipherUrl);
  if (!before || !tools) return "";
  var g = window.wrappedJSObject._yt_player;
  if (!g || typeof g[discovery.funcName] !== "function") return "";
  try {
    var urlObj = new tools.Ctor(cipherUrl);
    g[discovery.funcName](1, discovery.bArg | 0, before, urlObj);
    var out = String(urlObj[tools.stringify]());
    var after = nParam(out);
    if (!after || after === before) return "";
    if (cipherUrl.indexOf("sabr=1") !== -1 && out.indexOf("sabr=1") === -1) return "";
    return out;
  } catch (e) {}
  return "";
}

// Runs in the page compartment. Tries each URL class until n changes.
var PAGE_DECIPHER_JS = [
  "(function(){",
  "function nOf(u){try{return new URL(u).searchParams.get('n')||''}catch(e){return ''}}",
  "function accept(out,before,wantSabr){",
  "var after=nOf(out);",
  "if(!after||after===before)return '';",
  "if(wantSabr&&out.indexOf('sabr=1')===-1)return '';",
  "return out}",
  "window.__mifoxDecipher=function(u,name,b){",
  "var g=window._yt_player;var before=nOf(u);",
  "if(!before||!g||typeof g[name]!=='function')return '';",
  "var wantSabr=String(u).indexOf('sabr=1')!==-1;",
  "if(window.__mifoxUrlCtor){",
  "try{",
  "var cached=new window.__mifoxUrlCtor(u);",
  "g[name](1,b|0,before,cached);",
  "var hit=accept(String(cached[window.__mifoxStringify]()),before,wantSabr);",
  "if(hit)return hit;",
  "}catch(e){}",
  "window.__mifoxUrlCtor=null;window.__mifoxStringify='';",
  "}",
  "var names=Object.keys(g);",
  "for(var i=0;i<names.length;i++){",
  "var Ctor=g[names[i]];",
  "if(typeof Ctor!=='function'||!Ctor.prototype)continue;",
  "if(typeof Ctor.prototype.get!=='function'||typeof Ctor.prototype.set!=='function')continue;",
  "try{",
  "var obj=new Ctor(u);",
  "if(String(obj.get('n'))!==before)continue;",
  "var proto=obj;",
  "while(proto&&proto!==Object.prototype){",
  "proto=Object.getPrototypeOf(proto);",
  "if(!proto||proto===Object.prototype)break;",
  "var methods=Object.getOwnPropertyNames(proto);",
  "for(var j=0;j<methods.length;j++){",
  "var method=methods[j];",
  "if(method==='constructor'||method==='get'||method==='set')continue;",
  "var fn=proto[method];",
  "if(typeof fn!=='function')continue;",
  "if(typeof fn.length==='number'&&fn.length!==0)continue;",
  "var preview=String(fn.call(obj));",
  "if(preview.indexOf('n='+before)===-1)continue;",
  "if(wantSabr&&preview.indexOf('sabr=1')===-1)continue;",
  "var fresh=new Ctor(u);",
  "g[name](1,b|0,before,fresh);",
  "var out=accept(String(fresh[method]()),before,wantSabr);",
  "if(!out)continue;",
  "window.__mifoxUrlCtor=Ctor;window.__mifoxStringify=method;return out;",
  "}}",
  "}catch(e){}}",
  "return ''};})();",
].join("");

function pageEval(source) {
  var page = window.wrappedJSObject;
  try {
    page.eval(source);
    return true;
  } catch (e) {}
  try {
    var policy = page.trustedTypes && page.trustedTypes.defaultPolicy;
    if (policy && typeof policy.createScript === "function") {
      page.eval(policy.createScript(source));
      return true;
    }
  } catch (e) {}
  return false;
}

function installPageDecipher() {
  var page = window.wrappedJSObject;
  if (typeof page.__mifoxDecipher === "function") return true;
  return pageEval(PAGE_DECIPHER_JS);
}

function evalDecipher(cipherUrl, discovery) {
  var page = window.wrappedJSObject;
  try {
    if (!installPageDecipher()) return "";
    var out = String(page.__mifoxDecipher(cipherUrl, discovery.funcName, discovery.bArg | 0));
    var after = nParam(out);
    if (!after || after === nParam(cipherUrl)) return "";
    if (cipherUrl.indexOf("sabr=1") !== -1 && out.indexOf("sabr=1") === -1) return "";
    return out;
  } catch (e) {}
  return "";
}

function decipherDirect(cipherUrl, discovery) {
  var before = nParam(cipherUrl);
  if (!before || !discovery) return "";
  if (urlTools) {
    var cached = callDecipher(cipherUrl, discovery, urlTools);
    if (cached) return cached;
    urlTools = null;
  }
  var g = window.wrappedJSObject._yt_player;
  if (!g || typeof g[discovery.funcName] !== "function") return "";
  var found = urlCandidates(cipherUrl, before);
  for (var i = 0; i < found.length; i++) {
    var out = callDecipher(cipherUrl, discovery, found[i]);
    if (out) {
      urlTools = found[i];
      return out;
    }
  }
  return "";
}

function decipherUrl(cipherUrl, discovery) {
  if (!cipherUrl || !discovery) return "";
  var direct = decipherDirect(cipherUrl, discovery);
  if (direct) return direct;
  return evalDecipher(cipherUrl, discovery);
}

function capturedSabrUrl(cipherN) {
  var page = window.wrappedJSObject;
  var urls = [];
  try {
    var entries = page.performance.getEntriesByType("resource");
    for (var i = entries.length - 1; i >= 0; i--) {
      var name = String(entries[i].name || "");
      if (name.indexOf("videoplayback") !== -1 && name.indexOf("sabr=1") !== -1) urls.push(name);
    }
  } catch (e) {}
  try {
    if (page.__mifoxSabrUrl) urls.push(String(page.__mifoxSabrUrl));
  } catch (e) {}
  for (var j = 0; j < urls.length; j++) {
    var n = nParam(urls[j]);
    if (n && n !== cipherN) return urls[j];
  }
  return "";
}

function sameVideo(response, wanted) {
  if (!response || !response.streamingData) return false;
  var details = response.videoDetails;
  if (!details) return false;
  return !wanted || details.videoId === wanted;
}

function readPlayerResponses() {
  var page = window.wrappedJSObject;
  var wanted = videoIdFromLocation();
  var found = [];
  var nodes = [];
  var movie = page.document.getElementById("movie_player");
  if (movie) nodes.push(movie);
  var shorts = page.document.getElementById("shorts-player");
  if (shorts) nodes.push(shorts);
  var extra = page.document.querySelectorAll("ytd-player, .html5-video-player");
  for (var i = 0; i < extra.length; i++) nodes.push(extra[i]);
  for (var n = 0; n < nodes.length; n++) {
    try {
      if (!nodes[n].getPlayerResponse) continue;
      var response = nodes[n].getPlayerResponse();
      if (sameVideo(response, wanted)) found.push(response);
    } catch (e) {}
  }
  try {
    var initial = page.ytInitialPlayerResponse;
    if (sameVideo(initial, wanted)) found.push(initial);
  } catch (e) {}
  return found;
}

async function waitForPlayerResponses() {
  var start = Date.now();
  while (Date.now() - start < 5000) {
    var responses = readPlayerResponses();
    if (responses.length) return responses;
    await delay(200);
  }
  return [];
}

function toPlain(value) {
  var page = window.wrappedJSObject;
  return JSON.parse(page.JSON.stringify(value));
}

function ustreamerFrom(data) {
  try {
    return (
      data.playerConfig.mediaCommonConfig.mediaUstreamerRequestConfig
        .videoPlaybackUstreamerConfig || ""
    );
  } catch (e) {
    return "";
  }
}

function formatIdentity(raw) {
  return (
    String(raw.itag) +
    ":" +
    String(raw.lastModified != null ? raw.lastModified : "") +
    ":" +
    String(raw.xtags || "")
  );
}

function streamingScore(streaming) {
  if (!streaming) return -1;
  var score = 0;
  if (streaming.serverAbrStreamingUrl) score += 4;
  var formats = []
    .concat(streaming.formats || [])
    .concat(streaming.adaptiveFormats || []);
  if (formats.length) score += 2;
  for (var i = 0; i < formats.length; i++) {
    if (formats[i] && formats[i].url) {
      score += 1;
      break;
    }
  }
  return score;
}

function copyMissingUrls(primary, others) {
  var lists = [primary.formats, primary.adaptiveFormats];
  for (var i = 0; i < lists.length; i++) {
    var list = lists[i];
    if (!list) continue;
    for (var j = 0; j < list.length; j++) {
      var raw = list[j];
      if (!raw || raw.url) continue;
      var id = formatIdentity(raw);
      for (var k = 0; k < others.length && !raw.url; k++) {
        var candidates = []
          .concat(others[k].formats || [])
          .concat(others[k].adaptiveFormats || []);
        for (var n = 0; n < candidates.length; n++) {
          var other = candidates[n];
          if (other && other.url && formatIdentity(other) === id) {
            raw.url = other.url;
            break;
          }
        }
      }
    }
  }
}

function slimFormat(raw) {
  var track = raw.audioTrack
    ? {
        displayName: raw.audioTrack.displayName || "",
        audioIsDefault: !!raw.audioTrack.audioIsDefault,
        id: raw.audioTrack.id || "",
      }
    : null;
  return {
    itag: Number(raw.itag) || 0,
    mime: raw.mimeType || "",
    contentLength: Number(raw.contentLength) || 0,
    width: Number(raw.width) || 0,
    height: Number(raw.height) || 0,
    bitrate: Number(raw.bitrate) || 0,
    lastModified: raw.lastModified != null ? String(raw.lastModified) : "",
    xtags: raw.xtags || "",
    qualityLabel: raw.qualityLabel || "",
    isDrc: !!raw.isDrc,
    audioTrack: track,
    url: "",
  };
}

async function takeSnapshot() {
  if (!pageHasVideo()) return null;
  var responses = await waitForPlayerResponses();
  if (!responses.length) return null;
  var plains = [];
  for (var i = 0; i < responses.length; i++) {
    try {
      var plain = toPlain(responses[i]);
      if (plain && plain.streamingData) plains.push(plain);
    } catch (e) {}
  }
  if (!plains.length) return null;

  var best = plains[0];
  var bestScore = streamingScore(best.streamingData);
  for (var p = 1; p < plains.length; p++) {
    var score = streamingScore(plains[p].streamingData);
    if (score > bestScore) {
      best = plains[p];
      bestScore = score;
    }
  }
  var streaming = best.streamingData;
  var others = [];
  var ustreamer = "";
  var details = best.videoDetails || {};
  for (var s = 0; s < plains.length; s++) {
    if (!ustreamer) ustreamer = ustreamerFrom(plains[s]);
    if (plains[s] !== best) others.push(plains[s].streamingData);
    if (!details.title && plains[s].videoDetails) details = plains[s].videoDetails;
  }
  if (!streaming.serverAbrStreamingUrl) {
    for (var u = 0; u < others.length; u++) {
      if (others[u] && others[u].serverAbrStreamingUrl) {
        streaming.serverAbrStreamingUrl = others[u].serverAbrStreamingUrl;
        break;
      }
    }
  }
  copyMissingUrls(streaming, others);

  var discovery = null;
  try {
    discovery = await discoveryFor(playerScriptUrl());
  } catch (e) {
    discovery = null;
  }
  var cipherSabr = streaming.serverAbrStreamingUrl || "";
  var sabrUrl = decipherUrl(cipherSabr, discovery);
  if (!sabrUrl) sabrUrl = capturedSabrUrl(nParam(cipherSabr));

  var rawFormats = []
    .concat(streaming.formats || [])
    .concat(streaming.adaptiveFormats || []);
  var formats = rawFormats.map(function (raw) {
    var fmt = slimFormat(raw);
    if (MiFoxSabr.isMuxed(fmt) && raw.url) {
      fmt.url = decipherUrl(raw.url, discovery);
    }
    return fmt;
  });

  return {
    videoId: details.videoId || videoIdFromLocation(),
    title: details.title || document.title || "video",
    duration: Number(details.lengthSeconds) || 0,
    sabrUrl: sabrUrl,
    ustreamerConfig: ustreamer,
    formats: formats,
  };
}

installRequestHook();

browser.runtime.onMessage.addListener(function (msg) {
  if (msg && msg.type === "youtube-snapshot") return takeSnapshot();
});
