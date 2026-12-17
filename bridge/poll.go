package main

// 网关本身不为签到/旅行/保活/活跃四类任务发 webhook（已查上游源码：
// alert.Notify 只被认证审计/成长队列汇总/积分到期提醒调用），但会把每
// 个账号的任务结果写进 /panel/api/logs。本模块定时增量拉取该日志，识别
// 任务行、按 notify_types 过滤、聚合后经桥接器推送出去。

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	gatewayConfigPath = "/etc/wb2api/config.json"
	logPollInterval   = 30 * time.Second
	maxLinesPerPush   = 40
	logFetchTimeout   = 10 * time.Second
)

type gatewayCfg struct {
	Listen string `json:"listen"`
	APIKey string `json:"api_key"`
}

type logEntry struct {
	Seq  uint64 `json:"seq"`
	Ch   string `json:"ch"`
	Text string `json:"text"`
}

type logsResp struct {
	Entries []logEntry `json:"entries"`
}

var (
	pollMu       sync.Mutex
	lastSeq      uint64
	seqInit      bool
	logHTTPClient = &http.Client{Timeout: logFetchTimeout}
)

// gatewayBase 从本机 config.json 读网关地址与 api key，转成可连接的 base URL。
func gatewayBase() (base string, key string, err error) {
	raw, err := os.ReadFile(gatewayConfigPath)
	if err != nil {
		return "", "", err
	}
	var g gatewayCfg
	if err := json.Unmarshal(raw, &g); err != nil {
		return "", "", err
	}
	listen := g.Listen
	if listen == "" {
		listen = "0.0.0.0:7863"
	}
	parts := strings.Split(listen, ":")
	port := parts[len(parts)-1]
	if _, e := strconv.Atoi(port); e != nil {
		port = "7863"
	}
	return "http://127.0.0.1:" + port, g.APIKey, nil
}

// classifyTaskLog 把一行日志归入四类任务之一；非任务日志返回空串。
func classifyTaskLog(text string) string {
	t := strings.TrimSpace(text)
	t = strings.TrimPrefix(t, "WARN: ")
	t = strings.TrimPrefix(t, "INFO: ")
	switch {
	case strings.HasPrefix(t, "checkin ") || strings.HasPrefix(t, "[checkin]") ||
		strings.HasPrefix(t, "panel: checkin") || strings.HasPrefix(t, "streak-bonus "):
		return "checkin"
	case strings.HasPrefix(t, "travel "):
		return "travel"
	case strings.HasPrefix(t, "keepalive "):
		return "keepalive"
	case strings.HasPrefix(t, "activity ") || strings.HasPrefix(t, "web activity "):
		return "activity"
	}
	return ""
}

func taskTypeAllowed(c Config, want string) bool {
	if len(c.NotifyTypes) == 0 {
		return true
	}
	for _, t := range c.NotifyTypes {
		if strings.EqualFold(strings.TrimSpace(t), want) {
			return true
		}
	}
	return false
}

var taskTypeNames = map[string]string{
	"checkin":   "签到",
	"travel":    "猫猫旅行",
	"keepalive": "Token 保活",
	"activity":  "活跃上报",
}

// fetchNewLogs 增量拉取 seq 大于 since 的日志行。
func fetchNewLogs(base, key string, since uint64) ([]logEntry, error) {
	url := base + "/panel/api/logs?since_seq=" + strconv.FormatUint(since, 10)
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := logHTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return nil, fmt.Errorf("logs HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, err
	}
	var r logsResp
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, err
	}
	return r.Entries, nil
}

