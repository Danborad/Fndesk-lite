# UGDesk Lite · 绿联 UGOS Pro 版（v1.0.0）

> 专为 **绿联 UGOS Pro**（DXP 系列 NAS）打造的轻量级桌面图标工坊：零依赖 Go 原生静态后端，支持 **一键自动安装极简原生 `.upk`（PC 桌面 + 手机端 App「三方应用」同步显示）**、**Docker `host`/多端口容器深度嗅探** 与 **绿联原生 `.accessctrl` 桌面联动**。

---

## ✨ 核心特性

- **零依赖 Go 原生架构（完美适配绿联沙盒）**
  - 采用纯 Go 标准库静态编译（`CGO_ENABLED=0`），单二进制即可运行在绿联 `TemporaryFileSystem=/:ro` 只读应用沙盒中，不依赖 Node.js 或宿主机动态库。
  - 配有专属黑金高定 `UG` 图标与 Liquid Glass 浅/深双模液态玻璃界面。
- **一键自动安装 / 卸载极简原生 `.upk`（PC 桌面 + 手机端 App 全端显示）**
  - **突破手机端限制**：绿联手机端 App「全部应用 → 三方应用」仅展示通过 `.upk` 注册的应用。`UGDesk Lite` 支持在「设置」中绑定一次绿联管理员账号密码与默认存储卷，即可直接通过绿联官方应用中心通道 **一键打包并自动安装** 任意应用！
  - **超轻量全协议反代壳**：每个生成的原生应用仅 ~2MB，内置基于 Go 标准库的全协议反向代理（`ugdesk-stub`，支持 HTTP/HTTPS/WebSocket、自动剥离 `X-Frame-Options` 与 `SameSite=Strict`、改写 `Origin`/`Referer`），并自动修正该应用专属的 Nginx 代理规则；**无论是局域网还是 5G/外网 UGLink 穿透均可直接打开服务**，无需暴露额外端口；删除图标时同步自动卸载，也可手动导出 `.upk` 文件。
- **Docker 容器深度嗅探（支持 `host` 模式与多端口 Compose）**
  - Go 原生直连 `/run/docker.sock`，自动识别桥接容器、多端口 Compose 项目（提供快捷端口切换芯片）以及 `host` 网络模式容器（如 `Moviepilot`、`qBittorrent`、`Transmission`、`CloudDrive2`、`Lucky`、`Emby`、`Jellyfin` 等）。
- **绿联原生 `.accessctrl` 桌面快捷方式联动（零侵入）**
  - 不修改绿联系统桌面 `index.html`，直接按绿联规范生成原生桌面快捷方式，支持原生拖拽排序、文件夹分组与原生窗口打开；已安装为 `.upk` 的应用会自动去重，不重复显示。

---

## 📦 下载与安装

### 1. 下载安装 `.upk`

从 [GitHub Releases](https://github.com/Danborad/Fndesk-lite/releases/latest) 下载对应架构安装包：
- **x86_64 机型**（如 DXP4800 / DXP6800 等）：`ugdesk_1.0.0.0021_amd64.upk`（内置 `ugcli` 打包器，支持一键生成与自动安装原生 `.upk`）
- **ARM64 机型**：`ugdesk_1.0.0.0021_arm64.upk`（因绿联官方暂未提供 ARM64 版 `ugcli`，ARM64 机型支持原生 `.accessctrl` 桌面快捷方式、Docker 识别与图标工坊，暂不支持本地打包 `.upk`）

在绿联桌面打开 **应用中心 → 手动安装** 上传 `.upk` 并启用即可。

### 2. 一键开启联动、Docker 识别与原生反向代理修正（推荐，免手工 SSH）

1. 确保绿联 **控制面板 → 终端机** 中已开启 **SSH**（默认端口 `22`）。
2. 打开 `UGDesk Lite` → 点击右上角 **设置**。
3. 在 **绿联应用中心联动** 中填写绿联管理员账号、密码与默认安装存储卷（如 `/volume1`），点击 **保存并验证连接**。
4. 后台会自动检测沙盒权限：若尚未放行，将**自动通过本机 SSH 写入 `systemd drop-in` 并平滑重启**（约 2 秒完成），一并解锁 **Docker 容器识别**、**原生 `.accessctrl` 桌面快捷方式同步** 与 **原生应用 Nginx 反代自动修正**，无需手动输命令行。

> 若未开启系统 SSH，也可手动在 NAS 终端执行一次性配置：

```bash
sudo mkdir -p /etc/systemd/system/com.danborad.ugdesk.service.d
sudo tee /etc/systemd/system/com.danborad.ugdesk.service.d/docker.conf >/dev/null <<'EOF'
[Service]
User=root
Group=root
SupplementaryGroups=docker
BindPaths=-/run/docker.sock
BindPaths=-/ugreen/.config/.nas
BindPaths=-/ugreen/static/shortcut
BindPaths=-/etc/nginx/server.d
BindPaths=-/run/nginx.pid
EOF
sudo systemctl daemon-reload
sudo systemctl restart com.danborad.ugdesk
```

> 若仅使用「设置绿联管理员账号 → 一键安装极简原生 `.upk`」和手动添加图标，无需上述 drop-in 也可直接使用；开启 drop-in 后将同时解锁 Docker 容器导入与原生快捷方式联动。

### 3. 开启一键自动安装到手机端 App

1. 打开 `UGDesk Lite` → 点击右上角 **设置**。
2. 在 **绿联应用中心联动** 中填写绿联管理员账号、密码与默认安装存储卷（如 `/volume1`），点击 **保存并验证连接**。
3. 之后点击任意图标卡片上的 **手机图标按钮**（或在添加/编辑弹窗底部勾选「保存后自动安装为绿联原生应用」），即可全自动打包并安装到绿联应用中心，PC 桌面与手机端 App「三方应用」同步可见。

---

## 🛠️ 从源码构建双架构 `.upk`

```bash
cd ugdesk
UPK_BUILD_NUM=21 ./build-upk.sh
```

脚本会自动下载绿联官方 `ugcli`（缓存至 `/tmp/ugcli-cache/ugcli`）、交叉编译 `ugdesk` 与 `ugdesk-stub`（`amd64` & `arm64`），并输出标准 `.upk` 安装包至 `ugdesk/build_dir/pkgs/upk/`。
