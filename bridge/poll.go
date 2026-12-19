package main

// 网关本身不为签到/旅行/保活/活跃四类任务发 webhook（已查上游源码：
// alert.Notify 只被认证审计/成长队列汇总/积分到期提醒调用），但会把每个
// 账号的任务结果写进结构化日志落盘文件。本模块增量读该 JSONL，用网关
// 自己判定的 ch 字段精准识别任务行，按 notify_types 过滤后聚合推送。
//
// 与旧的 /logs API 轮询相比：
//   - 精准：信网关的 ch=="task"，不再靠关键词猜频道
//   - 增量：落盘 JSONL 的 seq 恒为 0，改用文件字节偏移去重
//   - 兜底：JSONL 读不到时降级回 /logs API 轮询（老路径）

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	gatewayConfigPath  = "/etc/wb2api/config.json"
	logPollInterval    = 15 * time.Second
	maxLinesPerPush    = 40
	logFetchTimeout    = 10 * time.Second
	panelLogsDirName   = "panel-logs"
	jsonlMaxReadBytes  = 4 << 20 // 单轮最多读 4MB，防止异常文件拖垮内存
)

type gatewayCfg struct {
	Listen    string `json:"listen"`
	APIKey    string `json:"api_key"`
	StateFile string `json:"state_file"`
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
	lastSeq      uint64 // 降级路径用的 seq
	seqInit      bool   // 降级路径初始化标记
	filePath     string // 当前 JSONL 文件路径
	fileOffset   int64  // 当前读取字节偏移
	apiInit      bool   // JSONL 初始化标记
	logHTTPClient = &http.Client{Timeout: logFetchTimeout}
)

// gatewayCfgLocal 读本机 config.json（含 state_file，用于推导日志目录）。
func gatewayCfgLocal() (gatewayCfg, error) {
	var g gatewayCfg
	raw, err := os.ReadFile(gatewayConfigPath)
	if err != nil {
		return g, err
	}
	if err := json.Unmarshal(raw, &g); err != nil {
		return g, err
	}
	return g, nil
}

// gatewayBase 从 config.json 的 listen 推导可连接的 base URL + api key。
func gatewayBase(g gatewayCfg) (base string, key string) {
	listen := g.Listen
	if listen == "" {
		listen = "0.0.0.0:7863"
	}
	parts := strings.Split(listen, ":")
	port := parts[len(parts)-1]
	if _, e := strconv.Atoi(port); e != nil {
		port = "7863"
	}
	return "http://127.0.0.1:" + port, g.APIKey
}

// panelLogsDir 按上游 stateSibling(state_file, "panel-logs") 规则推导日志目录。
func panelLogsDir(g gatewayCfg) string {
	sf := g.StateFile
	if sf == "" {
		sf = "/etc/wb2api/data/state.json"
	}
	dir := filepath.Dir(sf)
	if dir == "" || dir == "." {
		return panelLogsDirName
	}
	return filepath.Join(dir, panelLogsDirName)
}

// latestJSONL 找目录下最新的 panel-YYYY-MM-DD.jsonl。
func latestJSONL(dir string) (string, error) {
	matches, err := filepath.Glob(filepath.Join(dir, "panel-*.jsonl"))
	if err != nil {
		return "", err
	}
	if len(matches) == 0 {
		return "", fmt.Errorf("no panel-*.jsonl in %s", dir)
	}
	sort.Strings(matches)
	return matches[len(matches)-1], nil
}

// classifyTaskLog 把一行 task 日志归入四类任务之一；非任务前缀返回空串。
// 前缀与上游 ring.go 的 taskPrefixes 对齐（确定性解析，非模糊关键词）。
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

// readJSONLDelta 从 filePath 的 fileOffset 处增量读新行。
// 返回 (新增的 task 行文本, 新偏移, 是否发生文件切换, 错误)。
func readJSONLDelta(path string, off int64) ([]string, int64, bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, off, false, err
	}
	defer f.Close()

	st, err := f.Stat()
	if err != nil {
		return nil, off, false, err
	}
	// 文件被截断/轮转（变小）：从头读
	if off > st.Size() {
		off = 0
	}
	if _, err := f.Seek(off, io.SeekStart); err != nil {
		return nil, off, false, err
	}

	var lines []string
	reader := bufio.NewReader(io.LimitReader(f, jsonlMaxReadBytes))
	var consumed int64
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) == 0 && err != nil {
			break
		}
		// 只处理以换行结尾的完整行，避免读到写了一半的行
		if err == io.EOF && len(line) > 0 && line[len(line)-1] != '\n' {
			break
		}
		consumed += int64(len(line))
		var e logEntry
		if json.Unmarshal(bytes.TrimSpace(line), &e) == nil && e.Ch == "task" {
			if txt := strings.TrimSpace(e.Text); txt != "" {
				lines = append(lines, txt)
			}
		}
		if err != nil {
			break
		}
	}
	return lines, off + consumed, false, nil
}

