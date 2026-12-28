#!/bin/sh
# WorkBuddy2API OpenWrt 一键安装脚本（OpenWrt 25.12+，apk 包管理器）
#
# 用法：把本脚本与 apk 文件放在同一目录，然后：
#   cd <该目录> && sh install.sh
# 全程使用相对路径，不依赖任何固定目录。
#
# 处理顺序：
#   1. CA 证书：优先从 OpenWrt 软件源安装；软件源未提供时用目录内随附的 ca apk
#   2. 网关本体 wb2api
#   3. LuCI 插件 luci-app-wb2api

set -eu

# 切到脚本所在目录，后续全部用相对路径
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

log() { printf '[wb2api-install] %s\n' "$*"; }

# ---------- 1. CA 证书 ----------
if apk info -e ca-certificates >/dev/null 2>&1; then
	log "ca-certificates 已安装，跳过"
else
	log "尝试从 OpenWrt 软件源安装 ca-certificates ..."
	if apk add --no-cache ca-certificates >/dev/null 2>&1 \
		&& apk info -e ca-certificates >/dev/null 2>&1; then
		log "已从软件源安装 ca-certificates"
	else
		log "软件源未提供 ca-certificates，改用随包 CA"
		installed_ca=0
		for f in ca-certificates-*.apk ca-bundle-*.apk; do
			if [ -f "$f" ]; then
				log "安装随包: $f"
				apk add --allow-untrusted "$f"
				installed_ca=1
			fi
		done
		if [ "$installed_ca" -eq 0 ]; then
			log "警告：未找到随包 CA，HTTPS 上游校验可能失败"
		fi
	fi
fi

# ---------- 2. 网关本体 ----------
# 关键：apk 包版本固定为 1.0.0-r1，新旧包同版本，apk add 会提示 "already installed"
# 直接跳过、不覆盖二进制 → 装了新包却还是旧网关。必须先卸载旧包再装。
if ls wb2api-*.apk >/dev/null 2>&1; then
	# 备份用户配置（apk del 可能清掉 /etc/config 与 /etc/wb2api，装完要还原）
	BK=$(mktemp -d /tmp/wb2api-cfg.XXXXXX)
	mkdir -p "$BK/etc/wb2api" "$BK/etc/config"
	[ -d /etc/wb2api ] && cp -a /etc/wb2api/. "$BK/etc/wb2api/" 2>/dev/null || true
	[ -f /etc/config/wb2api ] && cp -a /etc/config/wb2api "$BK/etc/config/" 2>/dev/null || true
	[ -f /etc/config/wb2api-bridge ] && cp -a /etc/config/wb2api-bridge "$BK/etc/config/" 2>/dev/null || true
	log "卸载旧版网关（避免同版本 apk 跳过覆盖）..."
	apk del wb2api >/dev/null 2>&1 || true
	log "安装网关本体 ..."
	apk add --allow-untrusted ./wb2api-*.apk
	# 还原配置
	mkdir -p /etc/wb2api /etc/config
	[ -d "$BK/etc/wb2api" ] && cp -a "$BK/etc/wb2api/." /etc/wb2api/ 2>/dev/null || true
	[ -f "$BK/etc/config/wb2api" ] && cp -a "$BK/etc/config/wb2api" /etc/config/wb2api 2>/dev/null || true
	[ -f "$BK/etc/config/wb2api-bridge" ] && cp -a "$BK/etc/config/wb2api-bridge" /etc/config/wb2api-bridge 2>/dev/null || true
	rm -rf "$BK"
	# 内存保护：UCI 驱动，更新后自动保留；已有自定义值则不覆盖
	if [ -f /etc/config/wb2api ] && ! uci -q get wb2api.main.gomemlimit >/dev/null 2>&1; then
		uci set wb2api.main.gomemlimit='64MiB'
		uci commit wb2api
	fi
else
	log "错误：未找到 wb2api-*.apk" >&2
	exit 1
fi

# ---------- 3. LuCI 插件 ----------
if ls luci-app-wb2api-*.apk >/dev/null 2>&1; then
	log "卸载旧版 LuCI 插件（避免同版本 apk 跳过覆盖）..."
	apk del luci-app-wb2api >/dev/null 2>&1 || true
	log "安装 LuCI 插件 ..."
	apk add --allow-untrusted ./luci-app-wb2api-*.apk
else
	log "错误：未找到 luci-app-wb2api-*.apk" >&2
	exit 1
fi

# ---------- 4. 重启服务 ----------
# 二进制被覆盖后，运行中的进程仍是旧代码，必须重启网关与桥接器。
if [ -x /etc/init.d/wb2api ]; then
	log "重启网关以加载新二进制 ..."
	/etc/init.d/wb2api restart >/dev/null 2>&1 || true
fi
if [ -x /etc/init.d/wb2api-bridge ]; then
	log "重启桥接器以加载新二进制 ..."
	/etc/init.d/wb2api-bridge restart >/dev/null 2>&1 || true
fi
# rpcd 启动时缓存 acl.d/*.json；新增的 ACL 方法（如 update_download）
# 不重启 rpcd 会报 Access denied。
# 注意：从 LuCI 在线更新时本脚本由 rpcd 自己执行，同步重启 rpcd 会杀掉当前
# RPC 请求，浏览器端报 "XHR request timed out"（实际包已装好）。改为后台延迟
# 重启，并把标准输入输出全部重定向，避免 rpcd 等待子进程而阻塞响应。
if [ -x /etc/init.d/rpcd ]; then
	log "rpcd 将在 2 秒后重启以加载新的 ACL ..."
	( sleep 2; /etc/init.d/rpcd restart >/dev/null 2>&1 || true ) </dev/null >/dev/null 2>&1 &
fi

log "GOMEMLIMIT: $(uci -q get wb2api.main.gomemlimit 2>/dev/null || echo 64MiB)"
log "完成。Web 面板: http://<路由器地址>:7863/panel/"
log "如需开机自启: /etc/init.d/wb2api enable && /etc/init.d/wb2api start"
