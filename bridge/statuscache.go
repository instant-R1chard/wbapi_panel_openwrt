// statuscache.go — 把对网关的 I/O 从单线程 rpcd 移到常驻 bridge 进程。
//
// OpenWrt 的 rpcd 是单线程 ubus 服务：Luci 插件里任何 popen("curl ...") 都会
// 阻塞整个 rpcd，网关繁忙时（外部在调 WorkBuddy API）就会拖垮所有 ubus 调用，
// 内核甚至打出 hung-task 快照。
//
// 正解是职责分离：由常驻的 bridge 进程（procd 管理、本来就在轮询网关日志）
// 定期抓取网关 /panel/api/overview，原子写入本地缓存文件；rpcd 插件只读这个
// 本地文件（微秒级、零网络 I/O），永不阻塞。
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"
)

const (
	statusCachePath    = "/tmp/wb2api-status.json"
	statusPollInterval = 5 * time.Second
	statusFetchTimeout = 3 * time.Second
)

var statusClient = &http.Client{Timeout: statusFetchTimeout}

// statusCache 落盘结构：带时间戳，便于面板显示数据新鲜度和判定网关繁忙。
type statusCache struct {
	TS      int64           `json:"ts"`      // Unix 秒
	Stale   bool            `json:"stale"`   // 抓取失败时为 true，保留上次数据
	Overview json.RawMessage `json:"overview"` // 网关 /panel/api/overview 原始响应
	Error   string          `json:"error,omitempty"`
}

func statusCacheLoop() {
	// 启动即抓一次，之后定时刷新
	refreshStatusCache()
	t := time.NewTicker(statusPollInterval)
	defer t.Stop()
	for range t.C {
		refreshStatusCache()
	}
}

// staleMark 写失败标记，但复用上一次成功的 Overview，避免面板数据闪空。
func staleMark(now int64, errMsg string) {
	last, e := readStatusCache()
	ov := json.RawMessage(nil)
	if e == nil && !last.Stale && len(last.Overview) > 0 {
		ov = last.Overview
	}
	writeStatusCache(statusCache{TS: now, Stale: true, Overview: ov, Error: errMsg})
}

func refreshStatusCache() {
	now := time.Now().Unix()
	g, err := gatewayCfgLocal()
	if err != nil {
		staleMark(now, "读取网关配置失败")
		return
	}
	base, key := gatewayBase(g)
	req, err := http.NewRequest(http.MethodGet, base+"/panel/api/overview", nil)
	if err != nil {
		staleMark(now, err.Error())
		return
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := statusClient.Do(req)
	if err != nil {
		// 网关繁忙：保留上次成功的数据，只标记 stale，不让面板数据闪空
		staleMark(now, "网关繁忙")
		return
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil || resp.StatusCode < 200 || resp.StatusCode > 299 {
		staleMark(now, fmt.Sprintf("网关 HTTP %d", resp.StatusCode))
		return
	}
	// 校验是合法 JSON 对象再落盘
	var probe map[string]any
	if json.Unmarshal(body, &probe) != nil {
		staleMark(now, "网关响应非 JSON")
		return
	}
	writeStatusCache(statusCache{TS: now, Stale: false, Overview: body})
}

// writeStatusCache 原子写：先写同目录临时文件再 rename，避免 rpcd 读到半截 JSON。
func writeStatusCache(sc statusCache) {
	data, err := json.Marshal(sc)
	if err != nil {
		return
	}
	tmp := statusCachePath + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return
	}
	_ = os.Rename(tmp, statusCachePath)
}

// readStatusCache 供其他 Go 代码复用（当前 rpcd 用 ucode 直接读文件，这里保留备用）。
func readStatusCache() (statusCache, error) {
	var sc statusCache
	raw, err := os.ReadFile(statusCachePath)
	if err != nil {
		return sc, err
	}
	if err := json.Unmarshal(raw, &sc); err != nil {
		return sc, err
	}
	return sc, nil
}

