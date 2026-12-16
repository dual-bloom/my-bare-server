import express from "express";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import puppeteer from "puppeteer";

const app = express();
app.get("/", (_req, res) => res.send("Remote Runner Online"));

const server = createServer(app);
const wss = new WebSocketServer({ server });

let browser = null;
let page = null;

async function ensureBrowser() {
  if (page && !page.isClosed()) return page;
  if (browser) {
    try { await browser.close(); } catch {}
  }

  browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-blink-features=AutomationControlled",
      "--window-size=1280,720"
    ]
  });

  page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  await page.setUserAgent(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
  );

  // Remove navigator.webdriver flag before page scripts load
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });

  await page.goto("https://play.blooket.com/play", { waitUntil: "domcontentloaded" });
  return page;
}

wss.on("connection", async (ws) => {
  const sendLog = (msg, level = "info") => {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: "LOG", msg, level }));
  };

  try {
    sendLog("Launching remote browser...", "info");
    const activePage = await ensureBrowser();
    sendLog("Connected to play.blooket.com/play", "ok");

    // Stream screen frames at ~10 FPS
    let streaming = true;
    const streamLoop = async () => {
      while (streaming && ws.readyState === 1) {
        try {
          const buf = await activePage.screenshot({ type: "jpeg", quality: 65 });
          if (ws.readyState === 1) ws.send(buf);
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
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
          await activePage.evaluate((fnBody) => {
            new Function(fnBody)();
          }, code);
          sendLog("Script executed cleanly inside page.", "ok");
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
