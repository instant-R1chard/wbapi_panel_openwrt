package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

/*
 * wb2api device_helper (Windows)
 *
 * Uses the official WorkBuddy desktop app's bundled native/turing-sdk to
 * generate a real v3: X-Device-Token, writes device-token.txt for upload in
 * the wb2api LuCI panel, and can optionally push it to the gateway API.
 *
 * The SDK / Electron binary are NOT bundled: they are located from the
 * user's own WorkBuddy installation.
 */

const taskName = "wb2api-device-token"

type turingConfig struct {
	ChannelID    int    `json:"channelId"`
	TMFServerURL string `json:"tmfServerUrl"`
}

type productConfig struct {
	ProductName     string `json:"productName"`
	ApplicationName string `json:"applicationName"`
	GenieVersion    string `json:"genieVersion"`
	IsOversea       bool   `json:"isOversea"`
	Config          struct {
		TuringSDK turingConfig `json:"turingSdk"`
	} `json:"config"`
}

type install struct {
	VersionDir string
	Exe        string
	SDKDir     string
	Channel    int
	Product    string
	Version    string
	Variant    string
}

const jsHelper = `'use strict';
const sdk = require(process.argv[2]);
if (!sdk.isSupported()) {
  console.error('SDK unsupported: ' + (typeof sdk.getLoadError === 'function' ? sdk.getLoadError() : 'unknown'));
  process.exit(2);
}
sdk.configure(Number(process.argv[3]), process.argv[4], process.argv[5]);
sdk.fetchDeviceToken({
  usingCachedMessage: true,
  includesOutdatedMessage: false,
  includesDeviceInfo: true,
  timeoutMs: 15000
}).then((tok) => {
  const s = String(tok == null ? '' : tok).trim();
  if (!s) throw new Error('empty device token');
  process.stdout.write(s);
}).catch((e) => {
  console.error(String((e && e.message) || e));
  process.exit(3);
});
`

func detect() (install, error) {
	local := os.Getenv("LOCALAPPDATA")
	var roots []string
	if local != "" {
		roots = append(roots,
			filepath.Join(local, "WorkBuddyAI", "versions"),
			filepath.Join(local, "WorkBuddy", "versions"),
			filepath.Join(local, "Programs", "WorkBuddyAI", "versions"),
			filepath.Join(local, "Programs", "WorkBuddy", "versions"),
		)
	}
	for _, pf := range []string{os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)")} {
		if pf != "" {
			roots = append(roots,
				filepath.Join(pf, "WorkBuddyAI", "versions"),
				filepath.Join(pf, "WorkBuddy", "versions"),
			)
		}
	}

	var candidates []string
	seen := map[string]bool{}
	for _, r := range roots {
		entries, err := os.ReadDir(r)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
				continue
			}
			p := filepath.Join(r, e.Name())
			if !seen[p] {
				seen[p] = true
				candidates = append(candidates, p)
			}
		}
	}
	// 版本目录按名字倒序，优先新版本
	sort.Slice(candidates, func(i, j int) bool {
		return candidates[i] > candidates[j]
	})

	for _, vdir := range candidates {
		exe := ""
		for _, name := range []string{"WorkBuddyAI-app.exe", "WorkBuddy-app.exe", "WorkBuddy.exe"} {
			p := filepath.Join(vdir, name)
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				exe = p
				break
			}
		}
		if exe == "" {
			continue
		}
		sdk := filepath.Join(vdir, "resources", "app.asar.unpacked", "native", "turing-sdk")
		if _, err := os.Stat(filepath.Join(sdk, "index.cjs")); err != nil {
			if _, err2 := os.Stat(filepath.Join(sdk, "build", "Release", "turing_sdk.node")); err2 != nil {
				continue
			}
		}
		inst := install{
			VersionDir: vdir,
			Exe:        exe,
			SDKDir:     sdk,
			Channel:    109144,
			Product:    "WorkBuddy",
			Version:    filepath.Base(vdir),
			Variant:    "domestic",
		}
		overseas := strings.Contains(strings.ToLower(exe), "workbuddyai")
		if overseas {
			inst.Channel = 400111
			inst.Product = "WorkBuddy AI"
		}
		if raw, err := os.ReadFile(filepath.Join(vdir, "resources", "app.asar.unpacked", "cli", "product.json")); err == nil {
			var pc productConfig
			if json.Unmarshal(raw, &pc) == nil {
				if pc.Config.TuringSDK.ChannelID > 0 {
					inst.Channel = pc.Config.TuringSDK.ChannelID
				}
				if pc.ProductName != "" {
					inst.Product = pc.ProductName
				}
				if pc.GenieVersion != "" {
					inst.Version = pc.GenieVersion
				}
				if pc.IsOversea {
					inst.Variant = "overseas"
				}
			}
		}
		if raw, err := os.ReadFile(filepath.Join(sdk, "build", "Release", "turing-sdk-variant.json")); err == nil {
			var v struct {
				Variant string `json:"variant"`
			}
			if json.Unmarshal(raw, &v) == nil && v.Variant != "" {
				inst.Variant = v.Variant
			}
		}
		return inst, nil
	}
	return install{}, fmt.Errorf("未找到含 native/turing-sdk 的 WorkBuddy 桌面端；请确认已安装官方 WorkBuddy，或用 --sdk/--electron 手动指定")
}

