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
let cdpSession = null;
let lastInputTime = 0;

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
        "--disable-web-security",
        "--disable-smooth-scrolling",
        "--animation-duration-scale=0",
        "--window-size=800,450"
      ];

      if (activeProxy) {
        launchArgs.push(`--proxy-server=${activeProxy}`);
      } else {
        broadcastLog("No working proxies responded; falling back to direct IP...", "error");
      }

      browser = await launchChromiumWithRetry({
        acceptInsecureCerts: true,
        args: launchArgs,
        defaultViewport: { width: 800, height: 450, deviceScaleFactor: 1 },
        headless: chromium.headless
      });

      page = await browser.newPage();
      await page.setBypassCSP(true);

      await page.evaluateOnNewDocument(() => {
        const style = document.createElement("style");
        style.textContent = "*, *::before, *::after { animation: none !important; transition: none !important; }";
        document.addEventListener("DOMContentLoaded", () => {
          (document.head || document.documentElement).appendChild(style);
        });
      });

      await page.setRequestInterception(true);
      page.on("request", async (req) => {
        const url = req.url();
        const resourceType = req.resourceType();

        if (
          url.includes("google-analytics.com") ||
          url.includes("googletagmanager.com") ||
          url.includes("sentry.io") ||
          resourceType === "media"
        ) {
          return req.abort();
        }

        if (url.startsWith("https://ac.blooket.com/") && !url.includes("/api/")) {
          if (assetCache.has(url)) {
            return req.respond(assetCache.get(url));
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

      page.on("pageerror", (err) => {
        broadcastLog("[PAGE JS ERROR] " + err.message, "error");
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

async function startScreencast(activePage, ws) {
  if (cdpSession) {
    try { await cdpSession.detach(); } catch {}
    cdpSession = null;
  }

  let lastSent = 0;
  cdpSession = await activePage.createCDPSession();
  cdpSession.on("Page.screencastFrame", async ({ data, sessionId }) => {
    try {
      const now = Date.now();
      // Briefly yield CPU to pending mouse/keyboard events before acking the next frame
      if (now - lastInputTime < 80) {
        await new Promise((r) => setTimeout(r, 80));
      }
      await cdpSession.send("Page.screencastFrameAck", { sessionId });
      if (ws.readyState === 1 && ws.bufferedAmount < 32768 && now - lastSent >= 120) {
        lastSent = now;
        ws.send(Buffer.from(data, "base64"));
      }
    } catch {}
  });

  await cdpSession.send("Page.startScreencast", {
    format: "jpeg",
    quality: 35,
    maxWidth: 800,
    maxHeight: 450,
    everyNthFrame: 4
  });
}

wss.on("connection", async (ws) => {
  activeWs = ws;
  const sendLog = (msg, level = "info") => {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: "LOG", msg, level }));
  };

  try {
    sendLog("Launching remote browser...", "info");
    const activePage = await ensureBrowser();

    await startScreencast(activePage, ws);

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
        lastInputTime = Date.now();

        if (data.type === "CLICK" && cdpSession) {
          const x = Math.round(data.x);
          const y = Math.round(data.y);
          cdpSession.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }).catch(() => {});
          cdpSession.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }).catch(() => {});
        } else if (data.type === "TYPE" && cdpSession) {
          // Instant text insertion in 1 single CDP call instead of key-by-key typing
          cdpSession.send("Input.insertText", { text: String(data.text || "") }).catch(() => {});
        } else if (data.type === "KEY") {
          activePage.keyboard.press(data.key).catch(() => {});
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

          await activePage.evaluate((scriptCode) => {
            const s = document.createElement("script");
            s.textContent = scriptCode;
            (document.head || document.documentElement).appendChild(s);
            s.remove();
          }, code);

          sendLog("Script injected & executed.", "ok");
        }
      } catch (err) {
        sendLog("Action error: " + err.message, "error");
      }
    });

    ws.on("close", async () => {
      if (cdpSession) {
        try {
          await cdpSession.send("Page.stopScreencast");
          await cdpSession.detach();
        } catch {}
        cdpSession = null;
      }
    });
  } catch (err) {
    sendLog("Browser boot error: " + err.message, "error");
  }
});

const port = process.env.PORT || 8080;
server.listen(port, () => console.log("Listening on", port));
