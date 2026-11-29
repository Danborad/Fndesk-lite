// UGDesk Lite - 绿联 UGOS Pro 桌面图标工坊轻量后端
// 纯净 Node.js 原生服务，零外部依赖

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const { execSync } = require("child_process");
const { URL } = require("url");
const os = require("os");

const PORT = parseInt(process.env.PORT || process.env.UGDESK_PORT || "12010", 10);
const DATA_DIR = path.resolve(process.env.UGAPP_DATA_DIR || path.join(__dirname, "..", "data"));
const WWW_DIR = path.resolve(process.env.UGAPP_WWW_DIR || path.join(__dirname, "..", "www"));
const CONFIG_FILE = path.join(DATA_DIR, "data.json");
const PW_FILE = path.join(DATA_DIR, "pw.json");
const IMG_DIR = path.join(DATA_DIR, "img");

// 绿联 UGOS Pro 桌面注入与安全还原配置
const DESKTOP_WWW_DIR = "/ugreen/@appstore/com.ugreen.desktop/www";
const TARGET_INDEX = path.join(DESKTOP_WWW_DIR, "index.html");
const TARGET_INDEX_GZ = path.join(DESKTOP_WWW_DIR, "index.html.gz");
const DATA_BACKUP_INDEX = path.join(DATA_DIR, "index.html.original");
const INJECT_JS_DEST = path.join(DESKTOP_WWW_DIR, "static", "ugdesk-desktop.js");
const INJECT_JS_DEST_GZ = path.join(DESKTOP_WWW_DIR, "static", "ugdesk-desktop.js.gz");

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(IMG_DIR)) fs.mkdirSync(IMG_DIR, { recursive: true });
  if (!fs.existsSync(CONFIG_FILE)) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify([], null, 2), "utf8");
  }
}
ensureDirs();

function ensureOriginalBackup() {
  try {
    if (!fs.existsSync(DATA_BACKUP_INDEX) && fs.existsSync(TARGET_INDEX)) {
      const content = fs.readFileSync(TARGET_INDEX, "utf8");
      if (!content.includes("ugdesk-desktop-inject")) {
        fs.writeFileSync(DATA_BACKUP_INDEX, content, "utf8");
      }
    }
  } catch (e) {
    console.warn("[UGDesk Lite] 备份桌面 index.html 警告:", e.message);
  }
}
ensureOriginalBackup();

function getDesktopStatus() {
  if (!fs.existsSync(TARGET_INDEX)) {
    return { injected: false, hasBackup: false };
  }
  try {
    const content = fs.readFileSync(TARGET_INDEX, "utf8");
    const injected = content.includes("ugdesk-desktop-inject");
    const hasBackup = fs.existsSync(DATA_BACKUP_INDEX);
    return { injected, hasBackup };
  } catch (_) {
    return { injected: false, hasBackup: false };
  }
}

function writeWithGzip(filePath, contentBuf) {
  fs.writeFileSync(filePath, contentBuf);
  try { fs.chmodSync(filePath, 0o644); } catch (_) {}
  const gzPath = `${filePath}.gz`;
  try {
    fs.writeFileSync(gzPath, zlib.gzipSync(contentBuf));
    fs.chmodSync(gzPath, 0o644);
  } catch (_) {}
}

function applyDesktop() {
  ensureOriginalBackup();
  if (!fs.existsSync(TARGET_INDEX)) {
    throw new Error("未找到绿联桌面文件: " + TARGET_INDEX);
  }
  const localInjectJs = path.join(WWW_DIR, "static", "ugdesk-desktop.js");
  if (fs.existsSync(localInjectJs)) {
    const destDir = path.dirname(INJECT_JS_DEST);
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    const jsBuf = fs.readFileSync(localInjectJs);
    writeWithGzip(INJECT_JS_DEST, jsBuf);
  }

  let content = fs.readFileSync(TARGET_INDEX, "utf8");
  let stamp = Date.now();
  try { stamp = Math.floor(fs.statSync(localInjectJs).mtimeMs); } catch (_) {}
  const injectTag = `<script id="ugdesk-desktop-inject" src="/static/ugdesk-desktop.js?v=${stamp}"></script>`;
  const tagRe = /<script id="ugdesk-desktop-inject"[^>]*><\/script>/;
  if (tagRe.test(content)) {
    content = content.replace(tagRe, injectTag);
  } else if (content.includes("</body>")) {
    content = content.replace("</body>", `${injectTag}</body>`);
  } else {
    content += injectTag;
  }
  writeWithGzip(TARGET_INDEX, Buffer.from(content, "utf8"));
  return true;
}

