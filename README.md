<div align="center">

<img src="https://raw.githubusercontent.com/DGZSbot/ai-icon/refs/heads/main/WorkBuddy.png" alt="WorkBuddy2API" width="110">

# WorkBuddy2API · OpenWrt 插件

**把 [WorkBuddy2API 网关](https://github.com/misakano7545/workbuddy2api-panel) 装进 OpenWrt 25.12 路由器，用 LuCI 面板管理账号池、积分与定时任务。**

<a href="https://github.com/misakano7545/workbuddy2api-panel"><img src="https://img.shields.io/badge/上游-misakano7545%2Fworkbuddy2api--panel-181717?style=for-the-badge&logo=github&logoColor=white" alt="上游 GitHub"></a>
<a href="https://github.com/instant-R1chard/wbapi_panel_openwrt"><img src="https://img.shields.io/badge/本仓库-instant--R1chard%2Fwbapi--panel--openwrt-181717?style=for-the-badge&logo=github&logoColor=white" alt="本仓库 GitHub"></a>

![OpenWrt](https://img.shields.io/badge/OpenWrt-25.12-00B5E2?style=flat-square&logo=openwrt)
![Package](https://img.shields.io/badge/Package-apk%20%7C%20noarch-green?style=flat-square)
![LuCI](https://img.shields.io/badge/LuCI-ucode%20%2B%20JS-009485?style=flat-square)
![Arch](https://img.shields.io/badge/Arch-x86__64%20%7C%20arm64-orange?style=flat-square)

</div>

---

## 这是什么

上游 [WorkBuddy2API](https://github.com/misakano7545/workbuddy2api-panel) 是一个把腾讯 CodeBuddy 账号包装成 OpenAI 兼容 API 的网关。本仓库把它做成 **OpenWrt 25.12（apk 包管理系统）的原生插件**：

- 网关本体（上游预编译静态二进制）以 `wb2api` 包安装
- `luci-app-wb2api` 提供 LuCI 网页面板（服务状态 / 积分概览 / 运行日志）
- 一键安装脚本 + CA 证书随包，离线可装
- GitHub Actions 用 alpine 的 `apk mkpkg` 直接打包 apk（约 35 秒），x86_64 / aarch64_cortex-a53 双架构

> 本仓库不修改上游网关代码，只做 OpenWrt 打包与 LuCI 集成。网关的功能、鉴权、任务调度均由上游实现，详见 [上游 README](https://github.com/misakano7545/workbuddy2api-panel#readme)。

## 特性

| 特性 | 说明 |
|---|---|
| 📦 **原生 apk 包** | OpenWrt 25.12 `apk` 包，不是旧版 `.ipk` / `opkg` |
| 🎛️ **三标签页 LuCI 面板** | 服务状态（双态启停 + 设置）、积分概览（账号池 + CN/Global 积分）、运行日志 |
| ⏰ **定时任务可视化** | 自动签到、猫猫旅行、Token 保活、活跃上报四类排程，对齐上游面板布局 |
| 🔔 **Webhook 桥接** | 内置轻量 Go 转发器，把网关通用 JSON 转成 wxpusher（也支持原样透传），可勾选推送签到/旅行/保活/上报 |
| 🔑 **网关鉴权** | 沿用上游 Bearer API Key（常量时间比较），面板不存明文口令到浏览器 |
| 🚀 **不默认启动** | 安装后服务默认停止，按需在面板开启；开机自启走 procd 标准 `enable/disable` |
| 🧩 **纯静态二进制** | 网关与桥接器均为 Go 静态链接，不依赖 musl 之外的运行库 |

## 目录结构

```
.
├── .github/workflows/build.yml       # CI：下载上游二进制 + Go 交叉编译 + apk mkpkg 打包
├── bridge/                           # webhook 桥接器（Go 源码，纯标准库）
│   ├── main.go
│   └── go.mod
├── luci-app-wb2api/                  # LuCI 插件（25.12 原生栈）
│   └── root/
│       ├── usr/libexec/rpcd/luci.wb2api          # rpcd ucode 后端
│       ├── usr/share/luci/menu.d/...             # 菜单声明
│       ├── usr/share/rpcd/acl.d/...              # RPC 权限
│       └── www/luci-static/resources/view/wb2api/dashboard.js  # 前端视图
├── wb2api-openwrt/                   # 网关 apk（package.mk）
│   └── files/
│       ├── etc/init.d/{wb2api,wb2api-bridge}
│       ├── etc/config/{wb2api,wb2api-bridge}
│       └── usr/share/wb2api/config.example.json
├── scripts/build-apk.sh              # apk 打包脚本（alpine 容器 + apk mkpkg）
├── install.sh                        # 一键安装脚本（相对路径）
└── README.md
```

## 安装

### 产物

每次 CI 成功构建后，Release / Actions 产物里有两个压缩包，按路由器架构选一个：

- `wb2api-openwrt-25.12-x86_64`
- `wb2api-openwrt-25.12-aarch64_cortex-a53`

解压后目录内为：

| 文件 | 说明 |
|---|---|
| `wb2api-1.0.0-r1.apk` | 网关本体 + webhook 桥接器（约 8 MB） |
| `luci-app-wb2api-1.0.0-r2.apk` | LuCI 面板 |
| `ca-certificates-*.apk` / `ca-bundle-*.apk` | CA 证书（离线回退用） |
| `install.sh` | 一键安装脚本 |
| `sha256sums.txt` | 校验清单 |

### 一键安装（推荐）

把整个目录上传到路由器（如 `/tmp/wb2api`），然后：

```sh
cd /tmp/wb2api
sh install.sh
```

脚本行为：
1. CA 证书：**优先从 OpenWrt 软件源安装** `ca-certificates`；软件源不可用时回退安装随包 CA
2. 安装 `wb2api` 与 `luci-app-wb2api`
3. 全程使用**相对路径**，不依赖固定目录

> 自建包未签名，必须用 `--allow-untrusted`（脚本已处理）。
> 升级时请先卸载旧包再装新包，避免残留旧版文件：
> `apk del luci-app-wb2api wb2api`

### 面板配置

安装后服务**默认不启动**。登录 LuCI → **服务 → WB2API 网关**：

- **服务状态**：看运行状态 / 监听地址 / 账号池；一个按钮双态启停；点「访问 Web 面板」打开上游网关面板
- **设置**（折叠区）：
  - 开机自启开关
  - 监听地址与端口
  - 定时任务：自动签到 / 猫猫旅行 / Token 保活 / 活跃上报（含保活临期窗口、国际版网页会话腿）
  - Webhook 桥接：类型（wxpusher / 原样透传）、appToken、UID / 主题 ID、内容类型、推送类型复选

首次添加账号请在**网关自带的 Web 面板**里完成（本插件不提供添加账号入口）。

### Webhook 桥接说明

上游网关的告警 webhook 发的是**通用 JSON**（`event` / `message` / `snapshot`），与 wxpusher、企业微信、飞书的原生格式都不同。本插件内置 Go 桥接器解决这个问题：

```
网关 alerting.webhook_url → http://127.0.0.1:7891/bridge → 桥接器转成 wxpusher 格式 → wxpusher API
```

- 保存桥接配置时，插件会自动把网关的 `alerting.webhook_url` 指向本机桥接器
- 可勾选只推送 **签到 / 旅行 / 保活 / 上报** 四类任务通知；健康告警始终推送
- 桥接器默认不启动，填好 appToken / UID 后点「启动桥接器」

## 构建

CI 流程（`.github/workflows/build.yml`）：

1. **取上游二进制**：从上游 Release 下载预编译包，校验 sha256 + ELF 架构 + 静态链接（~1 秒）
2. **编译桥接器**：`setup-go` + `CGO_ENABLED=0 GOOS=linux GOARCH=<arch> go build`（~8 秒）
3. **打包**：`scripts/build-apk.sh` 用 alpine edge 容器的 `apk mkpkg` 生成 apk v3 包（~25 秒）
4. **CA 包**：从 OpenWrt 官方源下载 noarch 的 ca-certificates / ca-bundle
5. **收集产物**：4 个 apk + 安装脚本 + 校验清单

总计约 **35 秒**（旧 SDK 容器路径需 4-6 分钟，慢在 `feeds update -a` 与依赖闭包编译）。已通过 `apk adbdump` 对比验证：快速路径产物与 OpenWrt SDK 产物在元数据与文件树上完全等价。

本地复现需 `docker`（用于 alpine 容器的 apk mkpkg）。

## 安全建议

若通过 **Cloudflare Tunnel（cloudflared）** 把网关映射到公网域名：

- Cloudflare 已终止 TLS，Bearer token 在公网加密传输；但仍建议叠加 **Cloudflare Access**（邮箱 / PIN 二次验证）
- 网关的 `api_key` 必须是高熵随机串（32 字节以上），**绝不能留空**——上游鉴权逻辑中 `api_key` 为空即全放行
- 定期轮换 `api_key`；网关鉴权无速率限制与失败锁定，靠前置层补
- 桥接器只监听 `127.0.0.1`，不暴露到公网

> 合规：上游项目是非官方网关，请仅用于本人授权账号与私有环境；因非官方客户端导致的账号风控由使用者自行承担。

## 致谢

- [misakano7545/workbuddy2api-panel](https://github.com/misakano7545/workbuddy2api-panel) — 网关本体，本插件的上游
- [OpenWrt](https://openwrt.org/) / [LuCI](https://github.com/openwrt/luci) — 25.12 原生 apk + ucode/JS 栈
- [apk-tools](https://gitlab.alpinelinux.org/alpine/apk-tools) — apk v3 打包工具（alpine edge 自带）
- [WxPusher](https://wxpusher.zjiecode.com/) — 推送通道

## License

跟随上游项目。本仓库仅做打包与集成，不改动上游网关代码。
