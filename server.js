import express from "express";
import { createServer } from "node:http";
import { SocksProxyAgent } from "socks-proxy-agent";
import net from "node:net";

const PROXIES = [
  process.env.PROXY_URL || "", // Optional: set a clean residential proxy in Render Environment vars
  "socks5://199.66.182.232:4145",
  "socks5://45.61.188.134:44499"
].filter(Boolean);

const app = express();
const server = createServer(app);

app.use(express.raw({ type: "*/*", limit: "10mb" }));

function checkProxyAlive(proxyUrl) {
  return new Promise((resolve) => {
    try {
      const u = new URL(proxyUrl);
      const socket = net.connect({ host: u.hostname, port: Number(u.port) });
      socket.setTimeout(2000);
      socket.on("connect", () => { socket.destroy(); resolve(true); });
      socket.on("timeout", () => { socket.destroy(); resolve(false); });
      socket.on("error", () => { socket.destroy(); resolve(false); });
    } catch {
      resolve(false);
    }
  });
}

async function getWorkingAgent() {
  for (const p of PROXIES) {
    if (await checkProxyAlive(p)) {
      return new SocksProxyAgent(p, { rejectUnauthorized: false });
    }
  }
  return null;
}

const INJECTED_CLIENT_SCRIPT = `
<script>
(function() {
  const PROXY_ORIGIN = window.location.origin;

  function rewriteUrl(url) {
    if (!url || typeof url !== "string") return url;
    if (url.startsWith(PROXY_ORIGIN) || url.startsWith("data:") || url.startsWith("blob:")) return url;
    if (url.startsWith("//")) url = "https:" + url;
    if (url.startsWith("https://play.blooket.com")) {
      return url.replace("https://play.blooket.com", PROXY_ORIGIN);
    }
    if (url.startsWith("https://ac.blooket.com")) {
      return url.replace("https://ac.blooket.com", PROXY_ORIGIN + "/__ac");
    }
    if (url.startsWith("https://api.blooket.com")) {
      return url.replace("https://api.blooket.com", PROXY_ORIGIN + "/__api");
    }
    if (url.startsWith("https://fb.blooket.com")) {
      return url.replace("https://fb.blooket.com", PROXY_ORIGIN + "/__fb");
    }
    if (url.startsWith("https://challenges.cloudflare.com")) {
      return url.replace("https://challenges.cloudflare.com", PROXY_ORIGIN + "/__cf");
    }
    return url;
  }

  const origFetch = window.fetch;
  window.fetch = function(input, init) {
    if (typeof input === "string") {
      input = rewriteUrl(input);
    } else if (input instanceof Request) {
      input = new Request(rewriteUrl(input.url), input);
    }
    return origFetch.call(this, input, init);
  };

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    return origOpen.call(this, method, rewriteUrl(url), ...rest);
  };

  window.addEventListener("DOMContentLoaded", () => {
    const bar = document.createElement("div");
    bar.style.cssText = "position:fixed;bottom:12px;right:12px;z-index:999999;background:#111827;color:#fff;padding:10px;border-radius:10px;box-shadow:0 4px 20px rgba(0,0,0,0.4);font-family:sans-serif;width:280px;border:1px solid #374151;";
    bar.innerHTML = \`
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-size:12px;font-weight:bold;color:#38bdf8;">
        <span>Flowy Script Executor</span>
        <button id="flowy-toggle" style="background:none;border:none;color:#9ca3af;cursor:pointer;font-size:14px;">_</button>
      </div>
      <div id="flowy-body">
        <textarea id="flowy-code" rows="4" placeholder="Paste bookmarklet or JS..." style="width:100%;box-sizing:border-box;background:#030712;color:#a7f3d0;border:1px solid #374151;border-radius:6px;padding:6px;font-family:monospace;font-size:11px;resize:vertical;"></textarea>
        <button id="flowy-run" style="margin-top:6px;width:100%;background:#10b981;color:#fff;border:none;padding:7px;border-radius:6px;font-weight:bold;cursor:pointer;font-size:12px;">Run Script</button>
      </div>
    \`;
    document.body.appendChild(bar);

    const bodyEl = document.getElementById("flowy-body");
    document.getElementById("flowy-toggle").onclick = () => {
      bodyEl.style.display = bodyEl.style.display === "none" ? "block" : "none";
    };

    document.getElementById("flowy-run").onclick = () => {
      let code = document.getElementById("flowy-code").value.trim();
      if (!code) return;
      if (/^javascript:/i.test(code)) {
        code = code.replace(/^javascript:/i, "");
        try { code = decodeURIComponent(code); } catch {}
      }
      const s = document.createElement("script");
      s.textContent = code;
      document.body.appendChild(s);
      s.remove();
    };
  });
})();
</script>
`;

