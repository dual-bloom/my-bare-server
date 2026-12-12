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

    const shouldProxy = (target) => {
      try {
        const host =
          typeof target === "string"
            ? new URL(target).hostname
            : target instanceof URL
              ? target.hostname
              : target.hostname || target.host || "";
        return host && host !== "localhost" && host !== "127.0.0.1";
      } catch {
        return true;
      }
    };

    const origHttpRequest = http.request;
    http.request = function (url, options, cb) {
      if (typeof url === "string" || url instanceof URL) {
        if (typeof options === "function") {
          cb = options;
          options = {};
        }
        if (shouldProxy(url)) options = { ...options, agent: proxyAgent };
        return origHttpRequest.call(this, url, options, cb);
      }
      if (shouldProxy(url)) url = { ...url, agent: proxyAgent };
      return origHttpRequest.call(this, url, options);
    };

    const origHttpsRequest = https.request;
    https.request = function (url, options, cb) {
      if (typeof url === "string" || url instanceof URL) {
        if (typeof options === "function") {
          cb = options;
          options = {};
        }
        if (shouldProxy(url)) options = { ...options, agent: proxyAgent };
        return origHttpsRequest.call(this, url, options, cb);
      }
      if (shouldProxy(url)) url = { ...url, agent: proxyAgent };
      return origHttpsRequest.call(this, url, options);
    };

    console.log("Intercepted http.request & https.request with ProxyAgent.");
  } catch (err) {
    console.error("Invalid UPSTREAM_PROXY format:", err.message);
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

const proxyHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <script src="/baremux/index.js"></script>
  <script src="/uv/uv.bundle.js"></script>
  <script src="/uv/uv.config.js"></script>
</head>
<body style="margin:0;overflow:hidden;background:#1a1a2e;color:#fff;font-family:sans-serif;">
  <div id="log" style="position:fixed;top:12px;left:12px;z-index:99;background:rgba(0,0,0,0.7);padding:8px 12px;border-radius:6px;font-size:13px;">Starting proxy...</div>
  <iframe id="f" style="width:100vw;height:100vh;border:none;background:#fff;"></iframe>
  <script>
    const log = (msg) => { document.getElementById("log").textContent = msg; };
    (async () => {
      try {
        if (typeof BareMux === "undefined") throw new Error("BareMux failed to load (/baremux/index.js)");
        if (typeof __uv$config === "undefined") throw new Error("UV config failed to load (/uv/uv.config.js)");

        log("Registering Service Worker...");
        const reg = await navigator.serviceWorker.register("/sw.js", { scope: __uv$config.prefix });
        const sw = reg.installing || reg.waiting;
        if (sw && sw.state !== "activated") {
          await new Promise((resolve) => {
            sw.addEventListener("statechange", () => {
              if (sw.state === "activated") resolve();
            });
          });
        }

        log("Connecting BareMux transport...");
        const conn = new BareMux.BareMuxConnection("/baremux/worker.js");
        await conn.setTransport(
          "https://cdn.jsdelivr.net/npm/@mercuryworkshop/bare-as-module3@2.2.5/dist/index.mjs",
          [location.origin + "/bare/"]
        );

        log("Loading Blooket...");
        const frame = document.getElementById("f");
        frame.onload = () => { document.getElementById("log").style.display = "none"; };
        frame.src = __uv$config.prefix + __uv$config.encodeUrl("https://play.blooket.com");
      } catch (err) {
        log("Error: " + err.message);
      }
    })();

    window.addEventListener("message", (e) => {
      if (e.data && e.data.type === "RUN_BM") {
        document.getElementById("f").contentWindow.eval(e.data.code);
      }
    });
  </script>
</body>
</html>`;

const swCode = `
importScripts("/uv/uv.bundle.js");
importScripts("/uv/uv.config.js");
importScripts(__uv$config.sw || "/uv/uv.sw.js");
const uv = new UVServiceWorker();

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith(__uv$config.prefix)) {
    const encoded = url.pathname.slice(__uv$config.prefix.length);

    // 1. Catch unencoded leaked filenames (e.g., /uv/service/blooketFrontendComponentsGame-....js)
    if (!encoded.startsWith("hvtrs") && !encoded.startsWith("hvtp")) {
      const cleanName = encoded.replace(/^\\/+/, "");
      let baseChunkUrl = "https://ac.blooket.com/";
      try {
        if (e.request.referrer) {
          const refUrl = new URL(e.request.referrer);
          if (refUrl.pathname.startsWith(__uv$config.prefix)) {
            const decodedRef = __uv$config.decodeUrl(refUrl.pathname.slice(__uv$config.prefix.length));
            const match = decodedRef.match(/^(https:\\/\\/ac\\.blooket\\.com\\/play-frontend\\/[^/]+\\/_next\\/static\\/chunks\\/)/);
            if (match) baseChunkUrl = match[1];
          }
        }
      } catch (err) {}

      const fixedUrl = cleanName.startsWith("play-frontend/") || cleanName.startsWith("_next/")
        ? "https://ac.blooket.com/" + cleanName
        : baseChunkUrl + cleanName;

      const newReq = new Request(
        location.origin + __uv$config.prefix + __uv$config.encodeUrl(fixedUrl),
        e.request
      );
      return e.respondWith(uv.fetch({ request: newReq, waitUntil: e.waitUntil.bind(e) }));
    }

    // 2. Rewrite encoded play.blooket.com static asset requests to ac.blooket.com
    const decoded = __uv$config.decodeUrl(encoded);
    try {
      const target = new URL(decoded);
      const isStaticAsset = /\\.(js|css|json|wasm|png|jpg|jpeg|svg|gif|webp|woff2?|ttf|mp3|ogg|wav)$/i.test(target.pathname)
        || target.pathname.startsWith("/play-frontend/")
        || target.pathname.startsWith("/_next/");

      if (target.hostname === "play.blooket.com" && isStaticAsset) {
        target.hostname = "ac.blooket.com";
        const newReq = new Request(
          location.origin + __uv$config.prefix + __uv$config.encodeUrl(target.toString()),
          e.request
        );
        return e.respondWith(uv.fetch({ request: newReq, waitUntil: e.waitUntil.bind(e) }));
      }
    } catch (err) {}
  }
  e.respondWith(uv.route(e) ? uv.fetch(e) : fetch(e.request));
});
`;

const uvConfig = `
self.__uv$config = {
  prefix: "/uv/service/",
  bare: "/bare/",
  encodeUrl: Ultraviolet.codec.xor.encode,
  decodeUrl: Ultraviolet.codec.xor.decode,
  handler: "/uv/uv.handler.js",
  bundle: "/uv/uv.bundle.js",
  config: "/uv/uv.config.js",
  sw: "/uv/uv.sw.js"
};
`;

server.on("request", (req, res) => {
  if (req.url === "/bare") req.url = "/bare/";
  if (bare.shouldRoute(req)) {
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

  const urlPath = req.url.split("?")[0];
  if (urlPath === "/proxy") {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(proxyHtml);
  }
  if (urlPath === "/sw.js") {
    res.writeHead(200, { "Content-Type": "application/javascript", "Service-Worker-Allowed": "/" });
    return res.end(swCode);
  }
  if (urlPath === "/uv/uv.config.js") {
    res.writeHead(200, { "Content-Type": "application/javascript" });
    return res.end(uvConfig);
  }
  if (urlPath.startsWith("/uv/") && serveStatic(res, uvPath, urlPath.slice(4))) return;
  if (urlPath.startsWith("/baremux/") && serveStatic(res, baremuxPath, urlPath.slice(9))) return;
  if (urlPath.startsWith("/baremod/") && serveStatic(res, bareModulePath, urlPath.slice(9))) return;

  if (urlPath.startsWith("/play-frontend/") || urlPath.startsWith("/_next/")) {
    const targetUrl = "https://ac.blooket.com" + req.url;
    https.get(targetUrl, { headers: { "User-Agent": req.headers["user-agent"] || "Mozilla/5.0" } }, (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
      proxyRes.pipe(res);
    }).on("error", () => {
      res.writeHead(502);
      res.end();
    });
    return;
  }

  if (urlPath === "/") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("Bare Server is running.");
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not Found");
});

server.on("upgrade", (req, socket, head) => {
  if (bare.shouldRoute(req)) bare.routeUpgrade(req, socket, head);
  else socket.end();
});

const port = process.env.PORT || 8080;
server.listen(port, () => console.log("Server listening on " + port));
