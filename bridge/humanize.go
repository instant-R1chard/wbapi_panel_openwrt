package main

// 把网关的英文技术日志翻译成人话，供 webhook 推送。
// 输入是 task 频道的一行文本（如 "checkin 花青赏(b3c238ac): 签到成功"），
// 输出是 (账号名, 人话描述)；解析不了的返回原文，保证不丢消息。

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// uidRe 匹配账号名后面的 (uid) 括号，如 "花青赏(b3c238ac)"。
var uidRe = regexp.MustCompile(`\(([a-f0-9]{8,}|[^)]*@[^)]*)\)$`)

// splitAccount 把 "checkin 花青赏(b3c238ac): 签到成功" 拆成
// ("花青赏", "签到成功")。兼容 WARN:/INFO: 前缀和 panel: 开头。
func splitAccount(text string) (name, action string) {
	t := strings.TrimSpace(text)
	t = strings.TrimPrefix(t, "WARN: ")
	t = strings.TrimPrefix(t, "INFO: ")

	// 去掉任务类型前缀，取到 "账号(uid): 动作"
	colon := strings.Index(t, ": ")
	if colon < 0 {
		return "", t
	}
	head := t[:colon]      // "checkin 花青赏(b3c238ac)"
	action = strings.TrimSpace(t[colon+2:])

	// 去掉行首的任务关键字（可能带空格），兼容双前缀 "web activity"
	if strings.HasPrefix(head, "web activity ") {
		head = strings.TrimPrefix(head, "web activity ")
	} else {
		fields := strings.Fields(head)
		if len(fields) >= 2 {
			head = strings.Join(fields[1:], " ")
		} else if len(fields) == 1 {
			head = fields[0]
		}
	}
	name = strings.TrimSpace(uidRe.ReplaceAllString(head, ""))
	if name == "" {
		name = head
	}
	return name, action
}

// humanizeAction 把英文动作串翻译成中文人话。
func humanizeAction(action string) string {
	a := strings.TrimSpace(action)
	lower := strings.ToLower(a)

	// 签到：先判断"已签到"（幂等），避免被下面的"签到"分支抢先命中
	if strings.Contains(lower, "已签到") || strings.Contains(lower, "幂等") {
		// "上游显示今天已签到（连登 2 天，活动至 2026-12-31 23:59:59）"
		var b strings.Builder
		b.WriteString("今日已签到")
		if m := regexp.MustCompile(`连登\s*(\d+)\s*天`).FindStringSubmatch(a); len(m) > 1 {
			b.WriteString("（连登 " + m[1] + " 天）")
		} else if m := regexp.MustCompile(`连续\s*(\d+)\s*天`).FindStringSubmatch(a); len(m) > 1 {
			b.WriteString("（连登 " + m[1] + " 天）")
		}
		if m := regexp.MustCompile(`每日\s*(\d+)\s*积分`).FindStringSubmatch(a); len(m) > 1 {
			b.WriteString("（每日 " + m[1] + " 积分）")
		}
		return b.String()
	}
	if strings.Contains(lower, "签到成功") || strings.Contains(lower, "checkin ok") || strings.Contains(lower, "签到") {
		if strings.Contains(lower, "国际版") || strings.Contains(lower, "每日") {
			// "国际版签到成功（每日 25 积分）"
			return a
		}
		return "签到成功"
	}
	// 旅行
	if strings.Contains(lower, "claim ok") {
		if m := regexp.MustCompile(`reward=(\d+)`).FindStringSubmatch(a); len(m) > 1 {
			return "旅行奖励 +" + m[1] + " 积分"
		}
		return "旅行奖励已领取"
	}
	if strings.Contains(lower, "depart ok") {
		return "猫猫已出发"
	}
	if strings.Contains(lower, "adopt ok") {
		return "领养成功（+300 积分）"
	}
	if strings.Contains(lower, "skip") {
		return "今日跳过"
	}
	// 活跃
	if strings.Contains(lower, "streak days") {
		if m := regexp.MustCompile(`streak days=(\d+)`).FindStringSubmatch(a); len(m) > 1 {
			return "连续活跃 " + m[1] + " 天"
		}
		return "活跃上报完成"
	}
	if strings.Contains(lower, "web activity") || strings.Contains(lower, "网页会话") {
		return "网页活跃已完成"
	}
	if strings.Contains(lower, "report ok") || strings.Contains(lower, "上报") {
		return "活跃上报完成"
	}
	// 保活
	if strings.Contains(lower, "keepalive") || strings.Contains(lower, "refresh") {
		if strings.Contains(lower, "失效") || strings.Contains(lower, "跳过") {
			return "保活跳过（凭证仍有效）"
		}
		return "凭证保活完成"
	}
	// 失败/警告：保留原文但去掉 record 号
	if strings.HasPrefix(a, "WARN") || strings.Contains(lower, "失败") || strings.Contains(lower, "fail") {
		return "⚠ " + stripNoisyIDs(a)
	}
	// 其他：去掉 record=xxx / session 长串
	return stripNoisyIDs(a)
}

