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
if ls wb2api-*.apk >/dev/null 2>&1; then
	log "安装网关本体 ..."
	apk add --allow-untrusted ./wb2api-*.apk
else
	log "错误：未找到 wb2api-*.apk" >&2
	exit 1
fi

# ---------- 3. LuCI 插件 ----------
if ls luci-app-wb2api-*.apk >/dev/null 2>&1; then
	log "安装 LuCI 插件 ..."
	apk add --allow-untrusted ./luci-app-wb2api-*.apk
else
	log "错误：未找到 luci-app-wb2api-*.apk" >&2
	exit 1
fi

# ---------- 4. 重载 rpcd ACL ----------
# rpcd 启动时缓存 acl.d/*.json；安装/升级 luci 包新增的 ACL 方法
# （如 update_download）不会自动生效，必须重启 rpcd，否则面板调用报 Access denied。
if [ -x /etc/init.d/rpcd ]; then
	log "重启 rpcd 以加载新的 ACL ..."
	/etc/init.d/rpcd restart >/dev/null 2>&1 || true
fi

log "完成。Web 面板: http://<路由器地址>:7863/panel/"
log "如需开机自启: /etc/init.d/wb2api enable && /etc/init.d/wb2api start"
