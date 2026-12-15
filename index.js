import { createServer } from "node:http";
import { createBareServer } from "@tomphttp/bare-server-node";

const bare = createBareServer("/bare/");
const server = createServer();

function normalizeBlooketHeaders(req) {
  const headers = req.headers;
  if (!headers) return;

  const targetHost = String(headers["x-bare-host"] || headers.host || "");
  if (!targetHost.includes("blooket.com")) return;

  delete headers["x-forwarded-for"];
  delete headers["x-forwarded-host"];
  delete headers["x-forwarded-proto"];
  delete headers["via"];

  // Only attach Origin on state-changing API requests (POST/PUT/DELETE) or API subdomains
  const isApiHost = targetHost.startsWith("fb.") || targetHost.startsWith("id.") || targetHost.startsWith("api.");
  const isMutation = req.method !== "GET" && req.method !== "HEAD";

  if (isApiHost || isMutation) {
    headers.origin = "https://play.blooket.com";
    headers.referer = "https://play.blooket.com/play";
  } else {
    delete headers.origin;
    headers.referer = "https://www.blooket.com/";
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

  normalizeBlooketHeaders(req);

  if (bare.shouldRoute(req)) {
    bare.routeRequest(req, res);
  } else {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("Bare Server is running.");
  }
});

server.on("upgrade", (req, socket, head) => {
  const headers = req.headers;
  if (headers) {
    headers.origin = "https://play.blooket.com";
    headers.referer = "https://play.blooket.com/play";
    delete headers["x-forwarded-for"];
    delete headers["x-forwarded-host"];
    delete headers["x-forwarded-proto"];
  }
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
