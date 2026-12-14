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
        if (shouldProxy(url, options)) options = { ...options, agent: proxyAgent };
        return origHttpRequest.call(this, url, options, cb);
      }
      if (shouldProxy(url, options)) url = { ...url, agent: proxyAgent };
      return origHttpRequest.call(this, url, options);
    };

    const origHttpsRequest = https.request;
    https.request = function (url, options, cb) {
      if (typeof url === "string" || url instanceof URL) {
        if (typeof options === "function") {
          cb = options;
          options = {};
        }
        if (shouldProxy(url, options)) options = { ...options, agent: proxyAgent };
        return origHttpsRequest.call(this, url, options, cb);
      }
      if (shouldProxy(url, options)) url = { ...url, agent: proxyAgent };
      return origHttpsRequest.call(this, url, options);
    };

    console.log("ProxyAgent active for HTTP/HTTPS requests.");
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
    "Service-Worker-Allowed": "/",
    "Access-Control-Allow-Origin": "*"
  });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

const RENDER_BARE = "https://my-bare-server-au1s.onrender.com/bare/";

const proxyHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <script src="https://cdn.jsdelivr.net/npm/@mercuryworkshop/bare-mux@2.1.7/dist/index.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.bundle.js"></script>
  <script>
    self.__uv$config = {
      prefix: "/uv/service/",
      bare: "${RENDER_BARE}",
      encodeUrl: Ultraviolet.codec.xor.encode,
      decodeUrl: Ultraviolet.codec.xor.decode,
      handler: "https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.handler.js",
      bundle: "https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.bundle.js",
      config: "/uv/uv.config.js",
      sw: "https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.sw.js"
    };
  </script>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #1a1a2e; }
    #f { position: fixed; inset: 0; width: 100vw; height: 100vh; border: none; display: block; background: #ffffff; z-index: 1; }
    #log { position: fixed; top: 12px; left: 12px; z-index: 9999; background: rgba(0,0,0,0.8); color: #fff; padding: 8px 12px; border-radius: 6px; font-family: sans-serif; font-size: 13px; }
  </style>
</head>
<body>
  <div id="log">Starting proxy...</div>
  <iframe id="f" allow="autoplay; clipboard-read; clipboard-write; fullscreen"></iframe>
  <script>
    const log = (msg) => { document.getElementById("log").textContent = msg; };
    (async () => {
      try {
        log("Registering Service Worker...");
        const reg = await navigator.serviceWorker.register("/sw.js", { scope: __uv$config.prefix });
        await reg.update();
        const sw = reg.installing || reg.waiting;
        if (sw && sw.state !== "activated") {
          await new Promise((resolve) => {
            sw.addEventListener("statechange", () => {
              if (sw.state === "activated") resolve();
            });
          });
        }

        log("Connecting BareMux transport...");
        const workerBlob = new Blob(
          ['importScripts("https://cdn.jsdelivr.net/npm/@mercuryworkshop/bare-mux@2.1.7/dist/worker.js");'],
          { type: "application/javascript" }
        );
        const conn = new BareMux.BareMuxConnection(URL.createObjectURL(workerBlob));
        await conn.setTransport(
          "https://cdn.jsdelivr.net/npm/@mercuryworkshop/bare-as-module3@2.2.5/dist/index.mjs",
          ["${RENDER_BARE}"]
        );

        log("Loading Blooket...");
        const frame = document.getElementById("f");
        frame.onload = () => { document.getElementById("log").style.display = "none"; };
        frame.src = __uv$config.prefix + __uv$config.encodeUrl("https://play.blooket.com/play");
      } catch (err) {
        log("Error: " + err.message);
      }
    })();

    window.addEventListener("message", (e) => {
      if (e.data && e.data.type === "RUN_BM") {
        try {
          const frame = document.getElementById("f");
          const win = frame.contentWindow;
          const doc = frame.contentDocument || win.document;

          // Strip leading "javascript:" if pasted from a bookmark URL
          let cleanCode = String(e.data.code || "").trim();
          if (/^javascript:/i.test(cleanCode)) {
            cleanCode = cleanCode.replace(/^javascript:/i, "");
            try { cleanCode = decodeURIComponent(cleanCode); } catch {}
          }

          // Inject a <script> element into the proxied Blooket document so UV rewrites its scope
          const s = doc.createElement("script");
          s.textContent = cleanCode;
          (doc.body || doc.documentElement).appendChild(s);
          s.remove();
        } catch (err) {
          alert("Bookmarklet error: " + err.message);
        }
      }
    });
  </script>
