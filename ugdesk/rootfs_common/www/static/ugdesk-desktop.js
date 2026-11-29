/**
 * UGDesk Lite - 绿联 UGOS Pro 原生桌面网格挂载引擎
 * 将自定义图标直接融入 .app-list .apply-list 桌面网格，保持与系统图标一致的尺寸、圆角与交互
 */
(function() {
  if (window.self !== window.top) return;
  if (window.__UGDESK_DESKTOP_LOADED__) return;
  window.__UGDESK_DESKTOP_LOADED__ = true;

  const isHttps = window.location.protocol === "https:";
  const API_PORT = isHttps ? "10006" : "10005";
  const API_ORIGIN = `${window.location.protocol}//${window.location.hostname}:${API_PORT}`;
  const API_BASE = `${API_ORIGIN}/api`;

  const iconBlobCache = new Map();
  let cachedLanIp = "";
  let cachedIcons = [];
  let lastSignature = "";
  let winZ = 9999;
  let observerTimer = null;
  let isRendering = false;

  function escapeHtml(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function injectStyles() {
    if (document.getElementById("ugdesk-desktop-styles")) return;
    const style = document.createElement("style");
    style.id = "ugdesk-desktop-styles";
    style.textContent = `
      .ugdesk-grid-item {
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        justify-content: center;
        align-items: center;
        width: 144px;
        height: 124px;
        min-height: 124px;
        font-size: 14px;
        position: relative;
      }
      .ugdesk-app-wrapper {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: flex-start;
        width: 144px;
        height: 124px;
        padding-top: 20px;
        position: relative;
        box-sizing: border-box;
      }
      .ugdesk-click-region {
        width: 52px;
        height: 52px;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        position: relative;
      }
      .ugdesk-app-img {
        width: 52px;
        height: 52px;
        border-radius: 12px;
        box-shadow: 0 1.5px 3.5px #0003;
        object-fit: cover;
        display: block;
        transition: transform 0.16s ease;
        user-select: none;
        -webkit-user-drag: none;
      }
      .ugdesk-app-wrapper:hover .ugdesk-app-img,
      .ugdesk-app-wrapper:hover .ugdesk-app-badge {
        transform: scale(1.04);
      }
      .ugdesk-app-badge {
        width: 52px;
        height: 52px;
        border-radius: 12px;
        box-shadow: 0 1.5px 3.5px #0003;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 21px;
        font-weight: 700;
        color: #f8fafc;
        background: linear-gradient(135deg, rgba(56, 189, 248, 0.78), rgba(99, 102, 241, 0.85));
        letter-spacing: 0.5px;
        transition: transform 0.16s ease;
        user-select: none;
      }
      .ugdesk-app-name {
        cursor: pointer;
        text-align: center;
        color: #fff;
        text-shadow: 0 2px 4px #0006;
        display: flex;
        justify-content: center;
        align-items: center;
        max-width: 140px;
        margin-top: 12px;
        padding: 4px 8px;
        line-height: 16px;
        font-size: 14px;
        font-weight: 500;
        border: 1px solid transparent;
        user-select: none;
        box-sizing: border-box;
      }
      .ugdesk-app-name-text {
        -webkit-line-clamp: 2;
        line-clamp: 2;
        -webkit-box-orient: vertical;
        display: -webkit-box;
        overflow: hidden;
        word-wrap: break-word;
        max-width: 100%;
      }
      .ugdesk-ctx-menu {
        position: fixed;
        z-index: 100001;
        min-width: 168px;
        padding: 6px;
        border-radius: 10px;
        background: rgba(20, 27, 42, 0.92);
        backdrop-filter: blur(20px) saturate(160%);
        -webkit-backdrop-filter: blur(20px) saturate(160%);
        border: 1px solid rgba(255, 255, 255, 0.16);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
        color: #f1f5f9;
        font-size: 13px;
        user-select: none;
      }
      .ugdesk-ctx-item {
        padding: 7px 10px;
        border-radius: 6px;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 8px;
        transition: background 0.14s ease;
      }
      .ugdesk-ctx-item:hover {
        background: rgba(255, 255, 255, 0.14);
      }
      .ugdesk-ctx-sep {
        height: 1px;
        background: rgba(255, 255, 255, 0.1);
        margin: 4px 2px;
      }
      .ugdesk-win {
        position: fixed;
        z-index: 99999;
        background: #ffffff;
        border: 1px solid rgba(0, 0, 0, 0.08);
        border-radius: 12px;
        box-shadow: 0 18px 60px rgba(0, 0, 0, 0.24), 0 2px 10px rgba(0, 0, 0, 0.08);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .ugdesk-win.is-dark {
        background: #1d2129;
        border-color: rgba(255, 255, 255, 0.12);
        box-shadow: 0 22px 66px rgba(0, 0, 0, 0.55);
      }
      .ugdesk-win.is-max {
        border-radius: 0;
        left: 0 !important;
        top: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
      }
      .ugdesk-win-header {
        height: 44px;
        background: #f5f6f8;
        border-bottom: 1px solid rgba(0, 0, 0, 0.06);
        display: flex;
        align-items: center;
        justify-content: flex-end;
        padding: 0 12px;
        cursor: move;
        user-select: none;
        flex-shrink: 0;
        position: relative;
      }
      .ugdesk-win.is-dark .ugdesk-win-header {
        background: #232730;
        border-bottom-color: rgba(255, 255, 255, 0.08);
      }
      .ugdesk-win-title {
        position: absolute;
        left: 50%;
        top: 50%;
        transform: translate(-50%, -50%);
        max-width: calc(100% - 220px);
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 14px;
        font-weight: 500;
        color: #1d2129;
        pointer-events: none;
        min-width: 0;
      }
      .ugdesk-win.is-dark .ugdesk-win-title {
        color: #f2f3f5;
      }
      .ugdesk-win-title img {
        width: 20px;
        height: 20px;
        border-radius: 5px;
        object-fit: contain;
        flex-shrink: 0;
      }
      .ugdesk-win-title span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ugdesk-win-tools { display: flex; align-items: center; gap: 4px; flex-shrink: 0; position: relative; z-index: 2; }
      .ugdesk-win-btn {
        width: 32px;
        height: 30px;
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: 6px;
        color: #4e5969;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
      }
      .ugdesk-win-btn:hover { background: rgba(0, 0, 0, 0.06); color: #1d2129; }
      .ugdesk-win-btn.btn-close:hover { background: #fdecee; color: #f53f3f; }
      .ugdesk-win.is-dark .ugdesk-win-btn { color: #c9cdd4; }
      .ugdesk-win.is-dark .ugdesk-win-btn:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }
      .ugdesk-win.is-dark .ugdesk-win-btn.btn-close:hover { background: rgba(245, 63, 63, 0.22); color: #ff7875; }
      .ugdesk-win-body { flex: 1; background: #fff; position: relative; }
      .ugdesk-win-body iframe { width: 100%; height: 100%; border: none; display: block; }
      .ugdesk-win-resizer {
        position: absolute;
        right: 0;
        bottom: 0;
        width: 18px;
        height: 18px;
        cursor: se-resize;
        z-index: 2;
      }
      .ugdesk-win.is-max .ugdesk-win-resizer { display: none; }
      .ugdesk-minimized-bar {
        position: fixed;
        bottom: 14px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 99990;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 10px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.88);
        backdrop-filter: blur(20px) saturate(160%);
        -webkit-backdrop-filter: blur(20px) saturate(160%);
        border: 1px solid rgba(0, 0, 0, 0.08);
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.18);
        max-width: 90vw;
        overflow-x: auto;
      }
      .ugdesk-min-pill {
        display: flex;
        align-items: center;
        gap: 6px;
        height: 30px;
        padding: 0 12px;
        border-radius: 999px;
        background: rgba(245, 246, 248, 0.95);
        color: #1d2129;
        font-size: 12.5px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
        border: 1px solid rgba(0, 0, 0, 0.06);
        transition: background 0.15s ease, transform 0.15s ease;
      }
      .ugdesk-min-pill:hover {
        background: #e5e8ef;
        transform: translateY(-1px);
      }
      .ugdesk-min-pill img {
        width: 16px;
        height: 16px;
        border-radius: 4px;
        object-fit: contain;
      }
    `;
    document.head.appendChild(style);
  }

  function isLoopbackHost(h) {
    return !h || h === "localhost" || h === "127.0.0.1" || h === "::1";
  }

  function isPrivateIp(ip) {
    if (!ip) return false;
    if (isLoopbackHost(ip) || (cachedLanIp && ip === cachedLanIp)) return true;
    return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip);
  }

  function isUGLinkHost(h) {
    if (!h) return false;
    const s = h.toLowerCase();
    return s.includes("ug.link") || s.includes("ugapp.link") || s.includes("ugdocker.link") || s.includes("ugnas.com");
  }

  function detectLinkType(h) {
    if (!h) return "LAN";
    if (isUGLinkHost(h)) return "UGLINK";
    if (isPrivateIp(h) || /\.(local|lan|home\.arpa)$/i.test(h)) return "LAN";
    return "DOMAIN";
  }

  function resolveUrl(item) {
    const currentHost = window.location.hostname;
    const linkType = detectLinkType(currentHost);
    const rawLan = String(item.fndata_Lan || "").trim();
    const rawWan = String(item.fndata_Wan || "").trim();
    const userProto = Number(item.fndata_Protocol);
    const proto = userProto === 2 ? "https" : (userProto === 1 ? "http" : (isHttps ? "https" : "http"));
    const target = (linkType === "LAN") ? (rawLan || rawWan) : (rawWan || rawLan);
    if (!target) return "";
    const host = (linkType === "LAN" && isLoopbackHost(currentHost) && cachedLanIp) ? cachedLanIp : currentHost;
    const clean = target.replace(/^:/, "");
    const m = clean.match(/^(\d+)(\/.*)?$/);
    if (m) return `${proto}://${host}:${m[1]}${m[2] || ""}`;
    if (!/^https?:\/\//i.test(clean)) return `${proto}://${clean}`;
    return clean;
  }

  function normalizeIconUrl(item) {
    const raw = String(item.fndata_LanPic || "").trim();
    if (!raw) return "";
    if (raw.startsWith("/api/img/") || raw.startsWith("/deskdata/")) {
      const ts = item.updatedAt ? `?t=${encodeURIComponent(item.updatedAt)}` : "";
      return `${API_ORIGIN}${raw}${ts}`;
    }
    return raw;
  }

  async function loadIconBlobUrl(url) {
    if (!url) return "";
    if (url.startsWith("data:") || url.startsWith("blob:")) return url;
    if (iconBlobCache.has(url)) return iconBlobCache.get(url);
    try {
      const res = await fetch(url, { mode: "cors" });
      if (!res.ok) return "";
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      iconBlobCache.set(url, objUrl);
      return objUrl;
    } catch (_) {
      return "";
    }
  }

  function getBadgeChar(title) {
    const s = String(title || "A").trim();
    return s ? s.charAt(0).toUpperCase() : "A";
  }

  function closeContextMenu() {
    document.querySelectorAll(".ugdesk-ctx-menu").forEach(el => el.remove());
  }

  function openContextMenu(e, item, blobUrl) {
    e.preventDefault();
    e.stopPropagation();
    closeContextMenu();

    const url = resolveUrl(item);
    const menu = document.createElement("div");
    menu.className = "ugdesk-ctx-menu";

    const addItem = (label, onClick) => {
      const row = document.createElement("div");
      row.className = "ugdesk-ctx-item";
      row.textContent = label;
      row.onclick = ev => {
        ev.stopPropagation();
        closeContextMenu();
        onClick();
      };
      menu.appendChild(row);
    };

    if (url) {
      addItem("页内窗口打开", () => openIframeWindow(url, item.fndata_Title || "", blobUrl));
      addItem("新标签页打开", () => window.open(url, "_blank", "noopener"));
      const sep = document.createElement("div");
      sep.className = "ugdesk-ctx-sep";
      menu.appendChild(sep);
    }
    addItem("打开 UGDesk Lite 管理", () => openIframeWindow(API_ORIGIN, "UGDesk Lite", ""));

    document.body.appendChild(menu);
    const mw = menu.offsetWidth || 170;
    const mh = menu.offsetHeight || 110;
    const left = Math.min(e.clientX, window.innerWidth - mw - 8);
    const top = Math.min(e.clientY, window.innerHeight - mh - 8);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;
  }

  function getMinimizedBar() {
    let bar = document.querySelector(".ugdesk-minimized-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "ugdesk-minimized-bar";
      document.body.appendChild(bar);
    }
    return bar;
  }

  function cleanupMinimizedBar() {
    const bar = document.querySelector(".ugdesk-minimized-bar");
    if (bar && bar.children.length === 0) bar.remove();
  }

  function openIframeWindow(url, title, iconUrl) {
    const w = Math.min(1080, Math.max(360, window.innerWidth - 60));
    const h = Math.min(720, Math.max(280, window.innerHeight - 80));
    const win = document.createElement("div");
    const isDarkTheme = document.body && document.body.getAttribute("arco-theme") === "dark";
    win.className = isDarkTheme ? "ugdesk-win is-dark" : "ugdesk-win";
    win.style.zIndex = ++winZ;
    win.style.width = `${w}px`;
    win.style.height = `${h}px`;
    win.style.left = `${Math.max(20, Math.round((window.innerWidth - w) / 2))}px`;
    win.style.top = `${Math.max(20, Math.round((window.innerHeight - h) / 2))}px`;

    const svgMax = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="10" height="10" rx="1.5"/></svg>`;
    const svgRestore = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="8" height="8" rx="1.2"/><path d="M5 5V3.5A1.5 1.5 0 0 1 6.5 2h6A1.5 1.5 0 0 1 14 3.5v6A1.5 1.5 0 0 1 12.5 11H11"/></svg>`;

    win.innerHTML = `
      <div class="ugdesk-win-header">
        <div class="ugdesk-win-title">
          ${iconUrl ? `<img src="${escapeHtml(iconUrl)}" alt="">` : ""}
          <span>${escapeHtml(title)}</span>
        </div>
        <div class="ugdesk-win-tools">
          <div class="ugdesk-win-btn btn-refresh" title="刷新">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6"/><path d="M13.5 2.5v2.6h-2.6"/></svg>
          </div>
          <div class="ugdesk-win-btn btn-external" title="新标签页打开">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5"/><path d="M9.5 2.5h4v4"/><path d="M13.5 2.5L7.5 8.5"/></svg>
          </div>
          <div class="ugdesk-win-btn btn-min" title="最小化">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 8.5h10"/></svg>
          </div>
          <div class="ugdesk-win-btn btn-max" title="最大化/还原">${svgMax}</div>
          <div class="ugdesk-win-btn btn-close" title="关闭">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg>
          </div>
        </div>
      </div>
      <div class="ugdesk-win-body"><iframe src="${escapeHtml(url)}"></iframe></div>
      <div class="ugdesk-win-resizer"></div>
    `;
    document.body.appendChild(win);

    const iframe = win.querySelector("iframe");
    const btnMax = win.querySelector(".btn-max");
    let minPill = null;

    const removeMinPill = () => {
      if (minPill) {
        minPill.remove();
        minPill = null;
        cleanupMinimizedBar();
      }
    };

    const toggleMax = () => {
      const isMax = win.classList.toggle("is-max");
      btnMax.innerHTML = isMax ? svgRestore : svgMax;
    };

    win.addEventListener("mousedown", () => { win.style.zIndex = ++winZ; });

    win.querySelector(".btn-close").onclick = () => {
      removeMinPill();
      win.remove();
    };
    win.querySelector(".btn-refresh").onclick = () => { if (iframe) iframe.src = iframe.src; };
    win.querySelector(".btn-external").onclick = () => { window.open(url, "_blank", "noopener"); };
    win.querySelector(".btn-min").onclick = () => {
      win.style.display = "none";
      if (!minPill) {
        minPill = document.createElement("div");
        minPill.className = "ugdesk-min-pill";
        minPill.title = `还原 ${title}`;
        minPill.innerHTML = `${iconUrl ? `<img src="${escapeHtml(iconUrl)}" alt="">` : ""}<span>${escapeHtml(title)}</span>`;
        minPill.onclick = () => {
          win.style.display = "flex";
          win.style.zIndex = ++winZ;
          removeMinPill();
        };
        getMinimizedBar().appendChild(minPill);
      }
    };
    btnMax.onclick = toggleMax;

    const header = win.querySelector(".ugdesk-win-header");
    header.ondblclick = e => {
      if (e.target.closest(".ugdesk-win-btn")) return;
      toggleMax();
    };
    header.onmousedown = e => {
      if (e.target.closest(".ugdesk-win-btn") || win.classList.contains("is-max")) return;
      const sx = e.clientX;
      const sy = e.clientY;
      const ol = parseInt(win.style.left, 10) || 0;
      const ot = parseInt(win.style.top, 10) || 0;
      win.style.zIndex = ++winZ;
      if (iframe) iframe.style.pointerEvents = "none";
      const onMove = ev => {
        win.style.left = `${ol + ev.clientX - sx}px`;
        win.style.top = `${Math.max(0, ot + ev.clientY - sy)}px`;
      };
      const onUp = () => {
        if (iframe) iframe.style.pointerEvents = "";
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    };

    const resizer = win.querySelector(".ugdesk-win-resizer");
    resizer.onmousedown = e => {
      e.preventDefault();
      e.stopPropagation();
      const sx = e.clientX;
      const sy = e.clientY;
      const ow = win.offsetWidth;
      const oh = win.offsetHeight;
      win.style.zIndex = ++winZ;
      if (iframe) iframe.style.pointerEvents = "none";
      const onMove = ev => {
        win.style.width = `${Math.max(340, ow + ev.clientX - sx)}px`;
        win.style.height = `${Math.max(240, oh + ev.clientY - sy)}px`;
      };
      const onUp = () => {
        if (iframe) iframe.style.pointerEvents = "";
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    };
  }

  function buildSignature(icons) {
    return icons
      .map(i => [
        i.id,
        i.fndata_Title,
        i.fndata_Lan,
        i.fndata_Wan,
        i.fndata_Protocol,
        i.OpenInPage,
        i.fndata_LanPic,
        i.updatedAt,
        i.enable
      ].join("|"))
      .join(";");
  }

  function getDesktopGrid() {
    return document.querySelector(".icon-keeper-app-list .apply-list, .app-list .apply-list, .apply-list");
  }

  async function renderDesktopIcons(icons) {
    const grid = getDesktopGrid();
    if (!grid || isRendering) return;
    isRendering = true;
    try {
      const resolvedIcons = await Promise.all(
        icons.map(async item => {
          const rawUrl = normalizeIconUrl(item);
          const blobUrl = await loadIconBlobUrl(rawUrl);
          return { item, blobUrl };
        })
      );

      const currentGrid = getDesktopGrid();
      if (!currentGrid) return;
      currentGrid.querySelectorAll(".ugdesk-grid-item").forEach(e => e.remove());
      if (!icons.length) return;

      const frag = document.createDocumentFragment();
      resolvedIcons.forEach(({ item, blobUrl }) => {
        const cell = document.createElement("div");
        cell.className = "ugdesk-grid-item";
        cell.setAttribute("data-ugdesk-id", String(item.id || ""));

        const wrapper = document.createElement("div");
        wrapper.className = "ugdesk-app-wrapper";
        wrapper.title = item.fndata_Title || "";

        const clickRegion = document.createElement("div");
        clickRegion.className = "ugdesk-click-region";

        if (blobUrl) {
          const img = document.createElement("img");
          img.className = "ugdesk-app-img";
          img.src = blobUrl;
          img.alt = "";
          img.draggable = false;
          img.onerror = () => {
            clickRegion.innerHTML = `<div class="ugdesk-app-badge">${escapeHtml(getBadgeChar(item.fndata_Title))}</div>`;
          };
          clickRegion.appendChild(img);
        } else {
          clickRegion.innerHTML = `<div class="ugdesk-app-badge">${escapeHtml(getBadgeChar(item.fndata_Title))}</div>`;
        }

        const nameEl = document.createElement("div");
        nameEl.className = "ugdesk-app-name";
        const nameText = document.createElement("span");
        nameText.className = "ugdesk-app-name-text";
        nameText.textContent = item.fndata_Title || "";
        nameEl.appendChild(nameText);

        const handleOpen = ev => {
          ev.stopPropagation();
          closeContextMenu();
          const u = resolveUrl(item);
          if (!u) return;
          if (item.OpenInPage === 1) openIframeWindow(u, item.fndata_Title || "", blobUrl);
          else window.open(u, "_blank", "noopener");
        };
        const stopMouseDown = ev => {
          ev.stopPropagation();
        };
        const handleContextMenu = ev => openContextMenu(ev, item, blobUrl);

        clickRegion.addEventListener("mousedown", stopMouseDown);
        clickRegion.addEventListener("click", handleOpen);
        clickRegion.addEventListener("contextmenu", handleContextMenu);

        nameEl.addEventListener("mousedown", stopMouseDown);
        nameEl.addEventListener("click", handleOpen);
        nameEl.addEventListener("contextmenu", handleContextMenu);

        wrapper.appendChild(clickRegion);
        wrapper.appendChild(nameEl);
        cell.appendChild(wrapper);
        frag.appendChild(cell);
      });

      currentGrid.appendChild(frag);
    } finally {
      isRendering = false;
    }
  }

  async function refreshIcons(force) {
    try {
      const [iconsRes, statusRes] = await Promise.all([
        fetch(`${API_BASE}/icons`, { mode: "cors" }).then(r => (r.ok ? r.json() : null)).catch(() => null),
        fetch(`${API_BASE}/status`, { mode: "cors" }).then(r => (r.ok ? r.json() : null)).catch(() => null)
      ]);
      if (statusRes && statusRes.lanIp) cachedLanIp = statusRes.lanIp;
      if (!iconsRes || !Array.isArray(iconsRes.icons)) return;

      const icons = iconsRes.icons.filter(i => i.enable !== 0);
      const sig = buildSignature(icons);
      const grid = getDesktopGrid();
      const countMismatch = grid && grid.querySelectorAll(".ugdesk-grid-item").length !== icons.length;

      if (!force && sig === lastSignature && !countMismatch) return;
      cachedIcons = icons;
      lastSignature = sig;
      if (grid) await renderDesktopIcons(icons);
    } catch (_) {}
  }

  function setupObserver() {
    const observer = new MutationObserver(() => {
      if (observerTimer) clearTimeout(observerTimer);
      observerTimer = setTimeout(() => {
        const grid = getDesktopGrid();
        if (!grid) return;
        const currentCount = grid.querySelectorAll(".ugdesk-grid-item").length;
        if (currentCount !== cachedIcons.length) {
          renderDesktopIcons(cachedIcons);
        } else if (cachedIcons.length === 0 && !lastSignature) {
          refreshIcons(true);
        }
      }, 120);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function init() {
    injectStyles();
    document.addEventListener("click", closeContextMenu);
    document.addEventListener("keydown", e => {
      if (e.key === "Escape") closeContextMenu();
    });
    window.addEventListener("message", ev => {
      if (ev && ev.data && ev.data.type === "UGDESK_REFRESH_DESKTOP") {
        refreshIcons(true);
      }
    });
    setupObserver();
    refreshIcons(true);
    setInterval(() => refreshIcons(false), 15000);
  }

  if (document.readyState === "complete") setTimeout(init, 600);
  else window.addEventListener("load", () => setTimeout(init, 600));
})();
