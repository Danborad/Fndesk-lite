function escapeHtml(str) {
  if (!str) return "";
  return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
/**
 * Fndesk Lite - 前端核心业务控制器
 * 包含：极简图标裁剪工坊、飞牛原生应用/快捷方式管理、立即生效与还原桌面防搞坏机制
 */

// API 根路径动态适配
const API_BASE = (function() {
  const p = window.location.pathname || "";
  if (p.includes("index.cgi")) {
    const idx = p.indexOf("index.cgi");
    return p.substring(0, idx + 9) + "/api";
  }
  if (p.includes("/app/fndesk")) {
    const idx = p.indexOf("/app/fndesk");
    return p.substring(0, idx + 11) + "/api";
  }
  if (window.location.port === "9990") {
    return "/api";
  }
  const m = p.match(/^(\/[a-zA-Z0-9_-]+)?\/cgi\/ThirdParty\/fndesk/);
  if (m) {
    return `${m[0]}/index.cgi/api`;
  }
  return "/api";
})();

// 通用 HTTP 请求助手
async function fetchApi(endpoint, options = {}) {
  const url = `${API_BASE}${endpoint}`;
  try {
    const token = localStorage.getItem("fndesk_token");
    const headers = {
      "Content-Type": "application/json",
      ...(token ? { "x-auth-token": token } : {}),
      ...(options.headers || {})
    };
    const res = await fetch(url, { credentials: "same-origin", ...options, headers });
    if (res.status === 401) {
      showLoginModal();
      throw new Error("请先登录");
    }
    const data = await res.json();
    if (!res.ok || data.success === false) {
      throw new Error(data.message || `请求错误 HTTP ${res.status}`);
    }
    return data;
  } catch (err) {
    console.error(`[API 异常] ${endpoint}:`, err);
    throw err;
  }
}

// Toast 提示
function showToast(message, type = "info") {
  const container = document.getElementById("toastContainer");
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  let icon = "fa-info-circle";
  if (type === "success") icon = "fa-check-circle";
  if (type === "error") icon = "fa-exclamation-triangle";
  el.innerHTML = `<i class="fa ${icon}"></i> <span>${escapeHtml(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(-8px)";
    setTimeout(() => el.remove(), 250);
  }, 3200);
}

// ==================== 局域网地址解析 ====================
// 管理页可能通过 localhost / 127.0.0.1 打开，预览与桌面快捷方式
// 都必须使用 NAS 的局域网 IP，而不是访客自己的本地回环地址。
let cachedLanIp = "";

function isLoopbackHost(host) {
  return !host || host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

async function ensureLanIp() {
  if (cachedLanIp && state.canPackUpk !== undefined) return cachedLanIp;
  try {
    const res = await fetchApi("/status");
    if (res) {
      state.canPackUpk = res.canPackUpk !== false;
      state.arch = res.arch || "";
      const verEl = document.getElementById("settingsAppVersion");
      if (verEl && res.version) {
        verEl.textContent = `v${res.version}` + (res.arch ? ` (${res.arch})` : "");
      }
      if (!state.canPackUpk && state.icons.length > 0) renderIcons();
    }
    if (res && res.lanIp && !isLoopbackHost(res.lanIp)) {
      cachedLanIp = res.lanIp;
    }
    const ipEl = document.getElementById("settingsLanIp");
    if (ipEl && res && res.lanIp) {
      ipEl.textContent = res.lanIp;
    }
    const logoutBtn = document.getElementById("btnLogout");
    if (logoutBtn && res && res.hasPassword) {
      logoutBtn.style.display = "inline-flex";
    }
  } catch (_) {}
  return cachedLanIp;
}

function preferredHost() {
  const host = window.location.hostname;
  if (!isLoopbackHost(host)) return host;
  return cachedLanIp || host;
}

function isPrivateIp(ip) {
  if (!ip) return false;
  if (ip === "localhost" || ip === "127.0.0.1" || ip === "::1" || ip === "[::1]") return true;
  if (cachedLanIp && ip === cachedLanIp) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  return false;
}

function isFnConnectHost(host) {
  if (!host) return false;
  const h = host.toLowerCase();
  return h.includes("ug.link") ||
         h.includes("ugapp.link") ||
         h.includes("ugdocker.link") ||
         h.includes("ugnas.com");
}

function detectLinkType(host) {
  if (!host) return "LAN";
  if (isFnConnectHost(host)) return "FNCONNECT";
  if (isLoopbackHost(host) || isPrivateIp(host) || /\.local$/i.test(host) || /\.lan$/i.test(host) || /\.home\.arpa$/i.test(host)) {
    return "LAN";
  }
  return "DOMAIN";
}

function isWanAccess() {
  return detectLinkType(window.location.hostname) !== "LAN";
}

// 把图标配置解析为可直接打开的地址，自动支持内外网智能路由、端口+路径与协议适配
function resolveDesktopUrl(item) {
  if (!item) return "";
  const currentHost = window.location.hostname;
  const linkType = detectLinkType(currentHost);
  const rawLan = String(item.fndata_Lan || "").trim();
  const rawWan = String(item.fndata_Wan || "").trim();

  const userProto = Number(item.fndata_Protocol);
  const proto = userProto === 2 ? "https" : (userProto === 1 ? "http" : (window.location.protocol === "https:" ? "https" : "http"));

  let rawTarget = "";
  let targetHost = "";

  switch (linkType) {
    case "LAN":
      rawTarget = rawLan || rawWan;
      targetHost = preferredHost();
      break;
    case "FNCONNECT":
      if (rawWan) {
        rawTarget = rawWan;
        targetHost = currentHost;
      } else {
        rawTarget = rawLan;
        targetHost = preferredHost();
      }
      break;
    case "DOMAIN":
    default:
      rawTarget = rawWan || rawLan;
      targetHost = currentHost;
      break;
  }

  if (!rawTarget) return "";

  const formattedHost = (targetHost.includes(":") && !targetHost.startsWith("[")) ? `[${targetHost}]` : targetHost;

  const clean = rawTarget.replace(/^:/, "");
  const portMatch = clean.match(/^(\d+)(\/.*)?$/);
  if (portMatch) {
    const port = portMatch[1];
    const pathPart = portMatch[2] || "";
    return `${proto}://${formattedHost}:${port}${pathPart}`;
  }

  let url = clean;
  if (!/^https?:\/\//i.test(url)) {
    if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/.*)?$/.test(url) && window.location.protocol === "https:") {
      url = `https://${url}`;
    } else {
      url = `${proto}://${url}`;
    }
  }
  return url.replace(/^(https?:\/\/)(localhost|127\.0\.0\.1|\[?::1\]?)(?=[:/]|$)/i,
    (_, scheme) => `${scheme}${formattedHost}`);
}

// ==================== 全局状态 ====================
const state = {
  icons: [],
  dockerContainers: [],
  activeFilter: "all",
  searchKeyword: "",
  activeMainTab: "icons",
  editingNative: false,
  desktopDirty: false,

  // 图标工坊状态 (裁剪风格与文字图标)
  cropper: {
    mode: "image", // "image" 或 "text"
    text: "",
    fontSize: 64,
    fontColor: "#ffffff",
    image: null,
    rawSource: null,
    hasRawSource: false,
    scale: 1.0,
    panX: 0,
    panY: 0,
    rotation: 0,
    bgColor: "transparent",
    isDragging: false,
    dragStartX: 0,
    dragStartY: 0,
    startPanX: 0,
    startPanY: 0,
    isModified: false,
    isExistingIcon: false
  }
};

// ==================== 桌面注入与还原防搞坏机制 ====================
async function checkDesktopStatus() {
  try {
    const res = await fetchApi("/desktop-status");
    const badge = document.getElementById("badgeDesktopStatus");
    const text = document.getElementById("textDesktopStatus");
    if (res.injected) {
      badge.classList.add("is-mounted");
      text.textContent = res.mode === "native-shortcut" ? "原生桌面已联动" : "已挂载桌面";
    } else {
      badge.classList.remove("is-mounted");
      text.textContent = "未挂载桌面";
    }
  } catch (_) {}
}

function notifyDesktopRefresh() {
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "UGDESK_REFRESH_DESKTOP" }, "*");
    }
    if (window.top && window.top !== window && window.top !== window.parent) {
      window.top.postMessage({ type: "UGDESK_REFRESH_DESKTOP" }, "*");
    }
  } catch (_) {}
}

function showConfirmDialog({ title = "确认操作", message = "", confirmText = "确定", danger = false } = {}) {
  return new Promise(resolve => {
    const overlay = document.getElementById("ugConfirmModal");
    const titleEl = document.getElementById("ugConfirmTitle");
    const msgEl = document.getElementById("ugConfirmMessage");
    const btnOk = document.getElementById("btnUgConfirmOk");
    const btnCancel = document.getElementById("btnUgConfirmCancel");
    const btnClose = document.getElementById("btnUgConfirmClose");

    if (!overlay || !btnOk || !btnCancel || !btnClose) {
      resolve(false);
      return;
    }

    titleEl.innerHTML = `<i class="fa ${danger ? "fa-exclamation-triangle" : "fa-question-circle"}" style="color: ${danger ? "#ef4444" : "var(--accent)"};"></i> ${escapeHtml(title)}`;
    msgEl.textContent = message;
    btnOk.textContent = confirmText;
    btnOk.className = danger ? "btn btn-danger" : "btn btn-primary";

    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      closeModal("ugConfirmModal");
      btnOk.onclick = null;
      btnCancel.onclick = null;
      btnClose.onclick = null;
      overlay.onclick = null;
      document.removeEventListener("keydown", onKey);
      resolve(result);
    };

    const onKey = e => {
      if (e.key === "Escape") finish(false);
    };

    btnOk.onclick = () => finish(true);
    btnCancel.onclick = () => finish(false);
    btnClose.onclick = () => finish(false);
    overlay.onclick = e => {
      if (e.target === overlay) finish(false);
    };
    document.addEventListener("keydown", onKey);
    openModal("ugConfirmModal");
  });
}