function restoreDesktop() {
  let restored = false;
  if (fs.existsSync(DATA_BACKUP_INDEX)) {
    const origBuf = fs.readFileSync(DATA_BACKUP_INDEX);
    writeWithGzip(TARGET_INDEX, origBuf);
    restored = true;
  } else if (fs.existsSync(TARGET_INDEX)) {
    let cur = fs.readFileSync(TARGET_INDEX, "utf8");
    cur = cur.replace(/<script id="ugdesk-desktop-inject"[^>]*><\/script>/g, "");
    writeWithGzip(TARGET_INDEX, Buffer.from(cur, "utf8"));
    restored = true;
  }
  for (const f of [INJECT_JS_DEST, INJECT_JS_DEST_GZ]) {
    if (fs.existsSync(f)) {
      try { fs.unlinkSync(f); } catch (_) {}
    }
  }
  return restored;
}

function getLanIp() {
  try {
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      for (const net of ifaces[name]) {
        if (net.family === "IPv4" && !net.internal && (net.address.startsWith("192.168.") || net.address.startsWith("10.") || net.address.startsWith("172."))) {
          return net.address;
        }
      }
    }
  } catch (_) {}
  return "127.0.0.1";
}

const PRESET_ICONS = {
  docker: { name: "Docker", color: "#0db7ed", svg: `<svg viewBox="0 0 24 24" fill="#0db7ed"><path d="M13.983 11.078h2.119a.186.186 0 00.186-.185V9.006a.186.186 0 00-.186-.186h-2.119a.185.185 0 00-.185.185v1.888c0 .102.083.185.185.185m-2.954-5.43h2.118a.186.186 0 00.186-.186V3.574a.186.186 0 00-.186-.185h-2.118a.185.185 0 00-.185.185v1.888c0 .102.082.186.185.186m0 2.715h2.118a.187.187 0 00.186-.186V6.29a.186.186 0 00-.186-.185h-2.118a.185.185 0 00-.185.185v1.887c0 .102.082.186.185.186m-2.953 0h2.118a.186.186 0 00.186-.186V6.29a.186.186 0 00-.186-.185H8.076a.185.185 0 00-.185.185v1.887c0 .102.082.186.185.186m0 2.715h2.118a.187.187 0 00.186-.186V9.006a.186.186 0 00-.186-.186H8.076a.185.185 0 00-.185.185v1.888c0 .102.082.185.185.185m-2.954 0h2.119a.186.186 0 00.185-.185V9.006a.185.185 0 00-.185-.186H5.122a.185.185 0 00-.185.185v1.888c0 .102.083.185.185.185m17.067 1.836c-.45-.292-1.346-.42-2.316-.363-.19-1.285-.92-2.348-1.996-2.92l-.337-.183-.243.303c-.66.822-1.07 1.874-1.155 3.01H1.054a.87.87 0 00-.868.868c0 2.378.93 4.607 2.622 6.275C4.4 22.38 6.54 23.2 8.85 23.2c5.96 0 10.988-3.77 12.876-9.176.697.043 1.63-.09 2.228-.69.21-.21.05-.62-.27-.68z"/></svg>` },
  qinglong: { name: "青龙面板", color: "#10b981", svg: `<svg viewBox="0 0 24 24" fill="#10b981"><path d="M12 2L2 7l10 5 10-5-10-5zm0 9l-8-4v8l8 5 8-5v-8l-8 4zm0 2.5l5.5-3.5v5L12 18.5 6.5 15v-5l5.5 3.5z"/></svg>` },
  newapi: { name: "New-API", color: "#3b82f6", svg: `<svg viewBox="0 0 24 24" fill="#3b82f6"><path d="M12 2a10 10 0 1010 10A10 10 0 0012 2zm1 14.93V15h-2v1.93A8 8 0 014.07 13H6v-2H4.07A8 8 0 0111 4.07V6h2V4.07A8 8 0 0119.93 11H18v2h1.93A8 8 0 0113 16.93zM12 7a5 5 0 105 5 5 5 0 00-5-5z"/></svg>` },
  jellyfin: { name: "Jellyfin", color: "#00a4dc", svg: `<svg viewBox="0 0 24 24" fill="#00a4dc"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 14.5v-9l6 4.5-6 4.5z"/></svg>` },
  plex: { name: "Plex", color: "#e5a00d", svg: `<svg viewBox="0 0 24 24" fill="#e5a00d"><path d="M11.643 0H4.68l7.587 12-7.587 12h6.963l7.587-12z"/></svg>` },
  emby: { name: "Emby", color: "#52B54B", svg: `<svg viewBox="0 0 24 24" fill="#52B54B"><path d="M11.02 2.05L2.3 6.94c-.6.34-.97.97-.97 1.66v9.79c0 .69.37 1.32.97 1.66l8.72 4.89c.61.34 1.35.34 1.96 0l8.72-4.89c.6-.34.97-.97.97-1.66V8.6c0-.69-.37-1.32-.97-1.66l-8.72-4.89a1.98 1.98 0 00-1.96 0zm-1.02 5.95l6 4-6 4V8z"/></svg>` },
  portainer: { name: "Portainer", color: "#13bef9", svg: `<svg viewBox="0 0 24 24" fill="#13bef9"><path d="M12 2a10 10 0 1010 10A10 10 0 0012 2zm1 14.93V15h-2v1.93A8 8 0 014.07 13H6v-2H4.07A8 8 0 0111 4.07V6h2V4.07A8 8 0 0119.93 11H18v2h1.93A8 8 0 0113 16.93zM12 8a4 4 0 104 4 4 4 0 00-4-4z"/></svg>` },
  alist: { name: "Alist", color: "#1677ff", svg: `<svg viewBox="0 0 24 24" fill="#1677ff"><path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM14 13v4h-4v-4H7l5-5 5 5h-3z"/></svg>` },
  nginx: { name: "Nginx", color: "#009639", svg: `<svg viewBox="0 0 24 24" fill="#009639"><path d="M12 0L1.605 6v12L12 24l10.395-6V6L12 0zm5.175 16.65L12 8.85v7.8H9.375V7.35l5.25 7.8v-7.8h2.55v9.3z"/></svg>` },
  homeassistant: { name: "Home Assistant", color: "#03a9f4", svg: `<svg viewBox="0 0 24 24" fill="#03a9f4"><path d="M12 3L2 12h3v8h6v-6h2v6h6v-8h3L12 3z"/></svg>` },
  vaultwarden: { name: "Vaultwarden", color: "#175ddc", svg: `<svg viewBox="0 0 24 24" fill="#175ddc"><path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm0 10.99h7c-.53 4.12-3.28 7.79-7 8.94V12H5V6.3l7-3.11v8.8z"/></svg>` }
};

