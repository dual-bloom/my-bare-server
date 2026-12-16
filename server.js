import express from "express";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import puppeteer from "puppeteer-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import chromium from "@sparticuz/chromium";
import ProxyChain from "proxy-chain";

puppeteer.use(StealthPlugin());

const app = express();
app.get("/", (_req, res) => res.send("Remote Runner Online"));

const server = createServer(app);
const wss = new WebSocketServer({ server });

let browser = null;
let page = null;
let activeWs = null;
let anonymizedProxyUrl = null;

function broadcastLog(msg, level = "info") {
  if (activeWs && activeWs.readyState === 1) {
    activeWs.send(JSON.stringify({ type: "LOG", msg, level }));
  }
}

async function ensureBrowser() {
  if (page && !page.isClosed()) return page;
  if (browser) {
    try { await browser.close(); } catch {}
  }

  let rawProxy = (process.env.PROXY_URL || "").trim();
  const proxyUser = (process.env.PROXY_USER || "").trim();
  const proxyPass = (process.env.PROXY_PASS || "").trim();

  // Build full socks5://user:pass@host:port URL if credentials are provided separately
  if (rawProxy && proxyUser && proxyPass && !rawProxy.includes("@")) {
    const [proto, rest] = rawProxy.split("://");
    rawProxy = `${proto}://${encodeURIComponent(proxyUser)}:${encodeURIComponent(proxyPass)}@${rest}`;
  }

  const launchArgs = [
    ...chromium.args,
    "--disable-blink-features=AutomationControlled",
    "--window-size=1280,720"
  ];

  if (rawProxy) {
    // Bridge SOCKS5 (and auth) into a local HTTP proxy URL that Chromium supports natively
    if (!anonymizedProxyUrl) {
      anonymizedProxyUrl = await ProxyChain.anonymizeProxy(rawProxy);
    }
    launchArgs.push(`--proxy-server=${anonymizedProxyUrl}`);
  }

  browser = await puppeteer.launch({
    args: launchArgs,
    defaultViewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    executablePath: await chromium.executablePath(),
    headless: chromium.headless
  });

  page = await browser.newPage();

  page.on("dialog", async (dialog) => {
    broadcastLog("[ALERT] " + dialog.message(), "ok");
    await dialog.accept();
  });

  page.on("response", (res) => {
    if (res.status() === 403 || res.status() === 407) {
      broadcastLog(`[HTTP ${res.status()}] ${res.url().slice(0, 90)}`, "error");
    }
  });

  await page.goto("https://play.blooket.com/play", { waitUntil: "domcontentloaded" });
  return page;
}

wss.on("connection", async (ws) => {
  activeWs = ws;
  const sendLog = (msg, level = "info") => {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: "LOG", msg, level }));
  };

  try {
    const hasProxy = Boolean((process.env.PROXY_URL || "").trim());
    sendLog(
      hasProxy ? "Launching remote browser via SOCKS5 bridge..." : "Launching remote browser (NO PROXY_URL SET)...",
      hasProxy ? "info" : "error"
    );
    const activePage = await ensureBrowser();
    sendLog("Connected to play.blooket.com/play", "ok");

    let streaming = true;
    const streamLoop = async () => {
      while (streaming && ws.readyState === 1) {
        try {
          const buf = await activePage.screenshot({ type: "jpeg", quality: 65 });
          if (ws.readyState === 1) ws.send(buf);
        } catch {}
        await new Promise((r) => setTimeout(r, 120));
      }
    };
    streamLoop();

    ws.on("message", async (raw) => {
      try {
        const data = JSON.parse(raw.toString());
        if (data.type === "CLICK") {
          await activePage.mouse.click(data.x, data.y);
        } else if (data.type === "TYPE") {
          await activePage.keyboard.type(data.text, { delay: 20 });
        } else if (data.type === "KEY") {
          await activePage.keyboard.press(data.key);
        } else if (data.type === "NAV") {
          await activePage.goto(data.url, { waitUntil: "domcontentloaded" });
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