// pushTaskSummary 把聚合的任务结果推出去（复用桥接器的 wxpusher/raw 通道）。
func pushTaskSummary(c Config, lines []string) error {
	if len(lines) == 0 {
		return nil
	}
	if strings.EqualFold(c.Type, "raw") {
		if c.TargetURL == "" {
			return fmt.Errorf("raw 模式 target_url 未配置")
		}
		body, _ := json.Marshal(map[string]any{
			"event": "task_summary", "source": "log_poll", "lines": lines,
		})
		req, _ := http.NewRequest(http.MethodPost, c.TargetURL, strings.NewReader(string(body)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "wb2api-webhook-bridge/1")
		resp, err := httpClient.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, resp.Body)
		return nil
	}
	// wxpusher：构造 HTML，每行一条
	var sb strings.Builder
	sb.WriteString("<h3 style=\"color:#0969da\">WB2API 任务通知</h3>")
	for _, l := range lines {
		sb.WriteString("<p style=\"margin:2px 0\">" + htmlEscape(l) + "</p>")
	}
	body := map[string]any{
		"appToken": c.AppToken, "content": sb.String(),
		"contentType": c.ContentType, "summary": "WB2API 任务通知",
	}
	if len(c.UIDs) > 0 {
		body["uids"] = c.UIDs
	}
	if len(c.TopicIDs) > 0 {
		body["topicIds"] = c.TopicIDs
	}
	raw, _ := json.Marshal(body)
	req, _ := http.NewRequest(http.MethodPost, "https://wxpusher.zjiecode.com/api/send/message", bytesReader(raw))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "wb2api-webhook-bridge/1")
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	rb, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	var result struct {
		Code    int    `json:"code"`
		Msg     string `json:"msg"`
		Success bool   `json:"success"`
	}
	if json.Unmarshal(rb, &result) == nil && !result.Success {
		return fmt.Errorf("wxpusher 拒收: code=%d msg=%s", result.Code, result.Msg)
	}
	return nil
}

// pollLoop 常驻轮询：首次只初始化 seq 不推历史，之后每轮增量推送。
func pollLoop() {
	ticker := time.NewTicker(logPollInterval)
	defer ticker.Stop()
	for range ticker.C {
		c, err := loadConfig()
		if err != nil {
			log.Printf("[logpoll] 读取配置失败: %v", err)
			continue
		}
		base, key, err := gatewayBase()
		if err != nil {
			log.Printf("[logpoll] 读取网关配置失败: %v", err)
			continue
		}
		pollMu.Lock()
		since := lastSeq
		initialized := seqInit
		pollMu.Unlock()

		entries, err := fetchNewLogs(base, key, since)
		if err != nil {
			log.Printf("[logpoll] 拉取日志失败: %v", err)
			continue
		}
		var maxSeq uint64
		for _, e := range entries {
			if e.Seq > maxSeq {
				maxSeq = e.Seq
			}
		}
		if !initialized {
			pollMu.Lock()
			lastSeq = maxSeq
			seqInit = true
			pollMu.Unlock()
			log.Printf("[logpoll] 初始化完成，起始 seq=%d（不推送历史）", maxSeq)
			continue
		}
		// 按类型分组
		grouped := map[string][]string{}
		for _, e := range entries {
			kind := classifyTaskLog(e.Text)
			if kind == "" || !taskTypeAllowed(c, kind) {
				continue
			}
			grouped[kind] = append(grouped[kind], strings.TrimSpace(e.Text))
		}
		for kind, lines := range grouped {
			if len(lines) > maxLinesPerPush {
				lines = lines[len(lines)-maxLinesPerPush:]
			}
			out := append([]string{"【" + taskTypeNames[kind] + "】"}, lines...)
			if err := pushTaskSummary(c, out); err != nil {
				log.Printf("[logpoll] 推送 %s 汇总失败: %v", kind, err)
			} else {
				log.Printf("[logpoll] 已推送 %s 汇总（%d 条）", kind, len(lines))
			}
		}
		if maxSeq > since {
			pollMu.Lock()
			lastSeq = maxSeq
			pollMu.Unlock()
		}
	}
}

// htmlEscape 轻量 HTML 转义，避免日志文本破坏 wxpusher 的 HTML 内容。
func htmlEscape(s string) string {
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", "\"", "&quot;")
	return r.Replace(s)
}

// bytesReader 兼容包装，避免额外 import 别名。
func bytesReader(b []byte) *strings.Reader {
	return strings.NewReader(string(b))
}