function matchPresetIcon(meta = {}) {
  const text = `${meta.title || ""} ${meta.name || ""} ${meta.image || ""} ${meta.url || ""}`.toLowerCase();
  for (const [key, item] of Object.entries(PRESET_ICONS)) {
    if (text.includes(key) || text.includes(item.name.toLowerCase())) {
      return {
        brand: item.name,
        color: item.color,
        dataUrl: `data:image/svg+xml;base64,${Buffer.from(item.svg).toString("base64")}`
      };
    }
  }
  return null;
}

function hasPassword() {
  if (!fs.existsSync(PW_FILE)) return false;
  try {
    const json = JSON.parse(fs.readFileSync(PW_FILE, "utf8"));
    return Boolean(json && json.hash);
  } catch (_) {
    return false;
  }
}

function verifyPassword(pwd) {
  if (!hasPassword()) return true;
  try {
    const json = JSON.parse(fs.readFileSync(PW_FILE, "utf8"));
    const hash = crypto.createHash("sha256").update(String(pwd)).digest("hex");
    return json.hash === hash;
  } catch (_) {
    return false;
  }
}

function setPassword(newPwd) {
  const hash = crypto.createHash("sha256").update(String(newPwd)).digest("hex");
  fs.writeFileSync(PW_FILE, JSON.stringify({ hash, updatedAt: new Date().toISOString() }, null, 2), "utf8");
}

