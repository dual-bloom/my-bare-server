import { createBareServer } from "@tomphttp/bare-server-node";
import { uvPath } from "@titaniumnetwork-dev/ultraviolet";
import express from "express";
import http from "node:http";

const bare = createBareServer("/bare/");
const app = express();

app.use("/uv/", express.static(uvPath));

app.get("/sw.js", (req, res) => {
  res.type("application/javascript").send(`
    importScripts("/uv/uv.bundle.js");
    importScripts("/uv/uv.config.js");
    importScripts(__uv$config.sw || "/uv/uv.sw.js");
    const sw = new UVServiceWorker();
    self.addEventListener("fetch", (e) => e.respondWith(sw.fetch(e)));
  `);
});

app.get("/uv/uv.config.js", (req, res) => {
  res.type("application/javascript").send(`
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
  `);
});

app.get("/embed", (req, res) => {
  res.type("text/html").send(`
    <!DOCTYPE html>
    <html>
    <head>
      <script src="/uv/uv.bundle.js"></script>
      <script src="/uv/uv.config.js"></script>
    </head>
    <body style="margin:0;overflow:hidden;">
      <script>
        navigator.serviceWorker.register("/sw.js", { scope: __uv$config.prefix })
          .then(() => navigator.serviceWorker.ready)
          .then(() => {
            location.replace(__uv$config.prefix + __uv$config.encodeUrl("https://play.blooket.com"));
          });
      </script>
    </body>
    </html>
  `);
});

const server = http.createServer();
server.on("request", (req, res) => {
  if (bare.shouldRoute(req)) bare.routeRequest(req, res);
  else app(req, res);
});
server.on("upgrade", (req, socket, head) => {
  if (bare.shouldRoute(req)) bare.routeUpgrade(req, socket, head);
  else socket.end();
});

server.listen(process.env.PORT || 8080);