// fetchNewLogsAPI 降级路径：增量拉取 seq 大于 since 的日志行。
func fetchNewLogsAPI(base, key string, since uint64) ([]logEntry, error) {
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

// pushTaskNotification 把人话化的任务结果推出去（复用 wxpusher/raw 通道）。
// kind 决定 summary（列表里可区分任务类型），summaryText 是一句话摘要。
func pushTaskNotification(c Config, kind, summaryText string, humanLines []string) error {
	if len(humanLines) == 0 {
		return nil
	}
	title := "WB2API " + taskTitle(kind)
	if strings.EqualFold(c.Type, "raw") {
		if c.TargetURL == "" {
			return fmt.Errorf("raw 模式 target_url 未配置")
		}
		body, _ := json.Marshal(map[string]any{
			"event": "task_summary", "source": "jsonl", "kind": kind,
			"summary": summaryText, "lines": humanLines,
		})
		req, _ := http.NewRequest(http.MethodPost, c.TargetURL, bytes.NewReader(body))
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
	var sb strings.Builder
	sb.WriteString("<h3 style=\"color:#0969da\">" + htmlEscape(title) + "</h3>")
	sb.WriteString("<p style=\"color:#57606a;margin:4px 0 10px\">" + htmlEscape(summaryText) + "</p>")
	for _, l := range humanLines {
		sb.WriteString("<p style=\"margin:2px 0\">" + htmlEscape(l) + "</p>")
	}
	body := map[string]any{
		"appToken": c.AppToken, "content": sb.String(),
		"contentType": c.ContentType, "summary": title,
	}
	if len(c.UIDs) > 0 {
		body["uids"] = c.UIDs
	}
	if len(c.TopicIDs) > 0 {
		body["topicIds"] = c.TopicIDs
	}
	raw, _ := json.Marshal(body)
	req, _ := http.NewRequest(http.MethodPost, "https://wxpusher.zjiecode.com/api/send/message", bytes.NewReader(raw))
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

// emitGrouped 按类型分组、人话化后推送。
func emitGrouped(c Config, lines []string) {
	grouped := map[string][]string{}
	for _, txt := range lines {
		kind := classifyTaskLog(txt)
		if kind == "" || !taskTypeAllowed(c, kind) {
			continue
		}
		grouped[kind] = append(grouped[kind], txt)
	}
	for kind, group := range grouped {
		if len(group) > maxLinesPerPush {
			group = group[len(group)-maxLinesPerPush:]
		}
		// 每一行英文技术日志翻译成人话
		human := make([]string, 0, len(group))
		for _, l := range group {
			human = append(human, humanizeLine(l))
		}
		summary := summarizeGroup(kind, group)
		if err := pushTaskNotification(c, kind, summary, human); err != nil {
			log.Printf("[logpoll] 推送 %s 通知失败: %v", kind, err)
		} else {
			log.Printf("[logpoll] 已推送 %s 通知（%d 条）：%s", kind, len(group), summary)
		}
	}
}

// pollJSONL 主路径：读 JSONL 文件增量。返回是否成功（失败则降级 API）。
func pollJSONL(c Config, g gatewayCfg) bool {
	dir := panelLogsDir(g)
	path, err := latestJSONL(dir)
	if err != nil {
		log.Printf("[logpoll] 找 JSONL 失败: %v（降级 /logs API）", err)
		return false
	}

	pollMu.Lock()
	curPath := filePath
	off := fileOffset
	inited := apiInit
	pollMu.Unlock()

	// 跨天/换文件：重置偏移到文件末尾（不回放新文件的历史）
	if curPath != path {
		st, err := os.Stat(path)
		if err != nil {
			return false
		}
		pollMu.Lock()
		filePath = path
		fileOffset = st.Size()
		apiInit = true
		pollMu.Unlock()
		log.Printf("[logpoll] 切换到日志文件 %s，起始偏移 %d（不回放历史）", filepath.Base(path), st.Size())
		return true
	}

	lines, newOff, _, err := readJSONLDelta(path, off)
	if err != nil {
		log.Printf("[logpoll] 读 JSONL 失败: %v（降级 /logs API）", err)
		return false
	}
	if !inited {
		pollMu.Lock()
		fileOffset = newOff
		apiInit = true
		pollMu.Unlock()
		log.Printf("[logpoll] 初始化完成，偏移 %d（不推送历史）", newOff)
		return true
	}
	if newOff > off {
		pollMu.Lock()
		fileOffset = newOff
		pollMu.Unlock()
		emitGrouped(c, lines)
	}
	return true
}

// pollAPI 降级路径：旧的 /logs API 轮询。
func pollAPI(c Config, g gatewayCfg) {
	base, key := gatewayBase(g)
	pollMu.Lock()
	since := lastSeq
	initialized := seqInit
	pollMu.Unlock()

	entries, err := fetchNewLogsAPI(base, key, since)
	if err != nil {
		log.Printf("[logpoll][api] 拉取日志失败: %v", err)
		return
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
		log.Printf("[logpoll][api] 初始化完成，起始 seq=%d（不推送历史）", maxSeq)
		return
	}
	var lines []string
	for _, e := range entries {
		if e.Ch == "task" {
			lines = append(lines, strings.TrimSpace(e.Text))
		}
	}
	emitGrouped(c, lines)
	if maxSeq > since {
		pollMu.Lock()
		lastSeq = maxSeq
		pollMu.Unlock()
	}
}

// pollLoop 常驻轮询：优先 JSONL 精准路径，失败降级 /logs API。
func pollLoop() {
	ticker := time.NewTicker(logPollInterval)
	defer ticker.Stop()
	for range ticker.C {
		c, err := loadConfig()
		if err != nil {
			log.Printf("[logpoll] 读取配置失败: %v", err)
			continue
		}
		g, err := gatewayCfgLocal()
		if err != nil {
			log.Printf("[logpoll] 读取网关配置失败: %v", err)
			continue
		}
		if !pollJSONL(c, g) {
			pollAPI(c, g)
		}
	}
}

// htmlEscape 轻量 HTML 转义，避免日志文本破坏 wxpusher 的 HTML 内容。
func htmlEscape(s string) string {
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", "\"", "&quot;")
	return r.Replace(s)
}