function getAuthSecret() {
  try {
    if (fs.existsSync(PW_FILE)) {
      const json = JSON.parse(fs.readFileSync(PW_FILE, "utf8"));
      if (json && json.hash) return `ugdesk_secret_${json.hash}`;
    }
  } catch (_) {}
  return "ugdesk_default_secret";
}

function createAuthToken() {
  const payload = `${Date.now()}.${crypto.randomBytes(12).toString("hex")}`;
  const sig = crypto.createHmac("sha256", getAuthSecret()).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

function verifyAuthToken(token) {
  if (!hasPassword()) return true;
  if (!token || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const payload = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac("sha256", getAuthSecret()).update(payload).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(parts[2], "utf8"), Buffer.from(expected, "utf8"));
  } catch (_) {
    return false;
  }
}

function getRequestToken(req) {
  const headerToken = req.headers["x-auth-token"];
  if (headerToken) return String(headerToken).trim();
  const auth = req.headers["authorization"];
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  return "";
}

function readIcons() {
  try {
    if (!fs.existsSync(CONFIG_FILE)) return [];
    const content = fs.readFileSync(CONFIG_FILE, "utf8").trim();
    if (!content) return [];
    const data = JSON.parse(content);
    return Array.isArray(data) ? data : [];
  } catch (e) {
    console.error("[UGDesk Lite] 读取 data.json 失败:", e.message);
    return [];
  }
}

function writeIcons(icons) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(icons, null, 2), "utf8");
}

function getDockerContainers() {
  try {
    const output = execSync("docker ps --format '{\"name\":\"{{.Names}}\",\"image\":\"{{.Image}}\",\"ports\":\"{{.Ports}}\",\"status\":\"{{.Status}}\"}' 2>/dev/null", {
      encoding: "utf8",
      timeout: 5000
    });
    const lines = output.split("\n").map(l => l.trim()).filter(Boolean);
    const containers = [];
    const lanIp = getLanIp();
    for (const line of lines) {
      try {
        const item = JSON.parse(line);
        let hostPort = "";
        const portMatches = item.ports.match(/(?:0\.0\.0\.0|:::|\[::\]):(\d+)->/g);
        if (portMatches && portMatches.length > 0) {
          const match = portMatches[0].match(/:(\d+)->/);
          if (match) hostPort = match[1];
        } else {
          const rawMatch = item.ports.match(/(\d+)\/tcp/);
          if (rawMatch) hostPort = rawMatch[1];
        }
        const preset = matchPresetIcon({ name: item.name, image: item.image, port: hostPort });
        containers.push({
          name: item.name,
          image: item.image,
          hostPort,
          portsText: item.ports,
          status: item.status,
          lanUrl: hostPort ? `http://${lanIp}:${hostPort}` : "",
          matchedBrand: preset ? preset.brand : "",
          presetDataUrl: preset ? preset.dataUrl : ""
        });
      } catch (_) {}
    }
    return containers;
  } catch (e) {
    console.warn("[UGDesk Lite] 获取 Docker 容器失败:", e.message);
    return [];
  }
}