async function applyDesktop() {
  const btn = document.getElementById("btnApplyDesktop");
  btn.disabled = true;
  btn.innerHTML = `<i class="fa fa-spinner fa-spin"></i> <span>生效中...</span>`;
  try {
    const res = await fetchApi("/apply-desktop", { method: "POST" });
    markDesktopDirty(false);
    notifyDesktopRefresh();
    showToast(res.message || "绿联桌面已立即同步生效！", "success");
    checkDesktopStatus();
  } catch (err) {
    showToast("立即生效失败: " + err.message, "error");
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="fa fa-bolt"></i> <span>立即生效</span>`;
  }
}

async function restoreDesktop() {
  const btn = document.getElementById("btnConfirmRestore");
  btn.disabled = true;
  btn.innerHTML = `<i class="fa fa-spinner fa-spin"></i> <span>正在还原...</span>`;
  try {
    const res = await fetchApi("/restore-desktop", { method: "POST" });
    markDesktopDirty(false);
    showToast(res.message || "桌面已彻底还原为出厂状态！", "success");
    closeModal("restoreConfirmModal");
    checkDesktopStatus();
  } catch (err) {
    showToast("还原提示: " + err.message, "warning");
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="fa fa-history"></i> <span>确认一键还原</span>`;
  }
}

// ==================== 极简图标裁剪工坊 (苹果 Squircle 同款) ====================
const WETAB_PALETTE = [
  { color: "transparent", title: "透明" },
  { color: "#ffffff", title: "纯白" },
  { color: "#f1f5f9", title: "云灰" },
  { color: "#0f172a", title: "深空黑" },
  { color: "#3b82f6", title: "官方蓝" },
  { color: "#10b981", title: "翡翠绿" },
  { color: "#f59e0b", title: "琥珀黄" },
  { color: "#f43f5e", title: "珊瑚红" },
  { color: "#8b5cf6", title: "罗兰紫" },
  { color: "rainbow", title: "自定义取色" }
];

function initPaletteDots() {
  const container = document.getElementById("paletteDots");
  container.innerHTML = "";
  WETAB_PALETTE.forEach(item => {
    const dot = document.createElement("div");
    dot.className = "palette-dot";
    dot.title = item.title;

    if (item.color === "transparent") {
      dot.style.background = "linear-gradient(45deg, #bbb 25%, transparent 25%), linear-gradient(-45deg, #bbb 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #bbb 75%), linear-gradient(-45deg, transparent 75%, #bbb 75%)";
      dot.style.backgroundSize = "6px 6px";
      dot.style.backgroundColor = "#fff";
    } else if (item.color === "rainbow") {
      dot.className += " palette-dot-rainbow";
      const picker = document.createElement("input");
      picker.type = "color";
      picker.style.opacity = "0";
      picker.style.position = "absolute";
      picker.style.inset = "0";
      picker.style.cursor = "pointer";
      picker.onchange = e => {
        state.cropper.bgColor = e.target.value;
        renderCropCanvas();
        updateActiveDot(dot);
      };
      dot.appendChild(picker);
    } else {
      dot.style.backgroundColor = item.color;
    }

    if (state.cropper.bgColor === item.color) {
      dot.classList.add("active");
    }

    dot.addEventListener("click", () => {
      if (item.color !== "rainbow") {
        state.cropper.bgColor = item.color;
        renderCropCanvas();
        updateActiveDot(dot);
      }
    });

    container.appendChild(dot);
  });
}

function updateActiveDot(activeEl) {
  document.querySelectorAll(".palette-dot").forEach(d => d.classList.remove("active"));
  if (activeEl) activeEl.classList.add("active");
}

// 绘制飞牛官方原生平滑圆角 Squircle
function drawFnSquircle(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function renderCropCanvas() {
  const canvas = document.getElementById("studioCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const size = canvas.width; // 256
  ctx.clearRect(0, 0, size, size);

  // 飞牛官方平滑圆角 (~22%)
  const r = size * 0.22;

  // 裁剪路径
  ctx.save();
  drawFnSquircle(ctx, 0, 0, size, size, r);
  ctx.clip();

  // 底色填充
  if (state.cropper.bgColor && state.cropper.bgColor !== "transparent") {
    ctx.fillStyle = state.cropper.bgColor;
    ctx.fillRect(0, 0, size, size);
  }

  if (state.cropper.mode === "text") {
    // ========== 文字图标模式 ==========
    const rawText = String(state.cropper.text || "").trim();
    if (rawText) {
      const lines = rawText.split("\n");
      const numLines = lines.length;
      const fontSize = Number(state.cropper.fontSize) || 64;
      const fontColor = state.cropper.fontColor || "#ffffff";

      const lineHeight = fontSize * 1.18;
      const totalHeight = (numLines - 1) * lineHeight;
      const centerY = size / 2 + state.cropper.panY;
      const startY = centerY - (totalHeight / 2);
      const centerX = size / 2 + state.cropper.panX;

      const fontStack = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "WenQuanYi Micro Hei", sans-serif';
      ctx.font = `bold ${fontSize}px ${fontStack}`;
      ctx.fillStyle = fontColor;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const maxLineWidth = size * 0.85;

      lines.forEach((line, idx) => {
        const y = startY + idx * lineHeight;
        const textMetrics = ctx.measureText(line);
        if (textMetrics.width > maxLineWidth && textMetrics.width > 0) {
          const s = maxLineWidth / textMetrics.width;
          ctx.save();
          ctx.translate(centerX, y);
          ctx.scale(s, s);
          ctx.fillText(line, 0, 0);
          ctx.restore();
        } else {
          ctx.fillText(line, centerX, y);
        }
      });
    }
  } else {
    // ========== 图片模式 ==========
    if (state.cropper.image) {
      ctx.save();
      ctx.translate(size / 2 + state.cropper.panX, size / 2 + state.cropper.panY);
      ctx.rotate((state.cropper.rotation * Math.PI) / 180);
      ctx.scale(state.cropper.scale, state.cropper.scale);

      const img = state.cropper.image;
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;

      // 如果是原始原图（含新上传/抓取及已保存原图的图标），按 0.75 留出优雅边距；
      // 仅当历史遗留没有原图的成型已有图标时，按 1:1 完整铺满裁剪画布
      const ratio = (!state.cropper.hasRawSource && state.cropper.isExistingIcon) ? 1.0 : 0.75;
      const fitScale = (size * ratio) / Math.max(iw, ih);
      const dw = iw * fitScale;
      const dh = ih * fitScale;

      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }
  }

  ctx.restore();
}

// 切换图标工坊模式：图片模式 / 文字图标模式
function setCropperMode(mode, doRender = true) {
  state.cropper.mode = mode;
  state.cropper.isModified = true;

  const tabImg = document.getElementById("tabModeImage");
  const tabTxt = document.getElementById("tabModeText");
  const actionsImg = document.getElementById("imageModeActions");
  const panelTxt = document.getElementById("textModePanel");
  const onlineBar = document.getElementById("onlineUrlBar");
  const stationBar = document.getElementById("iconStationBar");

  if (mode === "text") {
    if (tabTxt) tabTxt.classList.add("active");
    if (tabImg) tabImg.classList.remove("active");
    if (actionsImg) actionsImg.style.display = "none";
    if (onlineBar) onlineBar.style.display = "none";
    if (stationBar) stationBar.style.display = "none";
    if (panelTxt) panelTxt.style.display = "flex";

    // 若文字为空，优先自动从标题同步
    if (!state.cropper.text) {
      const title = document.getElementById("fieldTitle")?.value.trim() || "";
      state.cropper.text = title;
      const txtInput = document.getElementById("fieldTextContent");
      if (txtInput) txtInput.value = title;
    }
    // 文字图标必须有底色，若为透明则默认使用经典飞牛蓝
    if (!state.cropper.bgColor || state.cropper.bgColor === "transparent") {
      state.cropper.bgColor = "#3b82f6";
      initPaletteDots();
    }
  } else {
    if (tabImg) tabImg.classList.add("active");
    if (tabTxt) tabTxt.classList.remove("active");
    if (actionsImg) actionsImg.style.display = "";
    if (panelTxt) panelTxt.style.display = "none";
  }

  if (doRender) {
    renderCropCanvas();
  }
}

// 加载并解析在线图片地址 (绕过防盗链与 CORS 跨域污染)
async function handleLoadOnlineUrl(inputUrl) {
  const url = (inputUrl || document.getElementById("fieldOnlineImgUrl")?.value || "").trim();
  if (!url) return showToast("请输入或粘贴在线图片地址", "error");

  const btn = document.getElementById("btnConfirmOnlineUrl");
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa fa-spinner fa-spin"></i>`;
  }

  try {
    const res = await fetchApi("/fetch-online-image", {
      method: "POST",
      body: JSON.stringify({ url })
    });
    if (res.dataUrl) {
      setCropperMode("image", false);
      state.cropper.isModified = true;
      state.cropper.isExistingIcon = false;
      state.cropper.hasRawSource = true;
      state.cropper.rawSource = res.dataUrl;
      state.cropper.scale = 1.0;
      state.cropper.panX = 0;
      state.cropper.panY = 0;
      state.cropper.rotation = 0;
      loadCropperImage(res.dataUrl, false, true);
      showToast("在线图片加载成功！", "success");
      const bar = document.getElementById("onlineUrlBar");
      if (bar) bar.style.display = "none";
    } else {
      throw new Error(res.message || "未能获取在线图片");
    }
  } catch (err) {
    // 降级：直接尝试前端加载，并在实际 onload/onerror 时提示结果
    setCropperMode("image", false);
    state.cropper.isModified = true;
    state.cropper.isExistingIcon = false;
    state.cropper.hasRawSource = false;
    state.cropper.rawSource = null;
    loadCropperImage(url, false, false,
      () => {
        showToast("在线图片已加载", "success");
        const bar = document.getElementById("onlineUrlBar");
        if (bar) bar.style.display = "none";
      },
      () => {
        showToast("获取在线图片失败: " + err.message, "error");
      }
    );
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `加载`;
    }
  }
}