app.all("*", async (req, res) => {
  try {
    let targetHost = "https://play.blooket.com";
    let targetPath = req.originalUrl;
    let useProxy = true;

    if (targetPath.startsWith("/__ac/")) {
      targetHost = "https://ac.blooket.com";
      targetPath = targetPath.replace("/__ac", "");
      useProxy = false;
    } else if (targetPath.startsWith("/__api/")) {
      targetHost = "https://api.blooket.com";
      targetPath = targetPath.replace("/__api", "");
    } else if (targetPath.startsWith("/__fb/")) {
      targetHost = "https://fb.blooket.com";
      targetPath = targetPath.replace("/__fb", "");
    } else if (targetPath.startsWith("/__cf/")) {
      targetHost = "https://challenges.cloudflare.com";
      targetPath = targetPath.replace("/__cf", "");
    }

    const targetUrl = targetHost + targetPath;
    const headers = { ...req.headers };
    delete headers.host;
    delete headers["accept-encoding"];
    delete headers["x-forwarded-for"];
    delete headers["x-forwarded-host"];
    delete headers["x-forwarded-proto"];

    // Spoof modern Windows Chrome headers
    headers["origin"] = "https://play.blooket.com";
    headers["referer"] = "https://play.blooket.com/";
    headers["user-agent"] = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    headers["accept-language"] = "en-US,en;q=0.9";
    headers["sec-ch-ua"] = '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"';
    headers["sec-ch-ua-mobile"] = "?0";
    headers["sec-ch-ua-platform"] = '"Windows"';
    headers["sec-fetch-dest"] = headers["sec-fetch-dest"] || "document";
    headers["sec-fetch-mode"] = headers["sec-fetch-mode"] || "navigate";
    headers["sec-fetch-site"] = headers["sec-fetch-site"] || "same-origin";

const fetchOptions = {
  method: req.method,
  headers,
  redirect: "manual",
  signal: AbortSignal.timeout(10000)
};

    if (!["GET", "HEAD"].includes(req.method) && req.body && req.body.length > 0) {
      fetchOptions.body = req.body;
    }

    if (useProxy) {
      const agent = await getWorkingAgent();
      if (agent) fetchOptions.agent = agent;
    }

    const upstream = await fetch(targetUrl, fetchOptions);

    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (
        lower === "content-security-policy" ||
        lower === "content-security-policy-report-only" ||
        lower === "x-frame-options" ||
        lower === "content-encoding" ||
        lower === "content-length" ||
        lower === "transfer-encoding"
      ) {
        return;
      }
      if (lower === "set-cookie") {
        res.append(
          "Set-Cookie",
          value.replace(/Domain=[^;]+;?/gi, "").replace(/Secure;?/gi, "").replace(/SameSite=None/gi, "SameSite=Lax")
        );
        return;
      }
      res.setHeader(key, value);
    });

    res.status(upstream.status);

    const contentType = upstream.headers.get("content-type") || "";
    if (contentType.includes("text/html")) {
      let html = await upstream.text();
      html = html
        .replace(/https:\/\/ac\.blooket\.com/g, "/__ac")
        .replace(/https:\/\/api\.blooket\.com/g, "/__api")
        .replace(/https:\/\/fb\.blooket\.com/g, "/__fb")
        .replace(/https:\/\/challenges\.cloudflare\.com/g, "/__cf")
        .replace("<head>", "<head>" + INJECTED_CLIENT_SCRIPT);
      return res.send(html);
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
  } catch (err) {
    res.status(502).send("Proxy error: " + err.message);
  }
});

const port = process.env.PORT || 8080;
server.listen(port, () => console.log("Reverse proxy listening on", port));