function isValidImageBuffer(buf, contentType = "") {
  if (!buf || buf.length < 10) return false;
  const prefix = buf.slice(0, 200).toString("utf8").trim().toLowerCase();
  if (prefix.startsWith("<!doctype") || prefix.startsWith("<html") || prefix.includes("<head") || prefix.includes("<body") || prefix.includes("<script")) {
    return false;
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.slice(0, 3).toString("ascii") === "GIF") return "image/gif";
  if (buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00) return "image/x-icon";
  if (buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (prefix.startsWith("<svg") || (prefix.startsWith("<?xml") && prefix.includes("<svg")) || prefix.includes("<svg xmlns=")) return "image/svg+xml";
  if (contentType.startsWith("image/") && !prefix.includes("<")) return contentType.split(";")[0].trim();
  return false;
}

const MAX_HTTP_BYTES = 10 * 1024 * 1024;
function httpGet(getUrl, isBinary = false, redirects = 0) {
  if (redirects > 5) return Promise.reject(new Error("重定向过多"));
  return new Promise((resolve, reject) => {
    try {
      const u = new URL(getUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        return reject(new Error("仅支持 http/https 协议"));
      }
      const client = u.protocol === "https:" ? https : http;
      const req = client.get(getUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          "Accept": isBinary ? "image/*,*/*" : "text/html,application/xhtml+xml,application/xml;q=0.9,image/*,*/*;q=0.8"
        },
        timeout: 4000,
        rejectUnauthorized: false
      }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const nextUrl = new URL(res.headers.location, getUrl).href;
          res.resume();
          return resolve(httpGet(nextUrl, isBinary, redirects + 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        const chunks = [];
        let totalBytes = 0;
        res.on("data", c => {
          totalBytes += c.length;
          if (totalBytes > MAX_HTTP_BYTES) {
            req.destroy();
            res.destroy();
            return reject(new Error("响应体过大"));
          }
          chunks.push(c);
        });
        res.on("end", () => {
          resolve({ contentType: res.headers["content-type"] || "", buffer: Buffer.concat(chunks) });
        });
      });
      req.on("error", reject);
      req.on("timeout", () => { req.destroy(); reject(new Error("请求超时")); });
    } catch (e) {
      reject(e);
    }
  });
}

async function fetchOnlineImageAsDataUrl(imgUrl) {
  let cleanUrl = String(imgUrl || "").trim();
  if (!cleanUrl) throw new Error("图片地址不能为空");
  if (cleanUrl.startsWith("data:image/")) return cleanUrl;
  if (!/^https?:\/\//i.test(cleanUrl)) cleanUrl = "http://" + cleanUrl;
  const { contentType, buffer } = await httpGet(cleanUrl, true);
  const mime = isValidImageBuffer(buffer, contentType);
  if (!mime) throw new Error("目标地址返回的不是有效图片");
  return `data:${mime};base64,${buffer.toString("base64")}`;
}

async function fetchFaviconFromUrl(targetUrl, meta = {}) {
  const lanIp = getLanIp();
  const hosts = [];
  let cleanInput = String(targetUrl || "").trim().replace(/^:+/, "");

  if (/^\d+$/.test(cleanInput)) {
    hosts.push(`http://127.0.0.1:${cleanInput}`, `http://${lanIp}:${cleanInput}`, `https://127.0.0.1:${cleanInput}`, `https://${lanIp}:${cleanInput}`);
  } else {
    const containers = getDockerContainers();
    const matchedCont = containers.find(c => c.name.toLowerCase() === cleanInput.toLowerCase());
    if (matchedCont && matchedCont.hostPort) {
      hosts.push(`http://127.0.0.1:${matchedCont.hostPort}`, `http://${lanIp}:${matchedCont.hostPort}`);
    }
    let finalUrl = cleanInput;
    if (!/^https?:\/\//i.test(finalUrl)) finalUrl = `http://${finalUrl}`;
    hosts.push(finalUrl);
  }

  for (const host of hosts) {
    try {
      const parsed = new URL(host);
      const baseUrl = `${parsed.protocol}//${parsed.host}`;
      const candidates = [];
      try {
        const page = await httpGet(host, false);
        const html = page.buffer.toString("utf8");
        const iconMatches = html.match(/<link[^>]+(?:icon|apple-touch-icon|shortcut)[^>]*>/gi) || [];
        for (const tag of iconMatches) {
          const hrefMatch = tag.match(/href=["']?([^"\s>]+)["']?/i);
          if (hrefMatch && hrefMatch[1]) candidates.push(new URL(hrefMatch[1], host).href);
        }
      } catch (_) {}
      candidates.push(
        `${baseUrl}/logo.svg`, `${baseUrl}/logo.png`, `${baseUrl}/favicon.svg`,
        `${baseUrl}/favicon.png`, `${baseUrl}/favicon.ico`, `${baseUrl}/apple-touch-icon.png`,
        `${baseUrl}/assets/logo.png`, `${baseUrl}/static/favicon.ico`
      );
      for (const cUrl of candidates) {
        try {
          const res = await httpGet(cUrl, true);
          const mime = isValidImageBuffer(res.buffer, res.contentType);
          if (mime) return `data:${mime};base64,${res.buffer.toString("base64")}`;
        } catch (_) {}
      }
    } catch (_) {}
  }

  const preset = matchPresetIcon({ ...meta, url: targetUrl });
  if (preset) return preset.dataUrl;
  throw new Error("未能探测到有效图标，可点击上传本地图片或稍后重试");
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, x-auth-token"
  });
  res.end(JSON.stringify(data));
}

function sendText(res, statusCode, text, contentType = "text/plain; charset=utf-8") {
  res.writeHead(statusCode, { "Content-Type": contentType, "Access-Control-Allow-Origin": "*" });
  res.end(text);
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let aborted = false;
    req.on("data", chunk => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > 10 * 1024 * 1024) {
        aborted = true;
        req.destroy();
        return reject(new Error("请求体过大"));
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      const body = Buffer.concat(chunks).toString("utf8");
      if (!body.trim()) return resolve({});
      try { resolve(JSON.parse(body)); } catch (_) { reject(new Error("JSON 格式错误")); }
    });
    req.on("error", err => { if (!aborted) reject(err); });
  });
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".webp": "image/webp"
};

