# Fndesk Lite · 飞牛 fnOS 版（v2.5.6）

> 专为 [飞牛 fnOS](https://www.fnnas.com/) 打造的纯开源、零闭源二进制桌面图标与原生应用工坊。

---

## ✨ 版本亮点（v2.5.6）

- **Liquid Glass 液态磨砂玻璃双模 UI**：支持浅色 / 深色主题自动记忆与毫秒级切换，3 栏统计与 3 列图标卡片对齐，全面适配手机端浏览器。
- **黑金高定 `FN` 品牌图标**：4x 超采样渲染与版本化图标路径，清晰锐利。
- **飞牛原生应用生成（Native App）**：一键生成独立飞牛原生应用，Web 桌面、飞牛手机 App、FN Connect 远程访问均可原生显示，支持在飞牛应用中心一键干净卸载。
- **专业级图标工坊（Icon Studio）**：
  - 苹果级 Squircle 连续曲率超椭圆圆角算法。
  - 上传图片自动缩放适配画布尺寸，支持滚轮 / 按钮自由缩放（10% ~ 2000%）、旋转与拖拽。
  - 支持本地上传（含 SVG 矢量图）、在线链接、`Ctrl+V` 剪贴板粘贴、网站 Favicon / Apple Touch Icon 自动嗅探与文字图标。
- **Docker 容器一键导入**：自动读取本机运行中的 Docker 容器名称与映射端口。
- **安全与稳定性加固**：
  - HMAC Token 登录鉴权、路径穿越防护、XSS 防护、SQL 参数化与 CGI 命令安全加固。
  - 自动备份原厂 `/usr/trim/www/index.html`，支持一键无痕还原出厂桌面。

---

## 📦 下载与安装

### 方式一：应用中心手动安装（推荐）

1. 从 [GitHub Releases](https://github.com/Danborad/Fndesk-lite/releases/latest) 或仓库根目录下载 [`fndesk.fpk`](../fndesk.fpk)。
2. 打开 **飞牛应用中心 → 左下角「手动安装」**，选择 `fndesk.fpk`，按向导完成安装（默认端口 `9990`）。

### 方式二：从源码打包或本地开发安装

```bash
# 打包 fndesk.fpk
./build-fpk.sh

# 本地直接安装（需传入端口变量）
appcenter-cli install-local -e /tmp/fndesk-install.env
```

---

## 🖥️ 访问与数据路径

- **访问地址**：`http://<你的飞牛 NAS IP>:9990/` 或直接点击飞牛桌面 **Fndesk Lite** 图标。
- **数据存储路径**：`@appshare/fndesk/deskdata/data.json`（图标配置）、`pw.json`（管理密码哈希），升级或重装均可保留数据。
- **忘记密码**：删除 `@appshare/fndesk/deskdata/pw.json` 后重启套件即可重新初始化。