// 自动检测图片有效非透明主体边界，自动缩放填满裁剪框
function autoFitCropperScale(img) {
  if (!img) return 1.0;
  const iw = img.naturalWidth || img.width || 0;
  const ih = img.naturalHeight || img.height || 0;
  if (!iw || !ih) return 1.33;
  try {
    const S = 128;
    const c = document.createElement("canvas");
    c.width = S;
    c.height = S;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, S, S);
    const data = ctx.getImageData(0, 0, S, S).data;
    let minX = S, minY = S, maxX = -1, maxY = -1;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        if (data[(y * S + x) * 4 + 3] > 16) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX >= minX && maxY >= minY) {
      const cw = (maxX - minX + 1) / S;
      const ch = (maxY - minY + 1) / S;
      const contentMax = Math.max(cw * iw, ch * ih) / Math.max(iw, ih);
      if (contentMax > 0.05) {
        const ideal = 1.0 / (0.75 * contentMax);
        return Math.max(0.5, Math.min(4.0, parseFloat(ideal.toFixed(2))));
      }
    }
  } catch (_) {}
  return 1.33;
}

function loadCropperImage(src, isExisting = false, hasRaw = false, onSuccess, onFail) {
  if (!src) return;
  const img = new Image();
  if (!src.startsWith("data:")) {
    img.crossOrigin = "anonymous";
  }
  const applyLoaded = (loadedImg) => {
    state.cropper.image = loadedImg;
    state.cropper.isExistingIcon = isExisting;
    state.cropper.hasRawSource = hasRaw;
    if (!isExisting && state.cropper.isModified) {
      state.cropper.scale = autoFitCropperScale(loadedImg);
    }
    renderCropCanvas();
    if (typeof onSuccess === "function") onSuccess();
  };
  img.onload = () => applyLoaded(img);
  img.onerror = () => {
    if (img.crossOrigin) {
      const fallbackImg = new Image();
      fallbackImg.onload = () => applyLoaded(fallbackImg);
      fallbackImg.onerror = () => {
        if (typeof onFail === "function") onFail();
      };
      fallbackImg.src = src;
    } else if (typeof onFail === "function") {
      onFail();
    }
  };
  img.src = src;
}

function initCanvasEvents() {
  const wrapper = document.getElementById("canvasContainer");
  const displayRatio = 256 / 128;

  // 拖动平移
  wrapper.addEventListener("mousedown", e => {
    state.cropper.isDragging = true;
    state.cropper.dragStartX = e.clientX;
    state.cropper.dragStartY = e.clientY;
    state.cropper.startPanX = state.cropper.panX;
    state.cropper.startPanY = state.cropper.panY;
  });

  window.addEventListener("mousemove", e => {
    if (!state.cropper.isDragging) return;
    const dx = (e.clientX - state.cropper.dragStartX) * displayRatio;
    const dy = (e.clientY - state.cropper.dragStartY) * displayRatio;
    state.cropper.panX = state.cropper.startPanX + dx;
    state.cropper.panY = state.cropper.startPanY + dy;
    state.cropper.isModified = true;
    renderCropCanvas();
  });

  window.addEventListener("mouseup", () => {
    state.cropper.isDragging = false;
  });

  // 显示缩放倍率悬浮提示并更新按钮 tooltip
  let zoomBadgeTimer = null;
  function showZoomBadge() {
    const badge = document.getElementById("cropZoomBadge");
    const pct = Math.round(state.cropper.scale * 100);
    if (badge) {
      badge.textContent = `${pct}%`;
      badge.classList.add("is-visible");
      if (zoomBadgeTimer) clearTimeout(zoomBadgeTimer);
      zoomBadgeTimer = setTimeout(() => {
        badge.classList.remove("is-visible");
      }, 1200);
    }

    const zoomInBtn = document.getElementById("btnZoomIn");
    const zoomOutBtn = document.getElementById("btnZoomOut");
    const resetBtn = document.getElementById("btnResetCrop");
    if (state.cropper.mode === "text") {
      const sz = state.cropper.fontSize || 64;
      if (badge) badge.textContent = `${sz}px`;
      if (zoomInBtn) zoomInBtn.title = `放大字号 (当前 ${sz}px)`;
      if (zoomOutBtn) zoomOutBtn.title = `缩小字号 (当前 ${sz}px)`;
      if (resetBtn) resetBtn.title = `居中重置`;
    } else {
      if (zoomInBtn) zoomInBtn.title = `放大 (当前 ${pct}%，上限 2000%)`;
      if (zoomOutBtn) zoomOutBtn.title = `缩小 (当前 ${pct}%，下限 10%)`;
      if (resetBtn) resetBtn.title = `重置位置与缩放 (当前 ${pct}%)`;
    }
  }

  // 滚轮缩放
  wrapper.addEventListener("wheel", e => {
    e.preventDefault();
    if (state.cropper.mode === "text") {
      const delta = e.deltaY > 0 ? -2 : 2;
      const cur = Number(state.cropper.fontSize) || 64;
      const next = Math.max(18, Math.min(140, cur + delta));
      state.cropper.fontSize = next;
      const slider = document.getElementById("fieldTextSize");
      if (slider) slider.value = next;
      const badge = document.getElementById("textSizeBadge");
      if (badge) badge.textContent = `${next}px`;
      state.cropper.isModified = true;
      renderCropCanvas();
      showZoomBadge();
      return;
    }
    // 按比例平滑缩放，解除 3.0x 限制，支持 0.1x (10%) ~ 20.0x (2000%)
    const factor = e.deltaY > 0 ? 0.92 : 1.08;
    state.cropper.scale = Math.max(0.1, Math.min(20.0, parseFloat((state.cropper.scale * factor).toFixed(3))));
    state.cropper.isModified = true;
    renderCropCanvas();
    showZoomBadge();
  }, { passive: false });

  // 双击画布重置大小与位置
  wrapper.addEventListener("dblclick", () => {
    state.cropper.scale = (state.cropper.mode === "image" && state.cropper.hasRawSource && state.cropper.image)
      ? autoFitCropperScale(state.cropper.image)
      : 1.0;
    state.cropper.panX = 0;
    state.cropper.panY = 0;
    state.cropper.rotation = 0;
    state.cropper.isModified = true;
    renderCropCanvas();
    showZoomBadge();
  });

  // 触摸屏单指拖拽与双指捏合缩放支持
  let touchStartDist = 0;
  let touchStartScale = 1.0;
  wrapper.addEventListener("touchstart", e => {
    if (e.touches.length === 1) {
      state.cropper.isDragging = true;
      state.cropper.dragStartX = e.touches[0].clientX;
      state.cropper.dragStartY = e.touches[0].clientY;
      state.cropper.startPanX = state.cropper.panX;
      state.cropper.startPanY = state.cropper.panY;
    } else if (e.touches.length === 2) {
      state.cropper.isDragging = false;
      touchStartDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      touchStartScale = state.cropper.scale;
    }
  }, { passive: true });

  wrapper.addEventListener("touchmove", e => {
    if (e.touches.length === 1 && state.cropper.isDragging) {
      const dx = (e.touches[0].clientX - state.cropper.dragStartX) * displayRatio;
      const dy = (e.touches[0].clientY - state.cropper.dragStartY) * displayRatio;
      state.cropper.panX = state.cropper.startPanX + dx;
      state.cropper.panY = state.cropper.startPanY + dy;
      state.cropper.isModified = true;
      renderCropCanvas();
    } else if (e.touches.length === 2 && touchStartDist > 0) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const ratio = dist / touchStartDist;
      state.cropper.scale = Math.max(0.1, Math.min(20.0, parseFloat((touchStartScale * ratio).toFixed(3))));
      state.cropper.isModified = true;
      renderCropCanvas();
      showZoomBadge();
    }
  }, { passive: true });

  wrapper.addEventListener("touchend", () => {
    state.cropper.isDragging = false;
    touchStartDist = 0;
  });

  // 工具栏按钮控制
  document.getElementById("btnRotateCCW").onclick = () => {
    state.cropper.rotation = (state.cropper.rotation - 90) % 360;
    state.cropper.isModified = true;
    renderCropCanvas();
  };
  document.getElementById("btnRotateCW").onclick = () => {
    state.cropper.rotation = (state.cropper.rotation + 90) % 360;
    state.cropper.isModified = true;
    renderCropCanvas();
  };
  document.getElementById("btnResetCrop").onclick = () => {
    state.cropper.scale = (state.cropper.mode === "image" && state.cropper.hasRawSource && state.cropper.image)
      ? autoFitCropperScale(state.cropper.image)
      : 1.0;
    state.cropper.panX = 0;
    state.cropper.panY = 0;
    state.cropper.rotation = 0;
    state.cropper.isModified = true;
    renderCropCanvas();
    showZoomBadge();
  };
  document.getElementById("btnZoomOut").onclick = () => {
    if (state.cropper.mode === "text") {
      const cur = Number(state.cropper.fontSize) || 64;
      const next = Math.max(18, cur - 4);
      state.cropper.fontSize = next;
      const slider = document.getElementById("fieldTextSize");
      if (slider) slider.value = next;
      const badge = document.getElementById("textSizeBadge");
      if (badge) badge.textContent = `${next}px`;
      state.cropper.isModified = true;
      renderCropCanvas();
      showZoomBadge();
      return;
    }
    const step = Math.max(0.08, parseFloat((state.cropper.scale * 0.15).toFixed(3)));
    state.cropper.scale = Math.max(0.1, parseFloat((state.cropper.scale - step).toFixed(2)));
    state.cropper.isModified = true;
    renderCropCanvas();
    showZoomBadge();
  };
  document.getElementById("btnZoomIn").onclick = () => {
    if (state.cropper.mode === "text") {
      const cur = Number(state.cropper.fontSize) || 64;
      const next = Math.min(140, cur + 4);
      state.cropper.fontSize = next;
      const slider = document.getElementById("fieldTextSize");
      if (slider) slider.value = next;
      const badge = document.getElementById("textSizeBadge");
      if (badge) badge.textContent = `${next}px`;
      state.cropper.isModified = true;
      renderCropCanvas();
      showZoomBadge();
      return;
    }
    const step = Math.max(0.08, parseFloat((state.cropper.scale * 0.15).toFixed(3)));
    state.cropper.scale = Math.min(20.0, parseFloat((state.cropper.scale + step).toFixed(2)));
    state.cropper.isModified = true;
    renderCropCanvas();
    showZoomBadge();
  };
}