// stripNoisyIDs 去掉 record=数字、超长会话 ID 等噪音。
func stripNoisyIDs(s string) string {
	s = regexp.MustCompile(`record=\d+`).ReplaceAllString(s, "record")
	s = regexp.MustCompile(`\b\d{15,}\b`).ReplaceAllString(s, "")
	return strings.TrimSpace(s)
}

// humanizeLine 把一整行 task 日志翻译成 "账号：人话"。
func humanizeLine(text string) string {
	name, action := splitAccount(text)
	h := humanizeAction(action)
	if name == "" {
		return h
	}
	return name + "：" + h
}

// summarizeGroup 生成一类任务的聚合摘要，如 "签到：6 个账号全部成功"。
func summarizeGroup(kind string, lines []string) string {
	switch kind {
	case "checkin":
		ok, already, fail := 0, 0, 0
		for _, l := range lines {
			lower := strings.ToLower(l)
			switch {
			case strings.Contains(lower, "失败"), strings.Contains(lower, "warn"), strings.Contains(lower, "fail"):
				fail++
			case strings.Contains(lower, "已签到"), strings.Contains(lower, "签到活动"):
				already++
			default:
				ok++
			}
		}
		if fail > 0 {
			return fmt.Sprintf("签到：%d 个成功，%d 个已签到，%d 个失败", ok, already, fail)
		}
		return fmt.Sprintf("签到：%d 个账号全部成功", len(lines))
	case "travel":
		total, depart := 0, 0
		for _, l := range lines {
			if m := regexp.MustCompile(`reward=(\d+)`).FindStringSubmatch(l); len(m) > 1 {
				if n, e := strconv.Atoi(m[1]); e == nil {
					total += n
				}
			}
			if strings.Contains(strings.ToLower(l), "depart ok") {
				depart++
			}
		}
		if total > 0 {
			return fmt.Sprintf("猫猫旅行：%d 个账号，奖励合计 %d 积分", len(lines), total)
		}
		return fmt.Sprintf("猫猫旅行：%d 个账号已出发", depart)
	case "activity":
		return fmt.Sprintf("活跃上报：%d 个账号完成", len(lines))
	case "keepalive":
		return fmt.Sprintf("Token 保活：%d 个账号完成", len(lines))
	}
	return fmt.Sprintf("%s：%d 条", kind, len(lines))
}

// taskTitle 返回人话标题（用于 wxpusher summary 和 HTML 标题）。
func taskTitle(kind string) string {
	switch kind {
	case "checkin":
		return "签到"
	case "travel":
		return "猫猫旅行"
	case "keepalive":
		return "Token 保活"
	case "activity":
		return "活跃上报"
	}
	return "任务通知"
}
