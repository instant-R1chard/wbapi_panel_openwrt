// wb2api-webhook-bridge: 轻量 webhook 格式转换转发器
//
// 网关发出的是通用 JSON Payload（event/message/snapshot），而 wxpusher、
// 企业微信、飞书等各有自己的格式。本转发器监听本机 HTTP 端口，接收网关
// webhook，按配置转换成目标平台格式后 POST 出去。
//
// 配置文件：/etc/wb2api/bridge.json
//   {
//     "listen": "127.0.0.1:7891",
//     "type": "wxpusher",              // wxpusher | raw
//     "app_token": "AT_xxx",           // wxpusher appToken
//     "uids": ["UID_xxx"],             // wxpusher 用户 UID 列表
//     "topic_ids": [],                 // 可选：主题 ID 列表
//     "content_type": 2,               // 1=文字 2=HTML 3=Markdown
//     "target_url": ""                 // raw 模式的目标 URL
//   }
//
// 网关侧把 alerting.webhook_url 设为 http://127.0.0.1:7891/bridge
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const defaultConfigPath = "/etc/wb2api/bridge.json"

type Config struct {
	Listen      string `json:"listen"`
	Type        string `json:"type"`
	AppToken    string `json:"app_token"`
	UIDs        []string `json:"uids"`
	TopicIDs    []int64 `json:"topic_ids"`
	ContentType int    `json:"content_type"`
	TargetURL   string `json:"target_url"`
	NotifyTypes []string `json:"notify_types"` // 要推送的任务类型：checkin/travel/keepalive/activity；空=全部
}

type Payload struct {
	Version   int    `json:"version"`
	Event     string `json:"event"`
	Service   string `json:"service"`
	Rule      string `json:"rule"`
	Severity  string `json:"severity"`
	Realm     string `json:"realm"`
	Value     float64 `json:"value"`
	Threshold float64 `json:"threshold"`
	Message   string `json:"message"`
	Since     string `json:"since"`
	FiredAt   string `json:"fired_at"`
	Snapshot  json.RawMessage `json:"snapshot"`
}

var (
	cfgMu     sync.Mutex
	cfg       Config
	cfgPath   string
	httpClient = &http.Client{Timeout: 15 * time.Second}
)

func loadConfig() (Config, error) {
	cfgMu.Lock()
	defer cfgMu.Unlock()
	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		return cfg, err
	}
	var c Config
	if err := json.Unmarshal(raw, &c); err != nil {
		return cfg, err
	}
	if c.Listen == "" {
		c.Listen = "127.0.0.1:7891"
	}
	if c.ContentType == 0 {
		c.ContentType = 2
	}
	cfg = c
	return c, nil
}

func wxpusherContent(p Payload) string {
	color := "#24292f"
	switch p.Severity {
	case "critical":
		color = "#d73a49"
	case "warning":
		color = "#d29922"
	case "info":
		color = "#0969da"
	}
	title := "WB2API 通知"
	switch p.Event {
	case "alert":
		title = "WB2API 告警"
	case "resolve":
		title = "WB2API 恢复"
	case "notify":
		title = "WB2API 状态"
	}
	var b strings.Builder
	b.WriteString("<h3 style=\"color:" + color + "\">" + html.EscapeString(title) + "</h3>")
	// 人话化 message：技术计数串（auth-audit: xxx=0 ...）转成可读摘要
	if p.Message != "" {
		b.WriteString("<p>" + html.EscapeString(humanizeNotifyMessage(p.Message)) + "</p>")
	}
	// 把规则 ID、区域等英文术语翻译成中文说明
	if p.Rule != "" {
		b.WriteString("<p style=\"color:#57606a\">类型：" + html.EscapeString(humanizeRule(p.Rule)) + "</p>")
	}
	if p.Realm != "" {
		realm := p.Realm
		if realm == "cn" {
			realm = "国内版"
		} else if realm == "global" {
			realm = "国际版"
		}
		b.WriteString("<p style=\"color:#57606a\">区域：" + html.EscapeString(realm) + "</p>")
	}
	if p.Value != 0 || p.Threshold != 0 {
		b.WriteString(fmt.Sprintf("<p style=\"color:#57606a\">数值：%.0f（阈值 %.0f）</p>", p.Value, p.Threshold))
	}
	if p.Severity != "" {
		sevZh := p.Severity
		switch strings.ToLower(p.Severity) {
		case "critical":
			sevZh = "严重"
		case "warning":
			sevZh = "警告"
		case "info":
			sevZh = "提示"
		}
		b.WriteString("<p style=\"color:#57606a\">级别：" + html.EscapeString(sevZh) + "</p>")
	}
	return b.String()
}

