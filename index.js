import { createBareServer } from "@tomphttp/bare-server-node";
import { uvPath } from "@titaniumnetwork-dev/ultraviolet";
import { createRequire } from "node:module";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

import { createBareServer } from "@tomphttp/bare-server-node";
import { uvPath } from "@titaniumnetwork-dev/ultraviolet";
import { createRequire } from "node:module";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const baremuxPath = path.dirname(require.resolve("@mercuryworkshop/bare-mux"));
const bareModulePath = path.dirname(require.resolve("@mercuryworkshop/bare-as-module3"));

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
<body style="margin:0;overflow:hidden;background:#1a1a2e;">
  <iframe id="f" style="width:100vw;height:100vh;border:none;"></iframe>
  <script>
    (async () => {
      await navigator.serviceWorker.register("/sw.js", { scope: __uv$config.prefix });
      await navigator.serviceWorker.ready;
      const conn = new BareMux.BareMuxConnection("/baremux/worker.js");
      await conn.setTransport("/baremod/index.mjs", [location.origin + "/bare/"]);
      document.getElementById("f").src = __uv$config.prefix + __uv$config.encodeUrl("https://play.blooket.com");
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
self.addEventListener("fetch", (e) => e.respondWith(uv.route(e) ? uv.fetch(e) : fetch(e.request)));
`;

const uvConfig = `
self.__uv$config = {
  prefix: "/uv/service/",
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
  if (bare.shouldRoute(req)) return bare.routeRequest(req, res);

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

  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Bare Server is running.");
});

server.on("upgrade", (req, socket, head) => {
  if (bare.shouldRoute(req)) bare.routeUpgrade(req, socket, head);
  else socket.end();
});

const port = process.env.PORT || 8080;
server.listen(port, () => console.log("Server listening on " + port));
