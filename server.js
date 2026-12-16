import express from "express";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import puppeteer from "puppeteer-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import chromium from "@sparticuz/chromium";
import net from "node:net";

puppeteer.use(StealthPlugin());

const PROXIES = [
  "socks5://199.66.182.232:4145",
  "socks5://45.61.188.134:44499"
];

const app = express();
app.get("/", (_req, res) => res.send("Remote Runner Online"));

const server = createServer(app);
const wss = new WebSocketServer({ server, perMessageDeflate: false });

let browser = null;
let page = null;
let activeWs = null;
let launchingPromise = null;
let cachedExecPath = null;

// In-memory cache for static CSS/JS assets (capped at 60 items to stay well under 512MB RAM)
const assetCache = new Map();

function broadcastLog(msg, level = "info") {
  if (activeWs && activeWs.readyState === 1) {
    activeWs.send(JSON.stringify({ type: "LOG", msg, level }));
  }
}

function checkProxyAlive(proxyUrl) {
  return new Promise((resolve) => {
    try {
      const u = new URL(proxyUrl);
      const socket = net.connect({ host: u.hostname, port: Number(u.port) });
      socket.setTimeout(2500);
      socket.on("connect", () => { socket.destroy(); resolve(true); });
      socket.on("timeout", () => { socket.destroy(); resolve(false); });
      socket.on("error", () => { socket.destroy(); resolve(false); });
    } catch {
      resolve(false);
    }
  });
}

async function pickWorkingProxy() {
  for (const p of PROXIES) {
    if (!p) continue;
    broadcastLog(`Testing proxy ${p}...`, "info");
    if (await checkProxyAlive(p)) {
      broadcastLog(`Proxy reachable: ${p}`, "ok");
      return p;
    }
    broadcastLog(`Proxy unreachable: ${p}`, "error");
  }
  return "";
}

async function launchChromiumWithRetry(options) {
  if (!cachedExecPath) {
    cachedExecPath = await chromium.executablePath();
    await new Promise((r) => setTimeout(r, 500));
  }

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await puppeteer.launch({
        ...options,
        executablePath: cachedExecPath
      });
    } catch (err) {
      if (String(err.message).includes("ETXTBSY") && attempt < 3) {
        broadcastLog(`Chromium binary busy (attempt ${attempt}/3), retrying...`, "info");
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        continue;
      }
      throw err;
    }
  }
}

async function ensureBrowser() {
  if (page && !page.isClosed()) return page;
  if (launchingPromise) return launchingPromise;

  launchingPromise = (async () => {
    try {
      if (browser) {
        try { await browser.close(); } catch {}
      }

      const activeProxy = await pickWorkingProxy();
      const launchArgs = [
        ...chromium.args,
        "--disable-blink-features=AutomationControlled",
        "--ignore-certificate-errors",
        "--disable-gpu-vsync",
        "--disable-frame-rate-limit",
        "--window-size=960,540"
      ];

      if (activeProxy) {
        launchArgs.push(`--proxy-server=${activeProxy}`);
      } else {
        broadcastLog("No working proxies responded; falling back to direct IP...", "error");
      }

      browser = await launchChromiumWithRetry({
        acceptInsecureCerts: true,
        args: launchArgs,
        defaultViewport: { width: 960, height: 540, deviceScaleFactor: 1 },
        headless: chromium.headless
      });

      page = await browser.newPage();

      await page.setRequestInterception(true);
      page.on("request", async (req) => {
        const url = req.url();
        const resourceType = req.resourceType();

        // Abort analytics/trackers immediately
        if (url.includes("google-analytics.com") || url.includes("googletagmanager.com") || url.includes("sentry.io")) {
          return req.abort();
        }

        // Only direct-fetch static assets from ac.blooket.com (let everything else go normally)
        if (url.startsWith("https://ac.blooket.com/") && !url.includes("/api/")) {
          if (assetCache.has(url)) {
            const cached = assetCache.get(url);
            return req.respond(cached);
          }
          try {
            const res = await fetch(url, {
              headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                "Referer": "https://play.blooket.com/"
              }
            });
            if (res.ok) {
              const payload = {
                status: res.status,
                contentType: res.headers.get("content-type") || "application/octet-stream",
                body: Buffer.from(await res.arrayBuffer())
              };
              if (assetCache.size < 60 && ["stylesheet", "script", "font"].includes(resourceType)) {
                assetCache.set(url, payload);
              }
              return await req.respond(payload);
            }
          } catch {}
        }

        req.continue();
      });

      page.on("dialog", async (dialog) => {
        broadcastLog("[ALERT] " + dialog.message(), "ok");
        await dialog.accept();
      });

      page.on("response", (res) => {
        if (res.status() === 403 || res.status() === 407) {
          broadcastLog(`[HTTP ${res.status()}] ${res.url().slice(0, 90)}`, "error");
        }
      });

      return page;
    } finally {
      launchingPromise = null;
    }
  })();

  return launchingPromise;
}

wss.on("connection", async (ws) => {
  activeWs = ws;
  const sendLog = (msg, level = "info") => {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: "LOG", msg, level }));
  };

  try {
    sendLog("Launching remote browser...", "info");
    const activePage = await ensureBrowser();

    // Adaptive backpressure stream loop: never queues frames if the network is busy
    let streaming = true;
    const streamLoop = async () => {
      while (streaming && ws.readyState === 1) {
        if (ws.bufferedAmount < 65536) {
          try {
            const buf = await activePage.screenshot({
              type: "jpeg",
              quality: 45,
              optimizeForSpeed: true
            });
            if (ws.readyState === 1) ws.send(buf);
          } catch {}
        }
        await new Promise((r) => setTimeout(r, 120));
      }
    };
    streamLoop();

    if (!activePage.url().includes("play.blooket.com")) {
      sendLog("Loading play.blooket.com/play...", "info");
      await activePage.goto("https://play.blooket.com/play", {
        waitUntil: "domcontentloaded",
        timeout: 60000
      });
    }
    sendLog("Connected to play.blooket.com/play", "ok");

    ws.on("message", async (raw) => {
      try {
        const data = JSON.parse(raw.toString());
        if (data.type === "CLICK") {
          await activePage.mouse.click(data.x, data.y);
        } else if (data.type === "TYPE") {
          await activePage.keyboard.type(data.text, { delay: 10 });
        } else if (data.type === "KEY") {
          await activePage.keyboard.press(data.key);
        } else if (data.type === "NAV") {
          await activePage.goto(data.url, { waitUntil: "domcontentloaded", timeout: 60000 });
          sendLog("Navigated to " + data.url, "ok");
        } else if (data.type === "EVAL") {
          let code = String(data.code || "").trim();
          if (/^javascript:/i.test(code)) {
            code = code.replace(/^javascript:/i, "");
            try { code = decodeURIComponent(code); } catch {}
          }
          sendLog("Executing script (" + code.length + " chars)...", "info");
          const result = await activePage.evaluate((fnBody) => {
            return new Function(fnBody)();
          }, code);
          sendLog("Script executed cleanly." + (result !== undefined ? " Return: " + String(result) : ""), "ok");
        }
      } catch (err) {
        sendLog("Action error: " + err.message, "error");
      }
    });

    ws.on("close", () => {
      streaming = false;
    });
  } catch (err) {
    sendLog("Browser boot error: " + err.message, "error");
  }
});

const port = process.env.PORT || 8080;
server.listen(port, () => console.log("Listening on", port));
