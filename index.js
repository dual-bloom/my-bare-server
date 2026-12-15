import { createBareServer } from "@tomphttp/bare-server-node";
import { uvPath } from "@titaniumnetwork-dev/ultraviolet";
import { HttpsProxyAgent } from "https-proxy-agent";
import { createRequire } from "node:module";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);

function findDistDir(pkgName) {
  let dir = path.dirname(require.resolve(pkgName));
  while (dir !== path.dirname(dir)) {
    if (path.basename(dir) === "dist") return dir;
    if (fs.existsSync(path.join(dir, "dist"))) return path.join(dir, "dist");
    dir = path.dirname(dir);
  }
  return path.dirname(require.resolve(pkgName));
}

const baremuxPath = findDistDir("@mercuryworkshop/bare-mux");
const bareModulePath = findDistDir("@mercuryworkshop/bare-as-module3");

const rawProxy = (process.env.UPSTREAM_PROXY || "").trim();
if (rawProxy) {
  try {
    const formatted = rawProxy.startsWith("http") ? rawProxy : `http://${rawProxy}`;
    const proxyAgent = new HttpsProxyAgent(formatted);
    const shouldProxy = (target, options) => {
      const headers = (options && options.headers) || (target && target.headers) || {};
      const upgrade = headers.Upgrade || headers.upgrade || "";
      if (String(upgrade).toLowerCase() === "websocket") return false;
      try {
        const host = typeof target === "string" ? new URL(target).hostname : target instanceof URL ? target.hostname : target.hostname || target.host || "";
        return host && host !== "localhost" && host !== "127.0.0.1";
      } catch {
        return true;
      }
    };
    const origHttp = http.request;
    http.request = function (url, options, cb) {
      if (typeof url === "string" || url instanceof URL) {
        if (typeof options === "function") { cb = options; options = {}; }
        if (shouldProxy(url, options)) options = { ...options, agent: proxyAgent };
        return origHttp.call(this, url, options, cb);
      }
      if (shouldProxy(url, options)) url = { ...url, agent: proxyAgent };
      return origHttp.call(this, url, options);
    };
    const origHttps = https.request;
    https.request = function (url, options, cb) {
      if (typeof url === "string" || url instanceof URL) {
        if (typeof options === "function") { cb = options; options = {}; }
        if (shouldProxy(url, options)) options = { ...options, agent: proxyAgent };
        return origHttps.call(this, url, options, cb);
      }
      if (shouldProxy(url, options)) url = { ...url, agent: proxyAgent };
      return origHttps.call(this, url, options);
    };
  } catch (err) {
    console.error("Invalid UPSTREAM_PROXY:", err.message);
  }
}

const bare = createBareServer("/bare/");
const server = http.createServer();

const mimeTypes = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".css": "text/css",
  ".json": "application/json"
};

