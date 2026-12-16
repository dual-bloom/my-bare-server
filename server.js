import express from "express";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import puppeteer from "puppeteer-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import chromium from "@sparticuz/chromium";

puppeteer.use(StealthPlugin());

// Replace YOUR_PROXY_IP:PORT with your actual SOCKS5 proxy address and port
const DEFAULT_PROXY = "socks5://45.61.188.134:44499";
const PROXY_URL = (process.env.PROXY_URL || DEFAULT_PROXY).trim();

const app = express();
app.get("/", (_req, res) => res.send("Remote Runner Online (" + (PROXY_URL ? "Proxy Active" : "No Proxy") + ")"));

const server = createServer(app);
const wss = new WebSocketServer({ server });

let browser = null;
let page = null;
let activeWs = null;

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

  const launchArgs = [
    ...chromium.args,
    "--disable-blink-features=AutomationControlled",
    "--window-size=1280,720"
  ];

  if (PROXY_URL && !PROXY_URL.includes("YOUR_PROXY_IP")) {
    launchArgs.push(`--proxy-server=${PROXY_URL}`);
  }

  browser = await puppeteer.launch({
    args: launchArgs,
    defaultViewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    executablePath: await chromium.executablePath(),
    headless: chromium.headless
  });

page = await browser.newPage();

  // Fetch static CSS/JS assets from ac.blooket.com directly if the proxy IP gets 403 on the CDN
  await page.setRequestInterception(true);
  page.on("request", async (req) => {
    const url = req.url();
    if (url.startsWith("https://ac.blooket.com/")) {
      try {
        const res = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Referer": "https://play.blooket.com/"
          }
        });
        if (res.ok) {
          const body = Buffer.from(await res.arrayBuffer());
          await req.respond({
            status: res.status,
            contentType: res.headers.get("content-type") || "application/javascript",
            body
          });
          return;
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

  await page.goto("https://play.blooket.com/play", { waitUntil: "domcontentloaded" });
  return page;
}

wss.on("connection", async (ws) => {
  activeWs = ws;
  const sendLog = (msg, level = "info") => {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: "LOG", msg, level }));
  };

  try {
    const proxyActive = Boolean(PROXY_URL && !PROXY_URL.includes("YOUR_PROXY_IP"));
    sendLog(
      proxyActive ? `Launching remote browser via ${PROXY_URL}...` : "Launching remote browser (NO PROXY_URL SET)...",
      proxyActive ? "info" : "error"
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