// humanizeNotifyMessage 把技术型 message 转成中文人话。
// 识别 auth-audit 那串 "key=value" 计数，输出简明结论。
func humanizeNotifyMessage(msg string) string {
	if !strings.Contains(strings.ToLower(msg), "auth-audit") {
		return msg // 非审计消息（成长队列汇总、积分到期提醒）本身是人话，原样保留
	}
	// auth-audit: 待重登=0 封禁=0 续期失效=0（≤7天 0，≤3天 0）session待定=0 0分=0 低分=0 保底=100 保留=10
	num := func(key string) int {
		re := regexp.MustCompile(key + `=(-?\d+)`)
		m := re.FindStringSubmatch(msg)
		if len(m) > 1 {
			n, _ := strconv.Atoi(m[1])
			return n
		}
		return 0
	}
	reauth, banned, expiring := num("待重登"), num("封禁"), num("续期失效")
	parts := []string{}
	if reauth > 0 {
		parts = append(parts, fmt.Sprintf("%d 个账号需重新登录", reauth))
	}
	if banned > 0 {
		parts = append(parts, fmt.Sprintf("%d 个账号被封禁", banned))
	}
	if expiring > 0 {
		parts = append(parts, fmt.Sprintf("%d 个凭证即将到期", expiring))
	}
	if len(parts) == 0 {
		return "账号池状态正常：无需重登、无封禁、无凭证临期"
	}
	return "账号池需关注：" + strings.Join(parts, "、")
}

// humanizeRule 把规则 ID 翻译成中文说明。
func humanizeRule(rule string) string {
	switch rule {
	case "realm_healthy_low":
		return "可用账号不足"
	case "breaker_high":
		return "熔断账号过多"
	case "waf_ip_block":
		return "IP 风控拦截"
	case "notify":
		return "状态通知"
	case "growth":
		return "成长任务"
	case "credit-expiry":
		return "积分到期"
	}
	return rule
}

func sendWxpusher(c Config, p Payload) error {
	if c.AppToken == "" {
		return fmt.Errorf("wxpusher app_token 未配置")
	}
	if len(c.UIDs) == 0 && len(c.TopicIDs) == 0 {
		return fmt.Errorf("wxpusher uids / topic_ids 均未配置")
	}
	// 列表里显示人话摘要，不再是一串英文事件名
	summary := "WB2API 状态"
	switch p.Event {
	case "alert":
		summary = "WB2API 告警：" + humanizeRule(p.Rule)
	case "resolve":
		summary = "WB2API 恢复：" + humanizeRule(p.Rule)
	case "notify":
		summary = "WB2API 状态更新"
	}
	body := map[string]interface{}{
		"appToken":    c.AppToken,
		"content":     wxpusherContent(p),
		"contentType": c.ContentType,
		"summary":     summary,
	}
	if len(c.UIDs) > 0 {
		body["uids"] = c.UIDs
	}
	if len(c.TopicIDs) > 0 {
		body["topicIds"] = c.TopicIDs
	}
	raw, _ := json.Marshal(body)
	req, err := http.NewRequest(http.MethodPost, "https://wxpusher.zjiecode.com/api/send/message", bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "wb2api-webhook-bridge/1")
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	rb, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return fmt.Errorf("wxpusher HTTP %d: %s", resp.StatusCode, string(rb))
	}
	// wxpusher 用 HTTP 200 返回业务错误（如 code 1001 appToken 不正确），
	// 必须检查 success 字段，否则会把拒收误报成"已受理"。
	var result struct {
		Code    int    `json:"code"`
		Msg     string `json:"msg"`
		Success bool   `json:"success"`
	}
	if err := json.Unmarshal(rb, &result); err == nil && !result.Success {
		return fmt.Errorf("wxpusher 拒收: code=%d msg=%s", result.Code, result.Msg)
	}
	log.Printf("wxpusher 已受理: %s", string(rb))
	return nil
}