func validToken(tok string) bool {
	if len(tok) < 100 || len(tok) > 4096 || !strings.HasPrefix(tok, "v3:") {
		return false
	}
	for i := 0; i < len(tok); i++ {
		if tok[i] < 0x21 || tok[i] > 0x7e {
			return false
		}
	}
	return true
}

func generate(inst install) (string, error) {
	f, err := os.CreateTemp("", "wb2api-device-helper-*.cjs")
	if err != nil {
		return "", err
	}
	jsPath := f.Name()
	defer os.Remove(jsPath)
	if _, err := f.WriteString(jsHelper); err != nil {
		f.Close()
		return "", err
	}
	f.Close()

	cmd := exec.Command(inst.Exe, jsPath, inst.SDKDir,
		strconv.Itoa(inst.Channel), inst.Product, inst.Version)
	cmd.Dir = inst.VersionDir
	cmd.Env = append(os.Environ(), "ELECTRON_RUN_AS_NODE=1")
	var out, errBuf bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errBuf
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(errBuf.String())
		if msg == "" {
			msg = err.Error()
		}
		return "", fmt.Errorf("调用官方 SDK 失败: %s", msg)
	}
	tok := strings.TrimSpace(out.String())
	if !validToken(tok) {
		return "", fmt.Errorf("SDK 返回的令牌无效（长度 %d，需 v3: 开头、100-4096 可见 ASCII）", len(tok))
	}
	return tok, nil
}

func writeAtomic(path, tok string) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(tok+"\n"), 0600); err != nil {
		return err
	}
	_ = os.Remove(path)
	return os.Rename(tmp, path)
}

