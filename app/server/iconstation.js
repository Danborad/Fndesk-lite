const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const http = require("http");
const https = require("https");

const GZ_PATH = path.join(__dirname, "iconstation.json.gz");

let cachedItems = null;
const thumbCache = new Map();

const FEATURED_KEYWORDS = [
  "jellyfin", "emby", "plex", "moviepilot", "qbittorrent", "transmission",
  "alist", "openlist", "clouddrive", "lucky", "1panel", "portainer",
  "docker", "home-assistant", "immich", "navidrome", "komga", "syncthing",
  "vaultwarden", "adguard", "gitea", "nextcloud", "qinglong", "xunlei",
  "nastool", "sonarr", "radarr", "prowlarr", "jackett", "bazarr",
  "aria2", "synology", "fnnas", "nginx", "grafana", "uptime-kuma"
];

function normalizeKey(s) {
  return String(s || "").trim().toLowerCase().replace(/[-_\s.]/g, "");
}

function sourcePriority(src) {
  switch (src) {
    case "hd": return 50;
    case "homarr": return 45;
    case "open": return 35;
    case "mac": return 25;
    case "thiings": return 15;
    default: return 10;
  }
}

function loadItems() {
  if (cachedItems) return cachedItems;
  try {
    const gzBuf = fs.readFileSync(GZ_PATH);
    const raw = zlib.gunzipSync(gzBuf).toString("utf8");
    const list = JSON.parse(raw);
    cachedItems = list.map(it => ({
      name: it.n,
      url: it.u,
      source: it.s,
      norm: normalizeKey(it.n)
    }));
  } catch (e) {
    console.warn("[Fndesk Lite] 加载 iconstation.json.gz 失败:", e.message);
    cachedItems = [];
  }
  return cachedItems;
}

function searchIconstation(query, sourceFilter = "", limit = 60) {
  const items = loadItems();
  const q = String(query || "").trim();
  const srcF = String(sourceFilter || "").trim().toLowerCase();

  if (!q) {
    const res = [];
    const seen = new Set();
    for (const kw of FEATURED_KEYWORDS) {
      const nkw = normalizeKey(kw);
      let best = null;
      let bestScore = -1;
      for (const it of items) {
        if (srcF && it.source !== srcF) continue;
        let sc = 0;
        if (it.norm === nkw || it.norm === nkw + "1") {
          sc = 200 + sourcePriority(it.source);
        } else if (it.norm.startsWith(nkw)) {
          sc = 120 + sourcePriority(it.source) - it.norm.length;
        }
        if (sc > bestScore) {
          bestScore = sc;
          best = it;
        }
      }
      if (best && !seen.has(best.url)) {
        seen.add(best.url);
        res.push({ name: best.name, url: best.url, source: best.source });
        if (res.length >= limit) break;
      }
    }
    return { total: items.length, icons: res };
  }

  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  const qNorm = normalizeKey(q);
  const matches = [];

  for (const it of items) {
    if (srcF && it.source !== srcF) continue;
    const lowerName = it.name.toLowerCase();
    let ok = true;
    for (const tk of tokens) {
      if (!lowerName.includes(tk) && !it.norm.includes(normalizeKey(tk))) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    let sc = sourcePriority(it.source);
    if (it.norm === qNorm) sc += 500;
    else if (it.norm === qNorm + "1" || it.norm === qNorm + "01") sc += 420;
    else if (it.norm.startsWith(qNorm)) sc += 300 - Math.min(it.norm.length - qNorm.length, 80);
    else if (it.norm.includes(qNorm)) sc += 180 - Math.min(it.norm.length - qNorm.length, 80);
    else sc += 80;
    matches.push({ it, sc });
  }

  matches.sort((a, b) => (b.sc - a.sc) || (a.it.name.length - b.it.name.length));
  return {
    total: items.length,
    icons: matches.slice(0, limit).map(m => ({ name: m.it.name, url: m.it.url, source: m.it.source }))
  };
}

function buildMirrorCandidates(rawUrl) {
  const candidates = [rawUrl];
  const prefix = "https://raw.githubusercontent.com/";
  if (rawUrl.startsWith(prefix)) {
    const parts = rawUrl.slice(prefix.length).split("/");
    if (parts.length >= 4) {
      const [user, repo, branch, ...rest] = parts;
      candidates.push(`https://cdn.jsdelivr.net/gh/${user}/${repo}@${branch}/${rest.join("/")}`);
    }
    candidates.push(`https://ghfast.top/${rawUrl}`, `https://mirror.ghproxy.com/${rawUrl}`);
  }
  return candidates;
}

function httpGetBuffer(targetUrl, depth = 0) {
  return new Promise((resolve, reject) => {
    if (depth > 3) return reject(new Error("重定向次数过多"));
    let u;
    try { u = new URL(targetUrl); } catch (e) { return reject(e); }
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.get(u, { timeout: 8000, rejectUnauthorized: false, headers: { "User-Agent": "Fndesk-Lite/2.5.7" } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return httpGetBuffer(new URL(res.headers.location, u).toString(), depth + 1).then(resolve, reject);
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const chunks = [];
      let total = 0;
      res.on("data", c => {
        total += c.length;
        if (total > 10 * 1024 * 1024) {
          req.destroy();
          reject(new Error("图片体积过大"));
        } else {
          chunks.push(c);
        }
      });
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        const ct = String(res.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
        resolve({ ct, buf });
      });
    });
    req.on("timeout", () => { req.destroy(); reject(new Error("请求超时")); });
    req.on("error", reject);
  });
}

function detectMime(buf, ct) {
  if (!buf || buf.length < 4) return "";
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.slice(0, 4).toString("ascii") === "GIF8") return "image/gif";
  if (buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) return "image/x-icon";
  const head = buf.slice(0, 256).toString("utf8").trim().toLowerCase();
  if (head.includes("<svg")) return "image/svg+xml";
  if (ct && ct.startsWith("image/")) return ct;
  return "";
}

async function fetchImageWithMirror(rawUrl) {
  let lastErr;
  for (const u of buildMirrorCandidates(rawUrl)) {
    try {
      const { ct, buf } = await httpGetBuffer(u);
      const mime = detectMime(buf, ct);
      if (mime) return { mime, buf };
      lastErr = new Error("返回非有效图片");
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("下载图标失败");
}

async function fetchIconThumb(rawUrl) {
  const hit = thumbCache.get(rawUrl);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit;
  const res = await fetchImageWithMirror(rawUrl);
  if (thumbCache.size > 300) thumbCache.clear();
  const entry = { ...res, at: Date.now() };
  thumbCache.set(rawUrl, entry);
  return entry;
}

module.exports = { searchIconstation, fetchImageWithMirror, fetchIconThumb };