function serveStatic(req, res, pathname) {
  let relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\//, "");

  if (relativePath.startsWith("deskdata/img/") || relativePath.startsWith("api/img/")) {
    const imgName = relativePath.replace(/^(deskdata|api)\/img\//, "");
    const resolvedImgDir = path.resolve(IMG_DIR) + path.sep;
    const fullPath = path.resolve(IMG_DIR, imgName);
    if (!fullPath.startsWith(resolvedImgDir)) return sendText(res, 403, "Forbidden");
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream", "Cache-Control": "no-cache, must-revalidate", "Access-Control-Allow-Origin": "*" });
      return fs.createReadStream(fullPath).pipe(res);
    }
  }

  const staticBase = path.resolve(WWW_DIR);
  const targetPath = path.resolve(staticBase, relativePath);
  if (targetPath !== staticBase && !targetPath.startsWith(staticBase + path.sep)) {
    return sendText(res, 403, "Forbidden");
  }
  if (fs.existsSync(targetPath) && fs.statSync(targetPath).isFile()) {
    const ext = path.extname(targetPath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream", "Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*" });
    return fs.createReadStream(targetPath).pipe(res);
  }
  const indexFallback = path.join(staticBase, "index.html");
  if (fs.existsSync(indexFallback)) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Access-Control-Allow-Origin": "*" });
    return fs.createReadStream(indexFallback).pipe(res);
  }
  return sendText(res, 404, "404 Not Found");
}

