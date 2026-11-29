# Fndesk Lite & UGDesk Lite · 飞牛 / 绿联桌面图标工坊

<div align="center">

**极简 · 纯净 · 开源 —— 专注 NAS 桌面图标与原生应用入口管理**

为 **[飞牛 fnOS](https://www.fnnas.com/)** 与 **[绿联 UGOS Pro](https://www.ugnas.com/)** 分别打造的轻量级桌面图标与原生应用管理套件。

![fnOS version](https://img.shields.io/badge/fnOS-v2.5.6-3b82f6?style=flat-square)
![UGOS Pro version](https://img.shields.io/badge/UGOS_Pro-v1.0.0-10b981?style=flat-square)
![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square)

**[📘 飞牛 fnOS 版详细文档](./docs/FNOS.md)** &nbsp;|&nbsp; **[📗 绿联 UGOS Pro 版详细文档](./docs/UGOS.md)** &nbsp;|&nbsp; **[⬇️ 下载最新版安装包](https://github.com/Danborad/Fndesk-lite/releases/latest)**

</div>

---

## 🔀 双平台版本对比

| 特性 | 飞牛 fnOS 版（`Fndesk Lite`） | 绿联 UGOS Pro 版（`UGDesk Lite`） |
| --- | --- | --- |
| **当前版本** | `v2.5.6` | `v1.0.0`（Build `0012`） |
| **安装包格式** | `fndesk.fpk` | `ugdesk_1.0.0.0012_amd64.upk` / `arm64.upk` |
| **后端技术栈** | 纯开源 Node.js（零闭源二进制） | 零依赖 Go 原生静态二进制（`CGO_ENABLED=0`） |
| **UI 风格** | Liquid Glass 浅/深双模 + 手机端适配 | Liquid Glass 浅/深双模 + 手机端适配 |
| **品牌图标** | 黑金高定 `FN` | 黑金高定 `UG` |
| **原生应用生成** | 一键生成飞牛原生应用，支持应用中心卸载 | 一键打包并自动安装极简原生 `.upk`（Go 全协议反代，支持手机 App「三方应用」与 UGLink 穿透） |
| **Docker 导入** | 自动嗅探运行中容器与映射端口 | Go 直连 Docker Socket，支持 `host` 模式与多端口 Compose 快捷切换芯片 |
| **桌面联动** | 支持桌面快捷方式 & 原生应用 | 原生 `.accessctrl` 快捷方式同步 + 原生应用自动去重 |
| **详细介绍** | [查看飞牛版文档 →](./docs/FNOS.md) | [查看绿联版文档 →](./docs/UGOS.md) |

---

## 一、飞牛 fnOS 版（Fndesk Lite v2.5.6）

专为飞牛 fnOS 打造的纯开源桌面图标工坊，默认监听 `9990` 端口。

- **Liquid Glass 双模界面**：浅色 / 深色磨砂玻璃主题切换、3 栏统计对齐、手机端全适配。
- **专业级图标工坊**：苹果级 Squircle 平滑圆角、上传图片自动缩放适配、本地/网络/剪贴板 `Ctrl+V`/Favicon 自动嗅探、文字图标与无损二次编辑。
- **飞牛原生应用 & 桌面快捷方式**：一键生成独立飞牛原生应用（Web、手机 App、FN Connect 均可显示），支持在应用中心一键卸载；自动备份出厂 `index.html` 支持无痕还原。
- **安全加固**：HMAC Token 鉴权、路径穿越/XSS/SQL/CGI 安全防护。

### 界面预览

![管理面板 · 浅色主题](docs/screenshots/home-light.png)
![添加图标 · 图标工坊](docs/screenshots/add-icon-light.png)

> 完整安装、构建与使用说明请查看 👉 **[飞牛 fnOS 版详细文档](./docs/FNOS.md)**。

---

## 二、绿联 UGOS Pro 版（UGDesk Lite v1.0.0）

专为绿联 UGOS Pro 打造的零依赖 Go 原生版桌面图标工坊，完整适配绿联只读应用沙盒与官方应用中心规范。

- **一键自动安装极简原生 `.upk`（突破手机 App 限制，支持 UGLink 穿透）**：
  - 在「设置」中配置一次绿联管理员账号与默认存储卷，即可直接走绿联官方应用中心通道一键打包并安装任意应用为极简 `.upk`（内置 Go 标准库全协议反向代理并自动修正专属 Nginx 反代规则），在 **PC 桌面与绿联手机端 App「三方应用」** 同步显示，**局域网与 5G/外网 UGLink 均可直接访问**；删除图标时同步自动卸载。
  - 也支持手动导出 `.upk` 文件或零侵入同步绿联原生 `.accessctrl` 桌面快捷方式（自动去重，不修改系统网页）。
- **Docker 深度嗅探**：Go 原生直连 `/run/docker.sock`，精准识别 `host` 网络模式（`Moviepilot`、`qBittorrent`、`Transmission`、`CloudDrive2`、`Lucky` 等）及多端口 Compose 容器（支持界面芯片一键切换端口）。
- **标准双架构打包**：支持 `amd64` 与 `arm64`，提供一键构建脚本 `./ugdesk/build-upk.sh`。

> 完整安装、Docker 放行配置与构建说明请查看 👉 **[绿联 UGOS Pro 版详细文档](./docs/UGOS.md)**。

---

## 🙏 致敬原项目

Fndesk Lite 的想法与起点，来自飞牛社区里那个令人惊艳的项目：

> **[IMGZCQ/Fndesk](https://github.com/IMGZCQ/Fndesk)** —— *飞牛桌面百宝箱 · 桌面图标管理工具 · 飞牛补全计划*

再次感谢 **IMGZCQ** 与所有为 NAS 开源生态付出心血的开发者 🙌

---

## 📦 下载安装包

- **[⬇️ 前往 Releases 下载最新版（含飞牛 `.fpk` 与绿联 `amd64`/`arm64` `.upk`）](https://github.com/Danborad/Fndesk-lite/releases/latest)**
- 仓库根目录也保留了最新飞牛套件 [`fndesk.fpk`](./fndesk.fpk)。

---

## 📁 项目结构

```text
.
├── docs/
│   ├── FNOS.md              # 飞牛 fnOS 版详细介绍
│   ├── UGOS.md              # 绿联 UGOS Pro 版详细介绍
│   └── screenshots/         # 界面预览截图
├── app/                     # 飞牛版 Node.js 后端与前端源码
├── cmd/ config/ wizard/     # 飞牛版套件打包与生命周期脚本
├── build-fpk.sh             # 飞牛版 .fpk 一键构建脚本
├── fndesk.fpk               # 最新飞牛版安装包
└── ugdesk/                  # 绿联 UGOS Pro 版独立工程
    ├── cmd/
    │   ├── ugdesk/          # 零依赖 Go 原生后端（含应用中心联动与原生同步）
    │   └── ugdesk-stub/     # 极简原生 .upk 休眠守护壳
    ├── rootfs_common/       # 绿联版前端界面与黑金 UG 图标
    ├── project.yaml         # 绿联 ugcli 标准工程配置
    └── build-upk.sh         # 绿联双架构 .upk 一键构建脚本
```

---

## 📄 开源许可证

本项目基于 [MIT 许可证](LICENSE) 开源，欢迎 Fork、提交 PR 或 Issue。