function serveStatic(res, baseDir, relPath) {
  const cleanRel = relPath.replace(/^\/+/, "");
  const filePath = path.join(baseDir, cleanRel);
  if (!filePath.startsWith(baseDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    return false;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, {
    "Content-Type": mimeTypes[ext] || "application/octet-stream",
    "Service-Worker-Allowed": "/"
  });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

const proxyHtml = [
  '<!DOCTYPE html>',
  '<html><head><meta charset="UTF-8" /><title>Blooket</title>',
  '<script src="/baremux/index.js"></script>',
  '<script src="/uv/uv.bundle.js"></script>',
  '<script>',
  'self.__uv$config = {',
  '  prefix: "/uv/service/",',
  '  bare: "https://my-bare-server-au1s.onrender.com/bare/",',
  '  encodeUrl: Ultraviolet.codec.xor.encode,',
  '  decodeUrl: Ultraviolet.codec.xor.decode,',
  '  handler: "/uv/uv.handler.js",',
  '  bundle: "/uv/uv.bundle.js",',
  '  config: "/uv/uv.config.js",',
  '  sw: "/uv/uv.sw.js"',
  '};',
  '</script>',
  '<style>',
  'html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #0ab6c2; }',
  '#f { position: fixed; inset: 0; width: 100vw; height: 100vh; border: none; display: block; background: #ffffff; z-index: 1; }',
  '#logToggle { position: fixed; bottom: 10px; left: 10px; z-index: 10000; background: rgba(15,17,26,0.85); color: #a5f3fc; border: 1px solid #334155; padding: 5px 10px; border-radius: 6px; font-family: monospace; font-size: 11px; cursor: pointer; }',
  '#logDrawer { position: fixed; bottom: 42px; left: 10px; width: 520px; max-width: calc(100vw - 20px); height: 240px; z-index: 10000; display: none; flex-direction: column; background: rgba(11,13,20,0.94); color: #e2e8f0; border: 1px solid #334155; border-radius: 8px; font-family: monospace; font-size: 11px; overflow: hidden; }',
  '#logDrawerHeader { padding: 6px 10px; background: #161925; border-bottom: 1px solid #262b3d; display: flex; justify-content: space-between; align-items: center; font-weight: bold; }',
  '#logList { flex: 1; overflow-y: auto; padding: 8px; line-height: 1.4; }',
  '.err { color: #f87171; } .ok { color: #34d399; } .warn { color: #fbbf24; }',
  '</style></head><body>',
  '<button id="logToggle" onclick="toggleDrawer()">Logs (0)</button>',
  '<div id="logDrawer"><div id="logDrawerHeader"><span>Proxy &amp; Game Diagnostics</span><button onclick="document.getElementById(\'logList\').innerHTML=\'\'; count=0; updateBtn();" style="background:#262b3d;color:#fff;border:none;border-radius:4px;padding:2px 6px;cursor:pointer;">Clear</button></div><div id="logList"></div></div>',
  '<iframe id="f" allow="autoplay; clipboard-read; clipboard-write; fullscreen"></iframe>',
  '<script>',
  'const bc = "BroadcastChannel" in window ? new BroadcastChannel("flowy_exec") : null;',
  'let count = 0;',
  'function updateBtn() { document.getElementById("logToggle").textContent = "Logs (" + count + ")"; }',
  'function toggleDrawer() { const d = document.getElementById("logDrawer"); d.style.display = d.style.display === "flex" ? "none" : "flex"; }',
  'function log(msg, level, source) {',
  '  level = level || "info"; source = source || "PROXY";',
  '  count++; updateBtn();',
  '  const list = document.getElementById("logList");',
  '  if (list) {',
  '    const div = document.createElement("div");',
  '    div.className = level === "error" ? "err" : level === "ok" ? "ok" : level === "warn" ? "warn" : "";',
  '    div.textContent = "[" + new Date().toLocaleTimeString() + "] [" + source + "] " + msg;',
  '    list.appendChild(div); list.scrollTop = list.scrollHeight;',
  '  }',
  '  const payload = { type: "FLOWY_LOG", source: source, message: msg, level: level };',
  '  if (bc) bc.postMessage(payload);',
  '  if (window.opener && !window.opener.closed) { try { window.opener.postMessage(payload, "*"); } catch (e) {} }',
  '}',
  'window.addEventListener("error", function(e) { log("Window Error: " + e.message, "error", "PROXY"); });',
  'setInterval(function() { fetch("https://my-bare-server-au1s.onrender.com/").catch(function(){}); }, 240000);',
  'function decodeUvPath(pathname) {',
  '  if (!pathname) return "";',
  '  const idx = pathname.indexOf(__uv$config.prefix);',
  '  if (idx !== -1) {',
  '    try { return __uv$config.decodeUrl(pathname.slice(idx + __uv$config.prefix.length)); } catch (e) {}',
  '  }',
  '  return pathname;',
  '}',
  'function attachFrameHooks(frame) {',
  '  try {',
  '    const win = frame.contentWindow;',
  '    if (!win) return;',
  '    const currentDecoded = decodeUvPath(win.location.pathname) + (win.location.search || "");',
  '    log("Frame loaded -> " + currentDecoded, "ok", "FRAME");',
  '    const scripts = Array.from(win.document.scripts || []);',
  '    log("Scripts in DOM: " + scripts.length + " | __NEXT_DATA__: " + Boolean(win.__NEXT_DATA__), "info", "REACT");',
  '    scripts.forEach(function(s) {',
  '      if (s.src) {',
  '        s.addEventListener("error", function() { log("SCRIPT FAILED TO LOAD: " + decodeUvPath(s.src), "error", "ASSET"); });',
  '      }',
  '    });',
  '    if (win.__flowyHooked) return;',
  '    win.__flowyHooked = true;',
  '    win.addEventListener("error", function(ev) {',
  '      if (ev.target && (ev.target.tagName === "SCRIPT" || ev.target.tagName === "LINK")) {',
  '        log("RESOURCE LOAD ERROR: " + decodeUvPath(ev.target.src || ev.target.href), "error", "ASSET");',
  '      } else {',
  '        log("Game JS Error: " + ev.message + " (" + decodeUvPath(ev.filename || "") + ":" + ev.lineno + ")", "error", "GAME");',
  '      }',
  '    }, true);',
  '    win.addEventListener("unhandledrejection", function(ev) { log("Promise Rejection: " + (ev.reason && ev.reason.message || ev.reason), "error", "GAME"); });',
  '    win.document.addEventListener("submit", function(ev) {',
  '      log("Form submit detected (defaultPrevented=" + ev.defaultPrevented + ")", "warn", "FORM");',
  '      if (!ev.defaultPrevented) { ev.preventDefault(); log("Blocked native form reload (React not hydrated yet)!", "warn", "FORM"); }',
  '    }, true);',
  '  } catch (err) { log("Hook warning: " + err.message, "warn", "PROXY"); }',
  '}',
  '(async function() {',
  '  try {',
  '    if (typeof Ultraviolet === "undefined" || typeof BareMux === "undefined") { throw new Error("Proxy scripts blocked. Refresh once."); }',
  '    log("Registering Service Worker (/sw.js?v=8)...", "info");',
  '    const reg = await navigator.serviceWorker.register("/sw.js?v=8", { scope: __uv$config.prefix });',
  '    await reg.update();',
  '    const sw = reg.installing || reg.waiting;',
  '    if (sw && sw.state !== "activated" && sw.state !== "redundant") {',
  '      await Promise.race([',
  '        new Promise(function(resolve) {',
  '          sw.addEventListener("statechange", function() { if (sw.state === "activated" || sw.state === "redundant") resolve(); });',
  '        }),',
  '        new Promise(function(resolve) { setTimeout(resolve, 2500); })',
  '      ]);',
  '    }',
  '    log("Service Worker active.", "ok");',
  '    log("Connecting BareMux transport...", "info");',
  '    const conn = new BareMux.BareMuxConnection("/baremux/worker.js");',
  '    await conn.setTransport("https://cdn.jsdelivr.net/npm/@mercuryworkshop/bare-as-module3@2.2.5/dist/index.mjs", ["https://my-bare-server-au1s.onrender.com/bare/"]);',
  '    log("BareMux connected to Render.", "ok");',
  '    const frame = document.getElementById("f");',
  '    frame.onload = function() { attachFrameHooks(frame); };',
  '    const target = __uv$config.prefix + __uv$config.encodeUrl("https://play.blooket.com/play");',
  '    log("Navigating iframe to play.blooket.com/play...", "info");',
  '    frame.src = target;',
  '  } catch (err) {',
  '    log("Boot Error: " + err.message, "error");',
  '    document.getElementById("logDrawer").style.display = "flex";',
  '  }',
  '})();',
  'function executeInFrame(rawCode) {',
  '  try {',
  '    const frame = document.getElementById("f");',
  '    const win = frame.contentWindow;',
  '    if (!win) { log("Script aborted: Game frame not ready.", "error", "EXEC"); return; }',
  '    let cleanCode = String(rawCode || "").trim();',
  '    if (/^javascript:/i.test(cleanCode)) {',
  '      cleanCode = cleanCode.replace(/^javascript:/i, "");',
  '      try { cleanCode = decodeURIComponent(cleanCode); } catch (e) {}',
  '    }',
  '    log("Executing script (" + cleanCode.length + " chars)...", "info", "EXEC");',
  '    win.Function(cleanCode)();',
  '    log("Script executed cleanly.", "ok", "EXEC");',
  '  } catch (err) { log("Script execution error: " + err.message, "error", "EXEC"); }',
  '}',
  'window.addEventListener("message", function(e) { if (e.data && e.data.type === "RUN_BM") executeInFrame(e.data.code); });',
  'if (bc) { bc.onmessage = function(e) { if (e.data && e.data.type === "RUN_BM") executeInFrame(e.data.code); }; }',
  '</script></body></html>'
].join("\n");

const swCode = [
  'importScripts("https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.bundle.js");',
  'self.__uv$config = {',
  '  prefix: "/uv/service/",',
  '  bare: "https://my-bare-server-au1s.onrender.com/bare/",',
  '  encodeUrl: Ultraviolet.codec.xor.encode,',
  '  decodeUrl: Ultraviolet.codec.xor.decode,',
  '  handler: "https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.handler.js",',
  '  bundle: "https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.bundle.js",',
  '  config: "/uv/uv.config.js",',
  '  sw: "https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.sw.js"',
  '};',
  'importScripts("https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.sw.js");',
  'const uv = new UVServiceWorker();',
  'let chunkBases = new Set(["https://ac.blooket.com/play-frontend/bfa1aca168c4a3d52ec5c971093e3b53eb23bd943/_next/static/chunks/"]);',
  'self.addEventListener("install", () => self.skipWaiting());',
  'self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));',
  'self.addEventListener("fetch", (e) => {',
  '  const url = new URL(e.request.url);',
  '  if (url.pathname.startsWith(__uv$config.prefix)) {',
  '    const encoded = url.pathname.slice(__uv$config.prefix.length);',
  '    if (!encoded.startsWith("hvtrs") && !encoded.startsWith("hvtp")) {',
  '      const cleanName = encoded.replace(/^\\/+/, "");',
  '      const bases = Array.from(chunkBases).reverse();',
  '      e.respondWith((async () => {',
  '        for (const base of bases) {',
  '          const candidate = /^[a-z0-9-]+-frontend\\//i.test(cleanName) || cleanName.startsWith("_next/")',
  '            ? "https://ac.blooket.com/" + cleanName',
  '            : base + cleanName;',
  '          const req = new Request(location.origin + __uv$config.prefix + __uv$config.encodeUrl(candidate), e.request);',
  '          const res = await uv.fetch({ request: req, waitUntil: e.waitUntil.bind(e) });',
  '          if (res.ok) return res;',
  '        }',
  '        return new Response("Chunk not found", { status: 404 });',
  '      })());',
  '      return;',
  '    }',
  '    const decoded = __uv$config.decodeUrl(encoded);',
  '    try {',
  '      const target = new URL(decoded);',
  '      const nextMatch = target.href.match(/^(https:\\/\\/ac\\.blooket\\.com\\/[^?#]+\\/_next\\/static\\/)/);',
  '      if (nextMatch) chunkBases.add(nextMatch[1] + "chunks/");',
  '      const isStaticAsset = /\\.(js|css|json|wasm|png|jpg|jpeg|svg|gif|webp|woff2?|ttf|mp3|ogg|wav)$/i.test(target.pathname)',
  '        || /^\\/[a-z0-9-]+-frontend\\//i.test(target.pathname)',
  '        || target.pathname.startsWith("/_next/");',
  '      if (target.hostname.endsWith(".blooket.com") && target.hostname !== "ac.blooket.com" && isStaticAsset) {',
  '        target.hostname = "ac.blooket.com";',
  '        const newReq = new Request(location.origin + __uv$config.prefix + __uv$config.encodeUrl(target.toString()), e.request);',
  '        return e.respondWith(uv.fetch({ request: newReq, waitUntil: e.waitUntil.bind(e) }));',
  '      }',
  '    } catch (err) {}',
  '  }',
  '  e.respondWith(uv.route(e) ? uv.fetch(e) : fetch(e.request));',
  '});'
].join("\n");

const uvConfig = [
  'self.__uv$config = {',
  '  prefix: "/uv/service/",',
  '  bare: "https://my-bare-server-au1s.onrender.com/bare/",',
  '  encodeUrl: Ultraviolet.codec.xor.encode,',
  '  decodeUrl: Ultraviolet.codec.xor.decode,',
  '  handler: "/uv/uv.handler.js",',
  '  bundle: "/uv/uv.bundle.js",',
  '  config: "/uv/uv.config.js",',
  '  sw: "/uv/uv.sw.js"',
  '};'
].join("\n");

server.on("request", (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, HEAD");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Expose-Headers", "*");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const urlPath = req.url.split("?")[0];

  if (urlPath === "/bare" || urlPath.startsWith("/bare/")) {
    if (req.url === "/bare") req.url = "/bare/";
    if (req.headers["x-bare-headers"]) {
      try {
        const bareHdrs = JSON.parse(req.headers["x-bare-headers"]);
        const targetHost = (req.headers["x-bare-host"] || "").toLowerCase();
        if (targetHost.endsWith("blooket.com")) {
          bareHdrs["Origin"] = "https://play.blooket.com";
          bareHdrs["Referer"] = "https://play.blooket.com/";
          delete bareHdrs["origin"];
          delete bareHdrs["referer"];
          req.headers["x-bare-headers"] = JSON.stringify(bareHdrs);
        }
      } catch {}
    }

    const origWriteHead = res.writeHead;
    res.writeHead = function (statusCode, statusMessage, headers) {
      const hdrs = typeof statusMessage === "object" ? statusMessage : headers;
      if (hdrs) {
        for (const key of Object.keys(hdrs)) {
          if (key.toLowerCase().startsWith("content-security-policy")) {
            delete hdrs[key];
          }
        }
      }
      return origWriteHead.apply(this, arguments);
    };
    return bare.routeRequest(req, res);
  }

  if (urlPath === "/proxy") {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(proxyHtml);
  }
  if (urlPath === "/sw.js") {
    res.writeHead(200, {
      "Content-Type": "application/javascript",
      "Service-Worker-Allowed": "/",
      "Cache-Control": "no-store, no-cache, must-revalidate"
    });
    return res.end(swCode);
  }
  if (urlPath === "/uv/uv.config.js") {
    res.writeHead(200, { "Content-Type": "application/javascript" });
    return res.end(uvConfig);
  }
  if (urlPath.startsWith("/uv/") && serveStatic(res, uvPath, urlPath.slice(4))) return;
  if (urlPath.startsWith("/baremux/") && serveStatic(res, baremuxPath, urlPath.slice(9))) return;
  if (urlPath.startsWith("/baremod/") && serveStatic(res, bareModulePath, urlPath.slice(9))) return;

  if (urlPath === "/") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("Bare Server is running.");
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not Found (path: " + urlPath + ")");
});

server.on("upgrade", (req, socket, head) => {
  if (bare.shouldRoute(req)) bare.routeUpgrade(req, socket, head);
  else socket.end();
});

const port = process.env.PORT || 8080;
server.listen(port, () => console.log("Server listening on " + port));