func pushToken(base, apiKey, tok string) error {
	base = strings.TrimRight(base, "/")
	url := base + "/panel/api/device_token"
	body := fmt.Sprintf(`{"token":%q,"ttl_seconds":600}`, tok)
	req, err := http.NewRequest(http.MethodPut, url, strings.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
	if resp.StatusCode >= 400 {
		return fmt.Errorf("面板 API %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return nil
}

func messageBox(title, text string) {
	user32 := syscall.NewLazyDLL("user32.dll")
	mb := user32.NewProc("MessageBoxW")
	t, err1 := syscall.UTF16PtrFromString(title)
	b, err2 := syscall.UTF16PtrFromString(text)
	if err1 != nil || err2 != nil {
		return
	}
	mb.Call(0, uintptr(unsafe.Pointer(b)), uintptr(unsafe.Pointer(t)), 0x40)
}

func fail(quiet bool, format string, args ...interface{}) {
	msg := fmt.Sprintf(format, args...)
	fmt.Fprintln(os.Stderr, msg)
	if !quiet {
		messageBox("wb2api device_helper - 错误", msg)
	}
	os.Exit(1)
}

func runSchtasks(args ...string) error {
	cmd := exec.Command("schtasks", args...)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}

func main() {
	var (
		sdkDir, exePath, outPath, channelStr, product, version, pushURL, apiKey string
		installTask, removeTask, quiet, showHelp                               bool
	)
	args := os.Args[1:]
	for i := 0; i < len(args); i++ {
		a := args[i]
		val := func() string {
			if i+1 < len(args) {
				i++
				return args[i]
			}
			return ""
		}
		switch a {
		case "--sdk":
			sdkDir = val()
		case "--electron":
			exePath = val()
		case "--out":
			outPath = val()
		case "--channel":
			channelStr = val()
		case "--product":
			product = val()
		case "--version":
			version = val()
		case "--push":
			pushURL = val()
		case "--api-key":
			apiKey = val()
		case "--install-task":
			installTask = true
		case "--remove-task":
			removeTask = true
		case "--quiet":
			quiet = true
		case "--help", "-h":
			showHelp = true
		}
	}
	if showHelp {
		fmt.Print(`wb2api device_helper - 生成带 X-Device-Token 的令牌文件，供 LuCI 面板上传

用法:
  device_helper.exe                       自动识别 WorkBuddy 并生成 device-token.txt（弹窗显示结果）
  device_helper.exe --install-task --push http://10.0.0.1:7863 --api-key <key>
                                          安装每 3 分钟自动刷新并推送到网关的计划任务
  device_helper.exe --remove-task         卸载计划任务
  device_helper.exe --push <url> --api-key <key>   生成并直接推送到网关（无需手动上传）
  device_helper.exe --sdk <dir> --electron <exe> [--channel <id>] [--product <name>] [--version <ver>]

说明:
  令牌由本机官方 WorkBuddy 的 native/turing-sdk 生成，不伪造、不上传 SDK。
  默认把 device-token.txt 写到本程序所在目录，再到 LuCI「设置 → 设备令牌」上传。
  令牌是设备凭据，请勿外传或提交到公开仓库。
`)
		return
	}

	if removeTask {
		if err := runSchtasks("/delete", "/tn", taskName, "/f"); err != nil {
			fail(false, "卸载计划任务失败: %v", err)
		}
		fmt.Println("已卸载计划任务", taskName)
		messageBox("wb2api device_helper", "已卸载计划任务 "+taskName)
		return
	}

	inst, err := detect()
	if err != nil && (sdkDir == "" || exePath == "") {
		fail(quiet, "%v", err)
	}
	if err == nil {
		if sdkDir != "" {
			inst.SDKDir = sdkDir
		}
		if exePath != "" {
			inst.Exe = exePath
			inst.VersionDir = filepath.Dir(exePath)
		}
		if channelStr != "" {
			if n, e := strconv.Atoi(channelStr); e == nil {
				inst.Channel = n
			}
		}
		if product != "" {
			inst.Product = product
		}
		if version != "" {
			inst.Version = version
		}
	} else {
		inst = install{
			SDKDir:     sdkDir,
			Exe:        exePath,
			VersionDir: filepath.Dir(exePath),
			Channel:    109144,
			Product:    "WorkBuddy",
			Version:    "5.13.2",
		}
		if channelStr != "" {
			if n, e := strconv.Atoi(channelStr); e == nil {
				inst.Channel = n
			}
		}
		if product != "" {
			inst.Product = product
		}
		if version != "" {
			inst.Version = version
		}
	}

	if outPath == "" {
		exe, _ := os.Executable()
		outPath = filepath.Join(filepath.Dir(exe), "device-token.txt")
	}

	tok, err := generate(inst)
	if err != nil {
		fail(quiet, "%v", err)
	}
	if err := writeAtomic(outPath, tok); err != nil {
		fail(quiet, "写入令牌文件失败: %v", err)
	}
	if pushURL != "" {
		if apiKey == "" {
			fail(quiet, "--push 需要 --api-key")
		}
		if err := pushToken(pushURL, apiKey, tok); err != nil {
			fail(quiet, "推送到网关失败: %v", err)
		}
	}

	if installTask {
		self, err := os.Executable()
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		tr := `"` + self + `" --quiet`
		if pushURL != "" {
			tr += ` --push "` + pushURL + `"`
			if apiKey != "" {
				tr += ` --api-key "` + apiKey + `"`
			}
		}
		if err := runSchtasks("/create", "/tn", taskName, "/tr", tr, "/sc", "minute", "/mo", "3", "/f"); err != nil {
			fail(quiet, "安装计划任务失败: %v", err)
		}
		if !quiet {
			fmt.Println("已安装计划任务", taskName, "(每 3 分钟)")
			if pushURL == "" {
				fmt.Println("注意：未带 --push，计划任务只刷新本机 device-token.txt，不会自动同步到路由器。")
			}
		}
	}

	if !quiet {
		fmt.Printf("device token ok: len=%d (channel=%d, product=%s %s, variant=%s)\n",
			len(tok), inst.Channel, inst.Product, inst.Version, inst.Variant)
		fmt.Println("文件:", outPath)
		fmt.Println("请在 LuCI「设置 → 设备令牌」上传该文件并点击「校验活性」，然后对失效 CN 号重新 OAuth 登录。")
		if pushURL != "" {
			fmt.Println("已推送到网关:", pushURL)
		}
		msg := fmt.Sprintf("令牌生成成功：len=%d (channel=%d, %s %s)\n文件：%s\n",
			len(tok), inst.Channel, inst.Product, inst.Version, outPath)
		if pushURL != "" {
			msg += "已自动推送到网关：" + pushURL + "\n"
		} else {
			msg += "请在 LuCI「设置 → 设备令牌」上传该文件并点击「校验活性」，\n然后对失效 CN 号重新 OAuth 登录。\n"
		}
		if installTask {
			msg += "\n已安装每 3 分钟自动运行的计划任务。"
		}
		messageBox("wb2api device_helper", msg)
	}
}