// ==================== 图标数据管理 ====================
async function loadIcons() {
  try {
    const data = await fetchApi("/icons");
    state.icons = data.icons || [];
    renderIcons();
    updateStats();
  } catch (err) {
    showToast("获取图标列表失败: " + err.message, "error");
  }
}

function renderIcons() {
  const grid = document.getElementById("iconGrid");
  const keyword = state.searchKeyword.toLowerCase().trim();
  const filter = state.activeFilter;

  const filtered = state.icons.filter(item => {
    const isIframe = Number(item.OpenInPage) === 1;
    if (filter === "native" && isIframe) return false;
    if (filter === "shortcut" && !isIframe) return false;
    if (!keyword) return true;
    const text = `${item.fndata_Title} ${item.fndata_Lan} ${item.fndata_Wan} ${item.appname || ""}`.toLowerCase();
    return text.includes(keyword);
  });

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div style="grid-column: 1/-1; text-align: center; padding: 3rem; color: var(--text-dim);">
        <i class="fa fa-folder-open-o" style="font-size: 2.5rem; margin-bottom: 0.8rem; opacity: 0.4;"></i>
        <div>没有找到匹配的图标，点击右上角「添加图标」开始创建</div>
      </div>
    `;
    return;
  }

  grid.innerHTML = filtered.map(item => {
    let imgSrc = item.fndata_LanPic || "";
    if (imgSrc.startsWith("/deskdata/img/")) {
      imgSrc = imgSrc.replace("/deskdata/img/", "/api/img/");
    }
    if (imgSrc.startsWith("/api/img/")) {
      const stamp = item.updatedAt || Date.now();
      imgSrc = `${API_BASE.replace(/\/api$/, "")}${imgSrc}?t=${stamp}`;
    }
    const isIframe = Number(item.OpenInPage) === 1;
    const tag = isIframe
      ? `<span class="icon-tag-shortcut"><span class="tag-dot"></span>页内窗口</span>`
      : `<span class="icon-tag-native"><span class="tag-dot"></span>新标签页</span>`;
    const nativeBadge = item.nativeInstalled
      ? `<span class="icon-tag-installed" title="已安装为绿联原生应用 (${escapeHtml(item.nativeAppId || "")})，手机端 App 可见"><i class="fa fa-mobile"></i> 原生应用</span>`
      : "";

    const safeTitle = escapeHtml(item.fndata_Title);
    const safeLan = escapeHtml(item.fndata_Lan || "未配置");
    const safeWan = escapeHtml(item.fndata_Wan || "");
    const safeImgSrc = escapeHtml(imgSrc);
    const numId = parseInt(item.id, 10) || 0;
    const addrText = `内网: ${safeLan}${safeWan ? ` · 外网: ${safeWan}` : ""}`;

    return `
      <article class="icon-card">
        <div class="icon-card-head">
          <img class="icon-thumb" src="${safeImgSrc}" alt="${safeTitle}" onerror="this.src='favicon.ico'">
          <div class="icon-info">
            <div class="icon-title" title="${safeTitle}">${safeTitle}</div>
            <div class="icon-meta" title="${addrText}">${addrText}</div>
          </div>
        </div>
        <div class="icon-card-foot">
          <div>${tag}${nativeBadge}</div>
          <div class="icon-actions">
            ${state.canPackUpk !== false ? `
            <button class="btn btn-icon btn-sm btn-install-native${item.nativeInstalled ? " is-installed" : ""}" onclick="installIconUpk(${numId}, this)" title="${item.nativeInstalled ? "已安装到应用中心，点击重新安装/更新" : "一键安装为绿联原生应用（手机端 App 可见）"}">
              <i class="fa ${item.nativeInstalled ? "fa-check-circle" : "fa-mobile"}"></i>
            </button>
            <button class="btn btn-icon btn-sm" onclick="exportIconUpk(${numId}, this)" title="导出绿联原生应用 (.upk)">
              <i class="fa fa-cube"></i>
            </button>` : ""}
            <button class="btn btn-icon btn-sm" onclick="openIconPreview('${numId}')" title="打开/测试访问">
              <i class="fa fa-external-link"></i>
            </button>
            <button class="btn btn-icon btn-sm" onclick="editIcon(${numId})" title="编辑图标">
              <i class="fa fa-pencil"></i>
            </button>
            <button class="btn btn-icon btn-sm btn-del" onclick="deleteIcon(${numId})" title="删除">
              <i class="fa fa-trash"></i>
            </button>
          </div>
        </div>
      </article>
    `;
  }).join("");
}

function openIconPreview(id) {
  const item = state.icons.find(i => String(i.id) === String(id));
  if (!item) return;
  if (isWanAccess() && !item.fndata_Wan && window.location.hostname.includes("ug.link")) {
    showToast("当前处于远程访问下，该应用未配置公网外部地址，外网无法直连局域网端口", "warning");
  }
  const finalUrl = resolveDesktopUrl(item);
  if (finalUrl) window.open(finalUrl, "_blank");
}

async function exportIconUpk(id, btn) {
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa fa-spinner fa-spin"></i>`;
  }
  showToast("正在打包极简原生应用 (.upk)...", "info");
  try {
    const token = localStorage.getItem("fndesk_token");
    const headers = token ? { "x-auth-token": token } : {};
    const res = await fetch(`${API_BASE}/icons/${id}/export-upk`, { headers });
    const ct = (res.headers.get("Content-Type") || "").toLowerCase();
    if (!res.ok || ct.includes("application/json")) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.message || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const disp = res.headers.get("Content-Disposition") || "";
    const m = disp.match(/filename="([^"]+)"/i);
    const filename = m ? m[1] : `ugdesk_app_${id}.upk`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast("已导出原生 .upk 安装包，在绿联应用中心手动安装后即可在手机端 App 显示！", "success");
  } catch (err) {
    showToast("导出 .upk 失败: " + err.message, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i class="fa fa-cube"></i>`;
    }
  }
}

async function loadUgosConfig() {
  try {
    const res = await fetchApi("/ugos-config");
    state.ugosConfig = {
      configured: Boolean(res.configured),
      username: res.username || "",
      installPath: res.installPath || "/volume1"
    };
    const statusEl = document.getElementById("ugosConfigStatus");
    const userEl = document.getElementById("ugosUsername");
    const pathEl = document.getElementById("ugosInstallPath");
    if (statusEl) {
      statusEl.textContent = res.configured ? `已连接 (${res.username})` : "未配置";
      statusEl.classList.toggle("is-ok", Boolean(res.configured));
    }
    if (userEl && res.username) userEl.value = res.username;
    if (pathEl && res.installPath) pathEl.value = res.installPath;
  } catch (_) {}
}

async function saveUgosConfig() {
  const btn = document.getElementById("btnSaveUgosConfig");
  const username = (document.getElementById("ugosUsername")?.value || "").trim();
  const password = document.getElementById("ugosPassword")?.value || "";
  const installPath = document.getElementById("ugosInstallPath")?.value || "/volume1";
  if (!username) return showToast("请输入绿联管理员账号", "error");

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa fa-spinner fa-spin"></i> 验证连接中...`;
  }
  try {
    const res = await fetchApi("/ugos-config", {
      method: "POST",
      body: JSON.stringify({ username, password, installPath })
    });
    const pwdEl = document.getElementById("ugosPassword");
    if (pwdEl) pwdEl.value = "";
    showToast(res.message || "绿联应用中心联动配置成功！", "success");
    if (res.restarting) {
      await waitForServiceReadyAndRefresh();
    } else {
      await loadUgosConfig();
    }
  } catch (err) {
    showToast("验证失败: " + err.message, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i class="fa fa-check-circle"></i> 保存并验证连接`;
    }
  }
}

async function waitForServiceReadyAndRefresh() {
  for (let i = 0; i < 16; i++) {
    await new Promise((r) => setTimeout(r, 800));
    try {
      const st = await fetchApi("/status");
      if (st && st.ready) {
        await Promise.all([loadUgosConfig(), loadDesktopStatus(), loadDockerContainers(), loadIcons()]);
        showToast("权限已就绪，Docker 与原生功能已全部解锁！", "success");
        return;
      }
    } catch (_) {}
  }
}

async function installIconUpk(id, btn) {
  if (!state.ugosConfig || !state.ugosConfig.configured) {
    await loadUgosConfig();
  }
  if (!state.ugosConfig || !state.ugosConfig.configured) {
    showToast("请先在设置中配置绿联管理员账号与密码", "warning");
    openModal("settingsModal");
    return;
  }

  const origHtml = btn ? btn.innerHTML : "";
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="fa fa-spinner fa-spin"></i>`;
  }
  showToast("正在打包并自动安装为绿联原生应用...", "info");
  try {
    const res = await fetchApi(`/icons/${id}/install-upk`, { method: "POST" });
    showToast(res.message || "原生应用安装成功！PC 桌面与手机端 App 已同步生效！", "success");
    await loadIcons();
  } catch (err) {
    showToast("自动安装失败: " + err.message, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml || `<i class="fa fa-mobile"></i>`;
    }
  }
}

function openAddIconModal() {
  document.getElementById("iconForm").reset();
  document.getElementById("fieldId").value = "";
  document.getElementById("fieldLanPic").value = "";
  document.getElementById("fieldIconDataUrl").value = "";
  document.getElementById("fieldAppname").value = "";
  document.getElementById("editModalTitle").innerHTML = `<i class="fa fa-crop" style="color: var(--accent);"></i> 添加应用图标`;
  
  state.editingNative = false;
  const genNativeEl = document.getElementById("fieldGenerateNative");
  if (genNativeEl) genNativeEl.checked = false;

  state.cropper.image = null;
  state.cropper.rawSource = null;
  state.cropper.hasRawSource = false;
  state.cropper.isModified = false;
  state.cropper.isExistingIcon = false;
  state.cropper.scale = 1.0;
  state.cropper.panX = 0;
  state.cropper.panY = 0;
  state.cropper.rotation = 0;
  state.cropper.bgColor = "transparent";
  state.cropper.mode = "image";
  state.cropper.text = "";
  state.cropper.fontSize = 64;
  state.cropper.fontColor = "#ffffff";

  setCropperMode("image", false);
  const txtInput = document.getElementById("fieldTextContent");
  if (txtInput) txtInput.value = "";
  const szInput = document.getElementById("fieldTextSize");
  if (szInput) szInput.value = 64;
  const szBadge = document.getElementById("textSizeBadge");
  if (szBadge) szBadge.textContent = "64px";
  const urlInput = document.getElementById("fieldOnlineImgUrl");
  if (urlInput) urlInput.value = "";
  const urlBar = document.getElementById("onlineUrlBar");
  if (urlBar) urlBar.style.display = "none";
  const stationBar = document.getElementById("iconStationBar");
  if (stationBar) stationBar.style.display = "none";

  const autoUpkEl = document.getElementById("fieldAutoInstallUpk");
  const autoUpkText = document.getElementById("autoInstallUpkText");
  if (autoUpkEl) {
    const canPack = state.canPackUpk !== false;
    autoUpkEl.disabled = !canPack;
    autoUpkEl.checked = canPack;
    if (autoUpkText) {
      autoUpkText.textContent = canPack
        ? "保存后自动安装为绿联原生应用（手机端 App 可见）"
        : "当前 ARM64 架构暂缺官方 ugcli 打包器，仅同步桌面快捷方式";
    }
  }

  const sel = document.getElementById("dockerSelect");
  if (sel) sel.value = "";
  renderDockerPortChips([], "");

  renderCropCanvas();
  initPaletteDots();
  openModal("editModal");
}

function editIcon(id) {
  const item = state.icons.find(i => String(i.id) === String(id));
  if (!item) return;

  document.getElementById("iconForm").reset();

  document.getElementById("fieldId").value = item.id;
  document.getElementById("fieldTitle").value = item.fndata_Title || "";
  document.getElementById("fieldLan").value = item.fndata_Lan || "";
  document.getElementById("fieldWan").value = item.fndata_Wan || "";
  document.getElementById("fieldOpenInPage").value = item.OpenInPage !== undefined ? item.OpenInPage : 0;
  document.getElementById("fieldProtocol").value = item.fndata_Protocol !== undefined ? item.fndata_Protocol : 0;
  document.getElementById("fieldLanPic").value = item.fndata_LanPic || "";
  document.getElementById("fieldAppname").value = item.appname || "";
  
  state.editingNative = false;
  const genNativeEl = document.getElementById("fieldGenerateNative");
  if (genNativeEl) genNativeEl.checked = false;
  
  document.getElementById("editModalTitle").innerHTML = `<i class="fa fa-crop" style="color: var(--accent);"></i> 编辑应用图标`;

  // 回显裁切、底色与文字图标设置
  const cs = item.cropSettings || {};
  state.cropper.isModified = false;
  state.cropper.mode = cs.mode || "image";
  state.cropper.panX = cs.panX || 0;
  state.cropper.panY = cs.panY || 0;
  state.cropper.rotation = cs.rotation || 0;
  state.cropper.bgColor = cs.bgColor || "transparent";
  state.cropper.text = cs.text || (cs.mode === "text" ? item.fndata_Title : "");
  state.cropper.fontSize = cs.fontSize || 64;
  state.cropper.fontColor = cs.fontColor || "#ffffff";

  setCropperMode(state.cropper.mode, false);
  const txtInput = document.getElementById("fieldTextContent");
  if (txtInput) txtInput.value = state.cropper.text;
  const szInput = document.getElementById("fieldTextSize");
  if (szInput) szInput.value = state.cropper.fontSize;
  const szBadge = document.getElementById("textSizeBadge");
  if (szBadge) szBadge.textContent = state.cropper.fontSize + "px";
  const urlInput = document.getElementById("fieldOnlineImgUrl");
  if (urlInput) urlInput.value = "";
  const urlBar = document.getElementById("onlineUrlBar");
  if (urlBar) urlBar.style.display = "none";
  const stationBar = document.getElementById("iconStationBar");
  if (stationBar) stationBar.style.display = "none";

  document.querySelectorAll(".font-color-dot").forEach(d => {
    d.classList.toggle("active", d.dataset.color === state.cropper.fontColor);
  });

  // 回显当前是否已安装绿联原生应用
  const autoUpkEl = document.getElementById("fieldAutoInstallUpk");
  const autoUpkText = document.getElementById("autoInstallUpkText");
  if (autoUpkEl) {
    const canPack = state.canPackUpk !== false;
    autoUpkEl.disabled = !canPack;
    autoUpkEl.checked = canPack && Boolean(item.nativeInstalled);
    if (autoUpkText) {
      autoUpkText.textContent = canPack
        ? "保存后自动安装为绿联原生应用（手机端 App 可见）"
        : "当前 ARM64 架构暂缺官方 ugcli 打包器，仅同步桌面快捷方式";
    }
  }

  const sel = document.getElementById("dockerSelect");
  if (sel) {
    sel.value = "";
    const matched = state.dockerContainers.find(c =>
      (c.hostPort && String(c.hostPort) === String(item.fndata_Lan)) ||
      (c.name && c.name.toLowerCase() === (item.fndata_Title || "").toLowerCase())
    );
    if (matched) {
      sel.value = matched.name;
    }
  }

  // 关键：优先载入无损原始图 (rawPic)，若加载失败则自动回退到已成型的 fndata_LanPic
  const rawPic = item.fndata_RawPic || "";
  const buildImgUrl = (p) => {
    if (!p) return "";
    let s = p;
    if (s.startsWith("/deskdata/img/")) s = s.replace("/deskdata/img/", "/api/img/");
    if (s.startsWith("/api/img/") || s.startsWith("/deskdata")) {
      const stamp = item.updatedAt || Date.now();
      return `${API_BASE.replace(/\/api$/, "")}${s}?t=${stamp}`;
    }
    return s;
  };
  const fallbackLanSrc = buildImgUrl(item.fndata_LanPic || "");
  if (rawPic) {
    state.cropper.hasRawSource = true;
    state.cropper.isExistingIcon = false;
    state.cropper.scale = cs.scale !== undefined ? cs.scale : 1.0;
    state.cropper.rawSource = rawPic;
    loadCropperImage(buildImgUrl(rawPic), false, true, null, () => {
      if (fallbackLanSrc) {
        state.cropper.hasRawSource = false;
        state.cropper.isExistingIcon = true;
        state.cropper.scale = 1.0;
        state.cropper.rawSource = null;
        loadCropperImage(fallbackLanSrc, true, false);
      }
    });
  } else {
    state.cropper.hasRawSource = false;
    state.cropper.isExistingIcon = true;
    state.cropper.scale = 1.0;
    state.cropper.rawSource = null;
    loadCropperImage(fallbackLanSrc, true, false);
  }

  renderDockerPortChips([], "");
  initPaletteDots();
  openModal("editModal");
}

async function deleteIcon(id) {
  const ok = await showConfirmDialog({
    title: "确认删除图标",
    message: "确定要删除该应用图标吗？删除后绿联桌面将立即同步移除。",
    confirmText: "确认删除",
    danger: true
  });
  if (!ok) return;
  try {
    await fetchApi(`/icons/${id}`, { method: "DELETE" });
    showToast("图标已删除，刷新绿联桌面即可同步移除！", "success");
    loadIcons();
    markDesktopDirty(false);
    notifyDesktopRefresh();
  } catch (err) {
    showToast("删除失败: " + err.message, "error");
  }
}

// 嗅探抓取 Favicon（站点抓不到时自动回退内置 IconStation 图标库）
async function handleSniffFavicon() {
  const portOrUrl = document.getElementById("fieldLan").value.trim() || document.getElementById("fieldWan").value.trim();
  const title = document.getElementById("fieldTitle").value.trim();
  if (!portOrUrl && !title) {
    return showToast("请先填写应用名称或内网端口/地址", "error");
  }

  const btn = document.getElementById("btnSniffFavicon");
  btn.disabled = true;
  btn.innerHTML = `<i class="fa fa-spinner fa-spin"></i> <span>抓取中</span>`;

  try {
    const res = await fetchApi("/fetch-favicon", {
      method: "POST",
      body: JSON.stringify({ url: portOrUrl, title })
    });
    if (res.dataUrl) {
      setCropperMode("image", false);
      state.cropper.isModified = true;
      state.cropper.isExistingIcon = false;
      state.cropper.hasRawSource = true;
      state.cropper.rawSource = res.dataUrl;
      state.cropper.scale = 1.0;
      state.cropper.panX = 0;
      state.cropper.panY = 0;
      state.cropper.rotation = 0;
      loadCropperImage(res.dataUrl, false, true);
      if (res.source === "iconstation") {
        showToast(`已从内置图标库匹配「${res.matchedName || title}」`, "success");
      } else {
        showToast("已抓取站点高清图标！", "success");
      }
    }
  } catch (err) {
    showToast(err.message || "未能抓取到图标，可在「图标库」搜索", "error");
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="fa fa-magic"></i> <span>自动抓取</span>`;
  }
}

// 保存图标
async function saveIcon() {
  const title = document.getElementById("fieldTitle").value.trim();
  if (!title) return showToast("请输入应用名称", "error");

  const isEdit = Boolean(document.getElementById("fieldId").value);
  const targetId = isEdit ? parseInt(document.getElementById("fieldId").value, 10) : undefined;

  const payload = {
    id: targetId,
    fndata_Title: title,
    fndata_Lan: document.getElementById("fieldLan").value.trim(),
    fndata_Wan: document.getElementById("fieldWan").value.trim(),
    OpenInPage: parseInt(document.getElementById("fieldOpenInPage").value, 10),
    fndata_Protocol: parseInt(document.getElementById("fieldProtocol").value, 10),
    generateNative: Boolean(document.getElementById("fieldGenerateNative")?.checked),
    fndata_LanPic: document.getElementById("fieldLanPic").value || "",
    fndata_RawPic: isEdit ? (state.icons.find(i => String(i.id) === String(targetId))?.fndata_RawPic || "") : "",
    appname: document.getElementById("fieldAppname").value || undefined,
    cropSettings: {
      mode: state.cropper.mode || "image",
      text: state.cropper.text || "",
      fontSize: state.cropper.fontSize || 64,
      fontColor: state.cropper.fontColor || "#ffffff",
      scale: state.cropper.scale,
      panX: state.cropper.panX,
      panY: state.cropper.panY,
      rotation: state.cropper.rotation,
      bgColor: state.cropper.bgColor
    }
  };

  // 关键：若为文字图标、新上传/抓取/微调了图标、新建图标或需要生成原生应用时，导出并发送 iconDataUrl 与 rawIconDataUrl
  if (!isEdit || state.cropper.isModified || state.cropper.mode === "text" || !payload.fndata_LanPic || payload.generateNative) {
    const canvas = document.getElementById("studioCanvas");
    try {
      payload.iconDataUrl = canvas.toDataURL("image/png");
    } catch (_) {}
    if (state.cropper.rawSource && state.cropper.rawSource.startsWith("data:")) {
      payload.rawIconDataUrl = state.cropper.rawSource;
    }
  }

  // 记录原生应用勾选状态是否发生变化，用于保存后自动重挂桌面避免图标重复
  const prevNative = isEdit ? Boolean(state.editingNative) : false;

  const btn = document.getElementById("btnSaveIcon");
  btn.disabled = true;
  btn.innerHTML = `<i class="fa fa-spinner fa-spin"></i> <span>保存中...</span>`;

  try {
    const saveRes = await fetchApi("/icons", {
      method: "POST",
      body: JSON.stringify(payload)
    });

    const autoInstall = Boolean(document.getElementById("fieldAutoInstallUpk")?.checked);
    const savedId = saveRes?.item?.id || targetId;

    // 桌面即时同步生效
    showToast("应用配置已保存并同步为绿联原生快捷方式（刷新桌面生效）！", "success");
    closeModal("editModal");
    await loadIcons();
    markDesktopDirty(false);
    notifyDesktopRefresh();

    if (autoInstall && savedId) {
      await installIconUpk(savedId, null);
    }
  } catch (err) {
    showToast("保存失败: " + err.message, "error");
  } finally {
    btn.disabled = false;
    btn.innerHTML = `完成保存`;
  }
}

// ==================== Docker 容器嗅探 ====================
function renderDockerPortChips(ports, activePort) {
  const box = document.getElementById("dockerPortChips");
  if (!box) return;
  const list = Array.isArray(ports) ? ports.filter(Boolean) : [];
  if (list.length <= 1) {
    box.style.display = "none";
    box.innerHTML = "";
    return;
  }
  box.style.display = "flex";
  box.innerHTML = list.map(p => {
    const isAct = String(p) === String(activePort);
    return `<button type="button" class="docker-port-chip${isAct ? " active" : ""}" data-port="${escapeHtml(p)}">:${escapeHtml(p)}</button>`;
  }).join("");
  box.querySelectorAll(".docker-port-chip").forEach(btn => {
    btn.onclick = () => {
      const port = btn.getAttribute("data-port") || "";
      document.getElementById("fieldLan").value = port;
      box.querySelectorAll(".docker-port-chip").forEach(b => b.classList.toggle("active", b === btn));
      handleSniffFavicon();
    };
  });
}

async function loadDockerContainers() {
  try {
    const data = await fetchApi("/docker/containers");
    state.dockerContainers = data.containers || [];

    const select = document.getElementById("dockerSelect");
    if (!select) return;
    select.innerHTML = '<option value="">-- 选择运行中的 Docker 容器一键填入 --</option>';
    state.dockerContainers.forEach(c => {
      const opt = document.createElement("option");
      opt.value = c.name;
      const isHost = c.networkMode === "host";
      const ports = Array.isArray(c.ports) && c.ports.length ? c.ports : (c.hostPort ? [c.hostPort] : []);
      let desc = "";
      if (ports.length > 1) {
        desc = `:${ports.slice(0, 3).join(" / :")}${isHost ? " · host" : ""}`;
      } else if (ports.length === 1) {
        desc = `:${ports[0]}${isHost ? " · host" : ""}`;
      } else {
        desc = isHost ? "host · 未检测到端口" : "无端口映射";
      }
      opt.textContent = `${c.name} (${desc})`;
      select.appendChild(opt);
    });
  } catch (_) {}
}

function handleDockerSelect(e) {
  const name = e.target.value;
  if (!name) {
    renderDockerPortChips([], "");
    return;
  }
  const item = state.dockerContainers.find(c => c.name === name);
  if (!item) return;

  document.getElementById("fieldTitle").value = item.matchedBrand || item.name;
  const ports = Array.isArray(item.ports) && item.ports.length ? item.ports : (item.hostPort ? [item.hostPort] : []);
  const primaryPort = item.hostPort || ports[0] || "";
  if (primaryPort) {
    document.getElementById("fieldLan").value = primaryPort;
  } else if (item.lanUrl) {
    document.getElementById("fieldLan").value = item.lanUrl;
  } else {
    document.getElementById("fieldLan").value = "";
  }
  renderDockerPortChips(ports, primaryPort);

  if (item.presetDataUrl) {
    setCropperMode("image", false);
    state.cropper.isModified = true;
    state.cropper.isExistingIcon = false;
    state.cropper.hasRawSource = true;
    state.cropper.rawSource = item.presetDataUrl;
    state.cropper.scale = 1.0;
    state.cropper.panX = 0;
    state.cropper.panY = 0;
    state.cropper.rotation = 0;
    loadCropperImage(item.presetDataUrl, false, true);
  } else if (primaryPort) {
    handleSniffFavicon();
  }
}

// ==================== 统计与辅助 ====================
function updateStats() {
  document.getElementById("statTotalIcons").textContent = state.icons.length;
  document.getElementById("statNativeApps").textContent = state.icons.filter(i => Number(i.OpenInPage) !== 1).length;
  const shortcutsEl = document.getElementById("statShortcuts");
  if (shortcutsEl) shortcutsEl.textContent = state.icons.filter(i => Number(i.OpenInPage) === 1).length;
}

// ==================== 浅色 / 深色主题切换 ====================
const THEME_KEY = "fndesk_theme";

function applyTheme(theme, persist = true) {
  const isLight = theme === "light";
  document.body.classList.toggle("theme-light", isLight);
  document.documentElement.classList.remove("theme-light-pre");

  const icon = document.getElementById("themeIcon");
  const label = document.getElementById("themeLabel");
  const btn = document.getElementById("btnThemeToggle");
  if (icon) icon.className = isLight ? "fa fa-sun-o" : "fa fa-moon-o";
  if (label) label.textContent = isLight ? "深色" : "浅色";
  if (btn) btn.title = isLight ? "当前浅色模式，点击切换为深色" : "当前深色模式，点击切换为浅色";

  if (persist) {
    try { localStorage.setItem(THEME_KEY, isLight ? "light" : "dark"); } catch (_) {}
  }
}

function toggleTheme() {
  applyTheme(document.body.classList.contains("theme-light") ? "dark" : "light", true);
}

function getSystemTheme() {
  return (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
}

function initTheme() {
  let saved = "";
  try { saved = localStorage.getItem(THEME_KEY) || ""; } catch (_) {}
  applyTheme(saved || getSystemTheme(), false);
  if (window.matchMedia) {
    try {
      window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
        let manual = "";
        try { manual = localStorage.getItem(THEME_KEY) || ""; } catch (_) {}
        if (!manual) applyTheme(e.matches ? "dark" : "light", false);
      });
    } catch (_) {}
  }
}

// ==================== 待生效状态提示 ====================
// 保存配置后并不立即挂载桌面，仅做「有未生效改动」标记，等待用户手动点击「立即生效」统一应用。
function markDesktopDirty(dirty) {
  state.desktopDirty = Boolean(dirty);
  const btn = document.getElementById("btnApplyDesktop");
  if (!btn) return;
  if (state.desktopDirty) {
    btn.classList.add("is-dirty");
    btn.innerHTML = `<i class="fa fa-bolt"></i> <span>立即生效</span><span class="apply-dirty-dot"></span>`;
    btn.title = "有未生效的改动，点击同步到绿联桌面";
  } else {
    btn.classList.remove("is-dirty");
    btn.innerHTML = `<i class="fa fa-bolt"></i> <span>立即生效</span>`;
    btn.title = "将配置好的快捷图标立即同步到绿联桌面";
  }
}

function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.add("active");
  const modalBody = el.querySelector(".modal-body");
  if (modalBody) modalBody.scrollTop = 0;
  const innerModal = el.querySelector(".modal");
  if (innerModal) innerModal.scrollTop = 0;
}
function closeModal(id) {
  document.getElementById(id).classList.remove("active");
}

function showLoginModal() {
  openModal("loginModal");
}

// ==================== 初始化事件监听 ====================
document.addEventListener("DOMContentLoaded", () => {
  // 基础数据加载
  ensureLanIp();
  loadIcons();
  loadDockerContainers();
  checkDesktopStatus();

  // 主题初始化与切换
  initTheme();
  document.getElementById("btnThemeToggle").onclick = toggleTheme;

  // 顶部操作栏
  document.getElementById("btnApplyDesktop").onclick = applyDesktop;
  const btnMobileApply = document.getElementById("btnMobileApply");
  if (btnMobileApply) btnMobileApply.onclick = applyDesktop;
  const btnMobileAdd = document.getElementById("btnMobileAdd");
  if (btnMobileAdd) btnMobileAdd.onclick = openAddIconModal;
  document.getElementById("btnRestoreDesktop").onclick = () => openModal("restoreConfirmModal");
  document.getElementById("btnConfirmRestore").onclick = restoreDesktop;
  document.getElementById("btnCancelRestore").onclick = () => closeModal("restoreConfirmModal");
  document.getElementById("btnCloseRestoreModal").onclick = () => closeModal("restoreConfirmModal");


  loadUgosConfig();
  document.getElementById("btnSettings").onclick = () => {
    loadUgosConfig();
    openModal("settingsModal");
  };
  const btnSaveUgosConfig = document.getElementById("btnSaveUgosConfig");
  if (btnSaveUgosConfig) btnSaveUgosConfig.onclick = saveUgosConfig;
  document.getElementById("btnCloseSettings").onclick = () => closeModal("settingsModal");
  document.getElementById("btnCancelSettings").onclick = () => closeModal("settingsModal");

  // 检查更新与一键在线自升级
  let pendingUpdateInfo = null;
  const btnCheckUpdate = document.getElementById("btnCheckUpdate");
  const selfUpdateBox = document.getElementById("selfUpdateBox");
  const btnApplySelfUpdate = document.getElementById("btnApplySelfUpdate");

  if (btnCheckUpdate) {
    btnCheckUpdate.onclick = async () => {
      btnCheckUpdate.disabled = true;
      btnCheckUpdate.innerHTML = `<i class="fa fa-spinner fa-spin"></i> 检查中...`;
      try {
        const res = await fetchApi("/self-update/check");
        pendingUpdateInfo = res;
        if (res.hasUpdate) {
          const mb = res.assetSize ? (res.assetSize / 1024 / 1024).toFixed(1) + " MB" : "";
          document.getElementById("selfUpdateTitle").textContent = `发现新版本 v${res.latestVersion}`;
          document.getElementById("selfUpdateDesc").textContent = `${res.assetName || ""}${mb ? " · " + mb : ""}`;
          if (selfUpdateBox) selfUpdateBox.style.display = "block";
          showToast(`发现新版本 v${res.latestVersion}`, "info");
        } else {
          if (selfUpdateBox) selfUpdateBox.style.display = "none";
          showToast(`当前已是最新版本 (v${res.currentVersion})`, "success");
        }
      } catch (err) {
        showToast(err.message || "检查更新失败", "error");
      } finally {
        btnCheckUpdate.disabled = false;
        btnCheckUpdate.innerHTML = `<i class="fa fa-cloud-download"></i> 检查更新`;
      }
    };
  }

  if (btnApplySelfUpdate) {
    btnApplySelfUpdate.onclick = async () => {
      if (!pendingUpdateInfo || !pendingUpdateInfo.hasUpdate) return;
      btnApplySelfUpdate.disabled = true;
      btnApplySelfUpdate.innerHTML = `<i class="fa fa-spinner fa-spin"></i> 更新中...`;
      showToast("正在下载并覆盖安装新版本，请勿关闭页面...", "info");
      try {
        const res = await fetchApi("/self-update/apply", {
          method: "POST",
          body: JSON.stringify({
            assetUrl: pendingUpdateInfo.assetUrl,
            assetName: pendingUpdateInfo.assetName,
            latestVersion: pendingUpdateInfo.latestVersion
          })
        });
        showToast(res.message || "新版本已下发安装，等待服务重启...", "success");
        for (let i = 0; i < 25; i++) {
          await new Promise(r => setTimeout(r, 1200));
          try {
            const st = await fetchApi("/status");
            if (st && st.ready && st.version === pendingUpdateInfo.latestVersion) {
              showToast(`已成功更新到 v${st.version}，即将刷新页面`, "success");
              setTimeout(() => location.reload(), 800);
              return;
            }
          } catch (_) {}
        }
        location.reload();
      } catch (err) {
        showToast(err.message || "自动更新失败", "error");
        btnApplySelfUpdate.disabled = false;
        btnApplySelfUpdate.innerHTML = `<i class="fa fa-arrow-circle-up"></i> 立即更新`;
      }
    };
  }

  // 登录认证与管理密码保存
  async function submitLogin() {
    const pwdInput = document.getElementById("loginPassword");
    const password = pwdInput ? pwdInput.value : "";
    if (!password) return showToast("请输入管理密码", "error");
    const btn = document.getElementById("btnSubmitLogin");
    if (btn) btn.disabled = true;
    try {
      const res = await fetchApi("/login", {
        method: "POST",
        body: JSON.stringify({ password })
      });
      if (res.token) {
        localStorage.setItem("fndesk_token", res.token);
      }
      if (pwdInput) pwdInput.value = "";
      closeModal("loginModal");
      showToast(res.message || "登录成功", "success");
      const logoutBtn = document.getElementById("btnLogout");
      if (logoutBtn) logoutBtn.style.display = "inline-flex";
      loadIcons();
      loadDockerContainers();
    } catch (err) {
      showToast(err.message || "登录失败", "error");
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  const btnSubmitLogin = document.getElementById("btnSubmitLogin");
  if (btnSubmitLogin) btnSubmitLogin.onclick = submitLogin;
  const loginPassword = document.getElementById("loginPassword");
  if (loginPassword) {
    loginPassword.onkeydown = e => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitLogin();
      }
    };
  }

  const btnLogout = document.getElementById("btnLogout");
  if (btnLogout) {
    btnLogout.onclick = () => {
      localStorage.removeItem("fndesk_token");
      showToast("已退出登录", "info");
      showLoginModal();
    };
  }

  const btnSavePassword = document.getElementById("btnSavePassword");
  if (btnSavePassword) {
    btnSavePassword.onclick = async () => {
      const oldPassword = document.getElementById("oldPassword")?.value || "";
      const newPassword = document.getElementById("newPassword")?.value || "";
      const confirmPassword = document.getElementById("confirmPassword")?.value || "";
      if (!newPassword) return showToast("请输入新管理密码", "error");
      if (newPassword !== confirmPassword) return showToast("两次输入的新密码不一致", "error");
      btnSavePassword.disabled = true;
      try {
        await fetchApi("/change-password", {
          method: "POST",
          body: JSON.stringify({ oldPassword, newPassword })
        });
        const loginRes = await fetchApi("/login", {
          method: "POST",
          body: JSON.stringify({ password: newPassword })
        });
        if (loginRes.token) localStorage.setItem("fndesk_token", loginRes.token);
        document.getElementById("passwordForm")?.reset();
        closeModal("settingsModal");
        showToast("管理密码已更新", "success");
        if (btnLogout) btnLogout.style.display = "inline-flex";
      } catch (err) {
        showToast("更新密码失败: " + err.message, "error");
      } finally {
        btnSavePassword.disabled = false;
      }
    };
  }

  // 添加图标
  document.getElementById("btnAddIcon").onclick = openAddIconModal;
  document.getElementById("btnCloseEditModal").onclick = () => closeModal("editModal");
  document.getElementById("btnCancelEdit").onclick = () => closeModal("editModal");
  document.getElementById("btnSaveIcon").onclick = saveIcon;

  // 图标工坊模式切换 (图片 / 文字)
  document.getElementById("tabModeImage").onclick = () => setCropperMode("image");
  document.getElementById("tabModeText").onclick = () => setCropperMode("text");

  // 在线图片 URL 展开与确认加载
  document.getElementById("btnOnlineImage").onclick = () => {
    const bar = document.getElementById("onlineUrlBar");
    if (bar.style.display === "none" || !bar.style.display) {
      bar.style.display = "flex";
      document.getElementById("fieldOnlineImgUrl").focus();
    } else {
      bar.style.display = "none";
    }
  };

  // 独立宽屏 IconStation 图标库弹窗
  let iconStationTimer = null;
  let iconStationSource = "";
  async function loadIconStationList(query) {
    const grid = document.getElementById("iconStationGrid");
    if (!grid) return;
    grid.innerHTML = `<div class="iconstation-empty"><i class="fa fa-spinner fa-spin"></i> 正在加载图标库...</div>`;
    try {
      const url = `/iconstation/search?q=${encodeURIComponent(query || "")}&source=${encodeURIComponent(iconStationSource)}`;
      const res = await fetchApi(url);
      const pill = document.getElementById("iconStationTotalPill");
      if (pill && res.total) {
        pill.textContent = `${res.total.toLocaleString()} 图标`;
      }
      const list = res.icons || [];
      if (list.length === 0) {
        grid.innerHTML = `<div class="iconstation-empty">未找到匹配图标，可换个英文关键词试试</div>`;
        return;
      }
      grid.innerHTML = "";
      list.forEach(item => {
        const el = document.createElement("button");
        el.type = "button";
        el.className = "iconstation-item";
        el.title = `${item.name} (${item.source})`;
        const imgUrl = `/api/iconstation/img?u=${encodeURIComponent(item.url)}`;
        el.innerHTML = `<img src="${imgUrl}" loading="lazy" alt="${escapeHtml(item.name)}"><span>${escapeHtml(item.name)}</span>`;
        el.onclick = async () => {
          closeModal("iconStationModal");
          await handleLoadOnlineUrl(item.url);
        };
        grid.appendChild(el);
      });
    } catch (err) {
      grid.innerHTML = `<div class="iconstation-empty">加载失败: ${escapeHtml(err.message || "网络异常")}</div>`;
    }
  }

  const btnIconStation = document.getElementById("btnIconStation");
  const fieldIconStationQuery = document.getElementById("fieldIconStationQuery");
  if (btnIconStation) {
    btnIconStation.onclick = () => {
      const defaultQ = document.getElementById("fieldTitle")?.value.trim() || "";
      if (fieldIconStationQuery) {
        fieldIconStationQuery.value = defaultQ;
      }
      openModal("iconStationModal");
      setTimeout(() => fieldIconStationQuery?.focus(), 80);
      loadIconStationList(defaultQ);
    };
  }
  const btnCloseIconStation = document.getElementById("btnCloseIconStation");
  if (btnCloseIconStation) {
    btnCloseIconStation.onclick = () => closeModal("iconStationModal");
  }
  const iconStationModalEl = document.getElementById("iconStationModal");
  if (iconStationModalEl) {
    iconStationModalEl.addEventListener("click", e => {
      if (e.target === iconStationModalEl) closeModal("iconStationModal");
    });
  }
  document.querySelectorAll("#iconStationSourceTabs .iconstation-source-btn").forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll("#iconStationSourceTabs .iconstation-source-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      iconStationSource = btn.dataset.source || "";
      loadIconStationList(fieldIconStationQuery?.value.trim() || "");
    };
  });
  if (fieldIconStationQuery) {
    fieldIconStationQuery.oninput = e => {
      clearTimeout(iconStationTimer);
      iconStationTimer = setTimeout(() => {
        loadIconStationList(e.target.value.trim());
      }, 220);
    };
    fieldIconStationQuery.onkeydown = e => {
      if (e.key === "Enter") {
        e.preventDefault();
        clearTimeout(iconStationTimer);
        loadIconStationList(fieldIconStationQuery.value.trim());
      }
    };
  }
  document.getElementById("btnConfirmOnlineUrl").onclick = () => handleLoadOnlineUrl();
  document.getElementById("fieldOnlineImgUrl").onkeydown = e => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleLoadOnlineUrl();
    }
  };

  // 文字图标输入监听（自动实时显示）
  const fieldTextContent = document.getElementById("fieldTextContent");
  if (fieldTextContent) {
    fieldTextContent.oninput = e => {
      state.cropper.text = e.target.value;
      state.cropper.isModified = true;
      renderCropCanvas();
    };
  }

  // 标题输入框实时联动文字图标（若尚未定制文字）
  const fieldTitle = document.getElementById("fieldTitle");
  if (fieldTitle) {
    fieldTitle.addEventListener("input", e => {
      if (state.cropper.mode === "text" && (!state.cropper.text || state.cropper.text === state.lastAutoTitle)) {
        state.cropper.text = e.target.value;
        state.lastAutoTitle = e.target.value;
        if (fieldTextContent) fieldTextContent.value = e.target.value;
        renderCropCanvas();
      }
    });
  }

  // 文字大小滑块调节
  const fieldTextSize = document.getElementById("fieldTextSize");
  if (fieldTextSize) {
    fieldTextSize.oninput = e => {
      const sz = parseInt(e.target.value, 10);
      state.cropper.fontSize = sz;
      const badge = document.getElementById("textSizeBadge");
      if (badge) badge.textContent = `${sz}px`;
      state.cropper.isModified = true;
      renderCropCanvas();
    };
  }

  // 文字预设颜色点击
  document.querySelectorAll(".font-color-dot").forEach(dot => {
    dot.onclick = () => {
      document.querySelectorAll(".font-color-dot").forEach(d => d.classList.remove("active"));
      dot.classList.add("active");
      state.cropper.fontColor = dot.dataset.color;
      state.cropper.isModified = true;
      renderCropCanvas();
    };
  });

  // 自定义文字颜色选择器
  const fieldFontColorCustom = document.getElementById("fieldFontColorCustom");
  if (fieldFontColorCustom) {
    fieldFontColorCustom.oninput = e => {
      document.querySelectorAll(".font-color-dot").forEach(d => d.classList.remove("active"));
      state.cropper.fontColor = e.target.value;
      state.cropper.isModified = true;
      renderCropCanvas();
    };
  }

  // 全局/模态框剪贴板粘贴监听 (支持直接 Ctrl+V 粘贴图片或网络图片链接)
  document.addEventListener("paste", async e => {
    const modal = document.getElementById("editModal");
    if (!modal || !modal.classList.contains("active")) return;

    const target = e.target;
    const isTextInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");

    // 1. 优先检测剪贴板中的图片文件 (截屏、复制的图片等)
    const items = e.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.startsWith("image/")) {
          const file = items[i].getAsFile();
          if (file) {
            const reader = new FileReader();
            reader.onload = ev => {
              setCropperMode("image", false);
              state.cropper.isModified = true;
              state.cropper.isExistingIcon = false;
              state.cropper.hasRawSource = true;
              state.cropper.rawSource = ev.target.result;
              state.cropper.scale = 1.0;
              state.cropper.panX = 0;
              state.cropper.panY = 0;
              state.cropper.rotation = 0;
              loadCropperImage(ev.target.result, false, true);
              showToast("已成功粘贴剪贴板图片！", "success");
            };
            reader.readAsDataURL(file);
            e.preventDefault();
            return;
          }
        }
      }
    }

    // 2. 如果剪贴板是网络图片地址或 data: 链接
    const text = e.clipboardData?.getData("text")?.trim();
    if (text) {
      if (/^https?:\/\/.+\.(png|jpe?g|svg|webp|ico|gif|bmp)(\?.*)?$/i.test(text) ||
          text.startsWith("data:image/") ||
          (/^https?:\/\//i.test(text) && (!isTextInput || target.id === "fieldOnlineImgUrl"))) {
        e.preventDefault();
        const inputEl = document.getElementById("fieldOnlineImgUrl");
        if (inputEl) inputEl.value = text;
        const bar = document.getElementById("onlineUrlBar");
        if (bar) bar.style.display = "flex";
        handleLoadOnlineUrl(text);
      }
    }
  });

  // 图标工坊与 Favicon 抓取
  document.getElementById("btnSniffFavicon").onclick = handleSniffFavicon;
  document.getElementById("dockerSelect").onchange = handleDockerSelect;

  document.getElementById("btnUploadLocal").onclick = () => {
    document.getElementById("localFileInput").click();
  };
  document.getElementById("localFileInput").onchange = e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      setCropperMode("image", false);
      state.cropper.isModified = true;
      state.cropper.isExistingIcon = false;
      state.cropper.hasRawSource = true;
      state.cropper.rawSource = ev.target.result;
      state.cropper.scale = 1.0;
      state.cropper.panX = 0;
      state.cropper.panY = 0;
      state.cropper.rotation = 0;
      loadCropperImage(ev.target.result, false, true);
      showToast("本地图片已加载！", "success");
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  // 搜索与过滤
  document.getElementById("searchInput").oninput = e => {
    state.searchKeyword = e.target.value;
    renderIcons();
  };
  document.querySelectorAll("#filterSegment .segmented-btn").forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll("#filterSegment .segmented-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.activeFilter = btn.dataset.filter;
      renderIcons();
    };
  });

  // 局域网输入框失去焦点时智能自动探测 Favicon
  document.getElementById("fieldLan").addEventListener("blur", () => {
    const val = document.getElementById("fieldLan").value.trim();
    if (val && !state.cropper.image) {
      handleSniffFavicon();
    }
  });

  // 刷新按钮增强
  document.getElementById("btnRefresh").onclick = async () => {
    const icon = document.getElementById("refreshIcon");
    if (icon) icon.classList.add("spin");
    try {
      await Promise.all([
        loadIcons(),
        loadDockerContainers(),
        checkDesktopStatus()
      ]);
      showToast("数据已刷新", "success");
    } catch (e) {
      showToast("刷新数据: " + (e.message || "已同步"), "info");
    } finally {
      if (icon) icon.classList.remove("spin");
    }
  };

  // 挂载全局方法确保 inline onclick 100% 可调用
  window.openIconPreview = openIconPreview;
  window.editIcon = editIcon;
  window.deleteIcon = deleteIcon;
  window.exportIconUpk = exportIconUpk;
  window.installIconUpk = installIconUpk;

  // 初始化画布拖拽平移与滚轮缩放事件
  initCanvasEvents();

  // 支持 URL 参数直达弹窗（便于联动与自动化测试）
  const params = new URLSearchParams(window.location.search);
  if (params.get("modal") === "edit") {
    openAddIconModal();
  }
});