</body>
</html>`;

const swCode = [
  'importScripts("https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.bundle.js");',
  'self.__uv$config = {',
  '  prefix: "/uv/service/",',
  '  bare: "' + RENDER_BARE + '",',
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
  '      if (nextMatch) {',
  '        chunkBases.add(nextMatch[1] + "chunks/");',
  '      }',
  '      const isStaticAsset = /\\.(js|css|json|wasm|png|jpg|jpeg|svg|gif|webp|woff2?|ttf|mp3|ogg|wav)$/i.test(target.pathname)',
  '        || /^\\/[a-z0-9-]+-frontend\\//i.test(target.pathname)',
  '        || target.pathname.startsWith("/_next/");',
  '      if (target.hostname.endsWith(".blooket.com") && target.hostname !== "ac.blooket.com" && isStaticAsset) {',
  '        target.hostname = "ac.blooket.com";',
  '        const newReq = new Request(',
  '          location.origin + __uv$config.prefix + __uv$config.encodeUrl(target.toString()),',
  '          e.request',
  '        );',
  '        return e.respondWith(uv.fetch({ request: newReq, waitUntil: e.waitUntil.bind(e) }));',
  '      }',
  '    } catch (err) {}',
  '  }',
  '  e.respondWith(uv.route(e) ? uv.fetch(e) : fetch(e.request));',
  '});'
].join("\n");

const uvConfig = `
self.__uv$config = {
  prefix: "/uv/service/",
  bare: "${RENDER_BARE}",
  encodeUrl: Ultraviolet.codec.xor.encode,
  decodeUrl: Ultraviolet.codec.xor.decode,
  handler: "https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.handler.js",
  bundle: "https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.bundle.js",
  config: "/uv/uv.config.js",
  sw: "https://cdn.jsdelivr.net/npm/@titaniumnetwork-dev/ultraviolet@3.2.10/dist/uv.sw.js"
};
`;

server.on("request", (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Expose-Headers", "*");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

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
  res.end("Not Found");
});

server.on("upgrade", (req, socket, head) => {
  if (bare.shouldRoute(req)) bare.routeUpgrade(req, socket, head);
  else socket.end();
});

const port = process.env.PORT || 8080;
server.listen(port, () => console.log("Server listening on " + port));

function executeInFrame(rawCode) {
      try {
        const frame = document.getElementById("f");
        const win = frame.contentWindow;
        if (!win) {
          alert("Game frame not ready yet.");
          return;
        }

        let cleanCode = String(rawCode || "").trim();
        if (/^javascript:/i.test(cleanCode)) {
          cleanCode = cleanCode.replace(/^javascript:/i, "");
          try { cleanCode = decodeURIComponent(cleanCode); } catch {}
        }

        // Run inside the proxied iframe's JS context
        win.Function(cleanCode)();
      } catch (err) {
        alert("Script execution error: " + err.message);
      }
    }

    window.addEventListener("message", (e) => {
      if (e.data && e.data.type === "RUN_BM") {
        executeInFrame(e.data.code);
      }
    });

    if ("BroadcastChannel" in window) {
      const bc = new BroadcastChannel("flowy_exec");
      bc.onmessage = (e) => {
        if (e.data && e.data.type === "RUN_BM") {
          executeInFrame(e.data.code);
        }
      };
    }
