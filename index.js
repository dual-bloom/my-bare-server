import { createServer } from "node:http";
import { createBareServer } from "@tomphttp/bare-server-node";

const bare = createBareServer("/bare/");
const server = createServer();

function normalizeBlooketHeaders(headers) {
  if (!headers) return;
  const host = String(headers.host || headers.Host || "");
  if (host.includes("blooket.com") || String(headers["x-bare-host"] || "").includes("blooket.com")) {
    headers.origin = "https://play.blooket.com";
    headers.referer = "https://play.blooket.com/play";
    delete headers["x-forwarded-for"];
    delete headers["x-forwarded-host"];
    delete headers["x-forwarded-proto"];
  }
}

server.on("request", (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, HEAD");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Expose-Headers", "*");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  normalizeBlooketHeaders(req.headers);

  if (bare.shouldRoute(req)) {
    bare.routeRequest(req, res);
  } else {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("Bare Server is running.");
  }
});

server.on("upgrade", (req, socket, head) => {
  normalizeBlooketHeaders(req.headers);
  if (bare.shouldRoute(req)) {
    bare.routeUpgrade(req, socket, head);
  } else {
    socket.end();
  }
});

const port = process.env.PORT || 8080;
server.listen(port, () => {
  console.log(`Bare server listening on port ${port}`);
});