func sendRaw(c Config, raw []byte) error {
	if c.TargetURL == "" {
		return fmt.Errorf("raw 模式 target_url 未配置")
	}
	req, err := http.NewRequest(http.MethodPost, c.TargetURL, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "wb2api-webhook-bridge/1")
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		rb, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return fmt.Errorf("target HTTP %d: %s", resp.StatusCode, string(rb))
	}
	return nil
}

// notifyAllowed 按用户勾选的任务类型过滤通知。
// 规则：未配置勾选=全放行；健康告警(alert/resolve)始终放行；
// 四类任务通知按 message 关键词匹配，识别不出类型时保守放行（避免漏消息）。
func notifyAllowed(c Config, p Payload) bool {
	if len(c.NotifyTypes) == 0 {
		return true
	}
	if p.Event == "alert" || p.Event == "resolve" {
		return true
	}
	msg := strings.ToLower(p.Message)
	for _, t := range c.NotifyTypes {
		switch strings.ToLower(strings.TrimSpace(t)) {
		case "checkin":
			if strings.Contains(msg, "签到") || strings.Contains(msg, "checkin") { return true }
		case "travel":
			if strings.Contains(msg, "旅行") || strings.Contains(msg, "travel") { return true }
		case "keepalive":
			if strings.Contains(msg, "保活") || strings.Contains(msg, "keepalive") { return true }
		case "activity":
			if strings.Contains(msg, "活跃") || strings.Contains(msg, "上报") || strings.Contains(msg, "activity") { return true }
		}
	}
	// 未识别的消息类型（如 watchdog 目录变更、认证审计）保守放行
	return true
}

func bridgeHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		http.Error(w, "read body failed", http.StatusBadRequest)
		return
	}
	c, err := loadConfig()
	if err != nil {
		log.Printf("读取配置失败: %v", err)
		http.Error(w, "config unavailable", http.StatusServiceUnavailable)
		return
	}
	var p Payload
	if err := json.Unmarshal(raw, &p); err != nil {
		http.Error(w, "invalid json", http.StatusBadRequest)
		return
	}
	if !notifyAllowed(c, p) {
		log.Printf("跳过未勾选类型的通知: event=%s message=%s", p.Event, p.Message)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("skipped"))
		return
	}
	// 立即 ACK，避免网关 alerting 的 5s 超时（context deadline exceeded）。
	// 实际推送放后台 goroutine：wxpusher 慢/不通只影响后台，不阻塞网关。
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("accepted"))

	go func(c Config, p Payload, raw []byte) {
		defer func() {
			if r := recover(); r != nil {
				log.Printf("推送 goroutine panic: %v", r)
			}
		}()
		switch strings.ToLower(c.Type) {
		case "wxpusher", "":
			if err := sendWxpusher(c, p); err != nil {
				log.Printf("wxpusher 推送失败: %v", err)
			}
		case "raw":
			if err := sendRaw(c, raw); err != nil {
				log.Printf("raw 转发失败: %v", err)
			}
		default:
			log.Printf("不支持的桥接类型: %s", c.Type)
		}
	}(c, p, raw)
}

func healthHandler(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok"))
}

func main() {
	cfgPath = defaultConfigPath
	if len(os.Args) > 1 {
		cfgPath = os.Args[1]
	}
	if _, err := loadConfig(); err != nil {
		log.Printf("警告：无法读取配置 %s: %v（等待首次保存）", cfgPath, err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/bridge", bridgeHandler)
	mux.HandleFunc("/health", healthHandler)
	log.Printf("wb2api webhook bridge 启动，监听 %s，配置 %s", cfg.Listen, cfgPath)
	// 网关不为签到/旅行/保活/活跃发 webhook，这里额外轮询网关日志做转发。
	go pollLoop()
	// 状态采集：把对网关的 /overview 抓取放在常驻进程，rpcd 只读本地缓存，
	// 避免单线程 rpcd 被网关繁忙时拖垮（OpenWrt 职责分离）。
	go statusCacheLoop()
	srv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Fatal(srv.ListenAndServe())
}