async function handleRequest(req, res) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, x-auth-token"
    });
    return res.end();
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
  const pathname = parsedUrl.pathname;

  const isPublicApi =
    (pathname === "/api/status" && req.method === "GET") ||
    (pathname === "/api/desktop-status" && req.method === "GET") ||
    (pathname === "/api/icons" && req.method === "GET") ||
    (pathname.startsWith("/api/img/") && req.method === "GET") ||
    (pathname === "/api/login" && req.method === "POST");

  if (pathname.startsWith("/api/img/") && req.method === "GET") {
    return serveStatic(req, res, pathname);
  }

  if (pathname.startsWith("/api/") && !isPublicApi && hasPassword()) {
    if (!verifyAuthToken(getRequestToken(req))) {
      return sendJson(res, 401, { success: false, message: "未登录或登录已过期" });
    }
  }

  if (pathname === "/api/status" && req.method === "GET") {
    return sendJson(res, 200, {
      success: true,
      ready: true,
      version: "1.0.0",
      platform: "ugos-pro",
      hasPassword: hasPassword(),
      appName: "com.danborad.ugdesk",
      nodeVersion: process.version,
      lanIp: getLanIp()
    });
  }

  if (pathname === "/api/desktop-status" && req.method === "GET") {
    return sendJson(res, 200, { success: true, ...getDesktopStatus() });
  }

  if (pathname === "/api/apply-desktop" && req.method === "POST") {
    try {
      applyDesktop();
      return sendJson(res, 200, { success: true, message: "绿联桌面悬浮快捷坞已立即生效！请刷新绿联桌面查看。" });
    } catch (e) {
      return sendJson(res, 500, { success: false, message: "立即生效失败: " + e.message });
    }
  }

  if (pathname === "/api/restore-desktop" && req.method === "POST") {
    try {
      restoreDesktop();
      return sendJson(res, 200, { success: true, message: "绿联桌面已彻底安全还原至官方纯净状态！" });
    } catch (e) {
      return sendJson(res, 500, { success: false, message: "还原桌面失败: " + e.message });
    }
  }

  if (pathname === "/api/login" && req.method === "POST") {
    const body = await parseJsonBody(req);
    if (!hasPassword()) {
      if (body.password) setPassword(body.password);
      return sendJson(res, 200, { success: true, message: "初始密码设置成功", token: createAuthToken() });
    }
    if (verifyPassword(body.password)) {
      return sendJson(res, 200, { success: true, message: "登录成功", token: createAuthToken() });
    }
    return sendJson(res, 401, { success: false, message: "管理密码错误" });
  }

  if (pathname === "/api/change-password" && req.method === "POST") {
    const body = await parseJsonBody(req);
    if (hasPassword() && !verifyPassword(body.oldPassword)) {
      return sendJson(res, 400, { success: false, message: "原密码不正确" });
    }
    if (!body.newPassword || body.newPassword.length < 1) {
      return sendJson(res, 400, { success: false, message: "新密码不能为空" });
    }
    setPassword(body.newPassword);
    return sendJson(res, 200, { success: true, message: "管理密码已更新" });
  }

  if (pathname === "/api/icons" && req.method === "GET") {
    const icons = readIcons();
    const result = icons.map(item => ({
      ...item,
      updatedAt: item.updatedAt || Date.now()
    }));
    return sendJson(res, 200, { success: true, icons: result });
  }

  if (pathname === "/api/icons" && req.method === "POST") {
    const body = await parseJsonBody(req);
    if (!body.fndata_Title) return sendJson(res, 400, { success: false, message: "缺少应用标题" });

    const icons = readIcons();
    let targetId = body.id ? parseInt(body.id, 10) : null;
    if (!targetId) {
      targetId = icons.length > 0 ? Math.max(...icons.map(i => parseInt(i.id || 0, 10))) + 1 : 1;
    }
    const existingIdx = icons.findIndex(i => parseInt(i.id, 10) === targetId);
    let lanPic = body.fndata_LanPic || "";
    let rawPic = body.fndata_RawPic || "";

    if (body.rawIconDataUrl && body.rawIconDataUrl.startsWith("data:")) {
      let rawExt = "png";
      if (body.rawIconDataUrl.includes("image/svg+xml")) rawExt = "svg";
      else if (body.rawIconDataUrl.includes("image/jpeg")) rawExt = "jpg";
      else if (body.rawIconDataUrl.includes("image/webp")) rawExt = "webp";
      else if (body.rawIconDataUrl.includes("image/x-icon")) rawExt = "ico";
      const rawFileName = `raw_${targetId}.${rawExt}`;
      fs.writeFileSync(path.join(IMG_DIR, rawFileName), Buffer.from(body.rawIconDataUrl.replace(/^data:[^;]+;base64,/, ""), "base64"));
      rawPic = `/api/img/${rawFileName}`;
    }

    if (body.iconDataUrl && body.iconDataUrl.startsWith("data:image")) {
      const ext = body.iconDataUrl.includes("image/svg") ? "svg" : "png";
      const fileName = `${targetId}.${ext}`;
      fs.writeFileSync(path.join(IMG_DIR, fileName), Buffer.from(body.iconDataUrl.replace(/^data:image\/[^;]+;base64,/, ""), "base64"));
      lanPic = `/api/img/${fileName}`;
    }

    if (!lanPic && existingIdx !== -1 && icons[existingIdx].fndata_LanPic) lanPic = icons[existingIdx].fndata_LanPic;
    if (!rawPic && existingIdx !== -1 && icons[existingIdx].fndata_RawPic) rawPic = icons[existingIdx].fndata_RawPic;

    const itemData = {
      id: targetId,
      fndata_Title: body.fndata_Title.trim(),
      fndata_Lan: String(body.fndata_Lan || "").trim(),
      fndata_Wan: String(body.fndata_Wan || "").trim(),
      fndata_LanPic: lanPic,
      fndata_RawPic: rawPic,
      fndata_Protocol: parseInt(body.fndata_Protocol || 0, 10),
      fndata_Sort: parseInt(body.fndata_Sort || (targetId * 10), 10),
      OpenInPage: parseInt(body.OpenInPage || 0, 10),
      enable: body.enable !== undefined ? parseInt(body.enable, 10) : 1,
      cropSettings: body.cropSettings || (existingIdx !== -1 ? icons[existingIdx].cropSettings : undefined),
      updatedAt: Date.now()
    };

    if (existingIdx !== -1) icons[existingIdx] = { ...icons[existingIdx], ...itemData };
    else icons.push(itemData);
    writeIcons(icons);

    try { if (getDesktopStatus().injected) applyDesktop(); } catch (_) {}
    return sendJson(res, 200, { success: true, message: "图标保存成功", item: itemData });
  }

  if (pathname.startsWith("/api/icons/") && req.method === "DELETE") {
    const id = parseInt(pathname.replace("/api/icons/", ""), 10);
    if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { success: false, message: "非法的图标 ID" });
    const icons = readIcons();
    try {
      const files = fs.readdirSync(IMG_DIR).filter(f => f.startsWith(`raw_${id}.`) || f.startsWith(`${id}.`));
      files.forEach(f => { try { fs.unlinkSync(path.join(IMG_DIR, f)); } catch (_) {} });
    } catch (_) {}
    writeIcons(icons.filter(i => parseInt(i.id, 10) !== id));
    try { if (getDesktopStatus().injected) applyDesktop(); } catch (_) {}
    return sendJson(res, 200, { success: true, message: "图标已删除" });
  }

  if (pathname === "/api/docker/containers" && req.method === "GET") {
    return sendJson(res, 200, { success: true, containers: getDockerContainers() });
  }

  if (pathname === "/api/fetch-online-image" && req.method === "POST") {
    const body = await parseJsonBody(req);
    if (!body.url) return sendJson(res, 400, { success: false, message: "缺少图片 URL 参数" });
    try {
      const dataUrl = await fetchOnlineImageAsDataUrl(body.url);
      return sendJson(res, 200, { success: true, dataUrl });
    } catch (e) {
      return sendJson(res, 400, { success: false, message: "抓取在线图片失败: " + e.message });
    }
  }

  if (pathname === "/api/fetch-favicon" && req.method === "POST") {
    const body = await parseJsonBody(req);
    if (!body.url) return sendJson(res, 400, { success: false, message: "缺少 url 或端口参数" });
    try {
      const dataUrl = await fetchFaviconFromUrl(body.url, body);
      return sendJson(res, 200, { success: true, dataUrl });
    } catch (e) {
      return sendJson(res, 400, { success: false, message: e.message });
    }
  }

  return serveStatic(req, res, pathname);
}

const server = http.createServer(async (req, res) => {
  try {
    await handleRequest(req, res);
  } catch (err) {
    console.error("[UGDesk Lite] 请求未捕获异常:", err);
    sendJson(res, 500, { success: false, message: "服务器内部异常: " + err.message });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[UGDesk Lite] HTTP 服务已在 0.0.0.0:${PORT} 启动就绪`);
});

process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
});
