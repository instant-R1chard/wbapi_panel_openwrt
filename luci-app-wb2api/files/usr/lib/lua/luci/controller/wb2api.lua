-- LuCI controller for WorkBuddy2API gateway.
-- All calls to the gateway panel are made server-side from the router,
-- using the API key stored in /etc/wb2api/config.json. The browser never
-- needs the key (except on the settings page where it is explicitly shown).

local uci   = require "luci.model.uci".cursor()
local http  = require "luci.http"
local sys   = require "luci.sys"
local json  = require "luci.jsonc"
local nixio = require "nixio"

local CONFIG_FILE = "/etc/wb2api/config.json"
local TEMPLATE    = "/usr/share/wb2api/config.example.json"
local INIT        = "/etc/init.d/wb2api"
local APP_DIR     = "/etc/wb2api"

local function respond(obj, status)
	http.status(status or 200)
	http.header("Content-Type", "application/json; charset=utf-8")
	http.header("Cache-Control", "no-store")
	http.write(json.stringify(obj or {}))
end

local function fail(msg, status)
	respond({ error = msg, ok = false }, status or 500)
end

-- Minimal HTTP/1.0 client on top of nixio (always available in LuCI).
-- HTTP/1.0 keeps the response body close-delimited: no chunked decoding needed.
local function send_all(sock, data)
	local pos = 1
	while pos <= #data do
		local n, err = sock:send(data:sub(pos))
		if not n or n <= 0 then return nil, err or "send failed" end
		pos = pos + n
	end
	return true
end

local function decode_chunked(raw)
	local out, pos = {}, 1
	while true do
		local e = raw:find("\r\n", pos, true)
		if not e then break end
		local size = tonumber(raw:sub(pos, e - 1):match("^%x+"), 16)
		if not size or size == 0 then break end
		out[#out + 1] = raw:sub(e + 2, e + 1 + size)
		pos = e + 2 + size + 2
	end
	return table.concat(out)
end

local function http_request(method, host, port, path, headers, body)
	local sock = nixio.socket("inet", "stream")
	if not sock then return nil, "socket() failed" end
	if not sock:connect(host, tonumber(port) or 7863) then
		sock:close()
		return nil, "无法连接网关 " .. host .. ":" .. port
	end

	local lines = {
		method .. " " .. path .. " HTTP/1.0",
		"Host: " .. host .. ":" .. port,
		"Connection: close",
		"User-Agent: luci-app-wb2api/1.0",
		"Accept: application/json"
	}
	for k, v in pairs(headers or {}) do
		lines[#lines + 1] = k .. ": " .. tostring(v)
	end
	if body then
		lines[#lines + 1] = "Content-Length: " .. #body
	end
	local request = table.concat(lines, "\r\n") .. "\r\n\r\n" .. (body or "")
	local ok, err = send_all(sock, request)
	if not ok then sock:close(); return nil, err end

	local parts = {}
	while true do
		local chunk, cerr = sock:recv(8192)
		if not chunk or chunk == "" then break end
		parts[#parts + 1] = chunk
	end
	sock:close()

	local raw = table.concat(parts)
	local sep = raw:find("\r\n\r\n", 1, true)
	if not sep then return nil, "网关返回了无效响应" end
	local head = raw:sub(1, sep - 1)
	local payload = raw:sub(sep + 4)
	if head:lower():find("chunked", 1, true) then payload = decode_chunked(payload) end
	local status = tonumber(head:match("HTTP/%d%.%d%s+(%d+)")) or 0
	return payload, status
end

local function read_config()
	local f = io.open(CONFIG_FILE, "r")
	if not f then return nil end
	local txt = f:read("*a")
	f:close()
	return json.parse(txt or "")
end

local function write_config(cfg)
	local f = io.open(CONFIG_FILE, "w")
	if not f then return nil, "无法写入 " .. CONFIG_FILE end
	f:write(json.stringify(cfg, true))
	f:close()
	return true
end

local function ensure_config()
	if read_config() then return true end
	local t = io.open(TEMPLATE, "r")
	if not t then return nil, "缺少配置模板 " .. TEMPLATE end
	local txt = t:read("*a")
	t:close()
	if not txt then return nil, "配置模板为空" end
	local cfg = json.parse(txt)
	if not cfg then return nil, "配置模板不是合法 JSON" end
	cfg.listen = cfg.listen or "0.0.0.0:7863"
	cfg.api_key = cfg.api_key or ""
	cfg.auth_dir = cfg.auth_dir or (APP_DIR .. "/auths")
	cfg.state_file = cfg.state_file or (APP_DIR .. "/data/state.json")
	return write_config(cfg)
end

-- Call a /panel/api endpoint. Returns parsed table, status code, raw body.
local function panel_call(method, path, payload, content_type)
	local cfg = read_config() or {}
	local listen = cfg.listen or uci:get("wb2api", "main", "listen") or "0.0.0.0:7863"
	local host, port = listen:match("^%s*(.-)%s*:(%d+)%s*$")
	if not host or host == "" or host == "0.0.0.0" or host == "::" or host == "*" then
		host = "127.0.0.1"
	end
	local headers = {}
	local key = cfg.api_key or ""
	if key == "" then key = uci:get("wb2api", "main", "api_key") or "" end
	if key ~= "" then headers["Authorization"] = "Bearer " .. key end

	local body
	if payload ~= nil then
		body = type(payload) == "string" and payload or json.stringify(payload)
		headers["Content-Type"] = content_type or "application/json"
	end

	local raw, status = http_request(method, host, port, path, headers, body)
	if not raw then return nil, 0, nil end
	local parsed = nil
	if raw ~= "" then pcall(function() parsed = json.parse(raw) end) end
	return parsed, status, raw
end

local function is_running()
	return sys.call("pidof wb2api >/dev/null 2>&1") == 0
end

local function app_url(path)
	return luci.dispatcher.build_url("admin/services/wb2api" .. (path or ""))
end

function index()
	entry({ "admin", "services", "wb2api" }, template("wb2api/dashboard"), _("WB2API 网关"), 60)
	entry({ "admin", "services", "wb2api", "settings" }, template("wb2api/settings"), _("设置"), 10)
	entry({ "admin", "services", "wb2api", "api", "status" }, call("api_status"))
	entry({ "admin", "services", "wb2api", "api", "overview" }, call("api_overview"))
	entry({ "admin", "services", "wb2api", "api", "logs" }, call("api_logs"))
	entry({ "admin", "services", "wb2api", "api", "login_start" }, call("api_login_start"))
	entry({ "admin", "services", "wb2api", "api", "login_poll" }, call("api_login_poll"))
	entry({ "admin", "services", "wb2api", "api", "add_apikey" }, call("api_add_apikey"))
	entry({ "admin", "services", "wb2api", "api", "import" }, call("api_import"))
	entry({ "admin", "services", "wb2api", "api", "service" }, call("api_service"))
	entry({ "admin", "services", "wb2api", "api", "config" }, call("api_config"))
	entry({ "admin", "services", "wb2api", "api", "config_save" }, call("api_config_save"))
end

function api_status()
	local cfg = read_config() or {}
	local ov = panel_call("GET", "/panel/api/overview")
	respond({
		ok = true,
		running = is_running(),
		enabled = (uci:get("wb2api", "main", "enabled") or "1") ~= "0",
		version = ov and ov.version or nil,
		uptime_sec = ov and ov.uptime_sec or 0,
		auth_required = ov and ov.auth_required or (cfg.api_key ~= ""),
		listen = cfg.listen or "",
		panel_path = "/panel/"
	})
end

-- Sum credits per realm the same way the upstream panel does.
local function credits_summary(accounts, total, cn, global)
	local function bucket(a)
		local raw = a and a.credits_expiry_buckets or {}
		local out = {}
		for _, b in ipairs(raw) do
			local d = tostring(b.date or ""):sub(1, 10)
			local n = tonumber(b.remain) or 0
			if d ~= "" and n > 0 then out[#out + 1] = { date = d, remain = n } end
		end
		if #out > 0 then return out end
		local e = a and a.credits_earliest_expiry
		local remain = tonumber(a and a.credits_earliest_remaining) or 0
		if e and remain > 0 then
			out[1] = { date = tostring(e):sub(1, 10), remain = remain }
		end
		return out
	end

	local today = os.date("!%Y-%m-%d", os.time() + 8 * 3600)
	local limit = os.date("!%Y-%m-%d", os.time() + 8 * 3600 + 7 * 86400)

	for _, a in ipairs(accounts or {}) do
		local rem = math.max(0, tonumber(a.credits) or 0)
		local tgt = (a.realm == "global") and global or cn
		tgt.rem = tgt.rem + rem
		tgt.count = tgt.count + 1
		total.rem = total.rem + rem
		total.count = total.count + 1
		if tonumber(a.credits_total) == -1 then
			tgt.unlimited = tgt.unlimited + 1
			total.unlimited = total.unlimited + 1
		end
		for _, b in ipairs(bucket(a)) do
			if b.date >= today and b.date <= limit then
				tgt.exp7 = tgt.exp7 + b.remain
				total.exp7 = total.exp7 + b.remain
			end
		end
	end
	return { total = total, cn = cn, global = global }
end

function api_overview()
	local ov = panel_call("GET", "/panel/api/overview")
	if not ov then fail("网关未运行或无法连接，请检查服务状态", 503); return end
	local mk = function() return { rem = 0, count = 0, exp7 = 0, unlimited = 0 } end
	respond({
		ok = true,
		version = ov.version,
		uptime_sec = ov.uptime_sec,
		total = ov.total, healthy = ov.healthy, cooling = ov.cooling,
		paused = ov.paused, disabled = ov.disabled,
		accounts = ov.accounts or {},
		credits = credits_summary(ov.accounts or {}, mk(), mk(), mk())
	})
end

function api_logs()
	local d = panel_call("GET", "/panel/api/logs")
	if not d then fail("无法读取日志：网关未运行", 503); return end
	respond({ ok = true, entries = d.entries or {}, archive_error = d.archive_error })
end

function api_login_start()
	local site = http.formvalue("site") or "cn"
	if site ~= "cn" and site ~= "intl" and site ~= "workbuddy" then site = "cn" end
	local d, status = panel_call("POST", "/panel/api/login/start", { site = site })
	if not d then fail("发起授权失败：网关未运行", 503); return end
	respond({ ok = d.ok ~= false, url = d.url, state = d.state, message = d.error or d.message, gateway_status = status })
end

function api_login_poll()
	local state = http.formvalue("state") or ""
	if state == "" then fail("缺少 state", 400); return end
	local d = panel_call("GET", "/panel/api/login/poll?state=" .. luci.http.urlencode(state))
	if not d then fail("轮询失败：网关未运行", 503); return end
	respond({ ok = true, done = d.done == true, fatal = d.fatal == true,
		message = d.message, uid = d.uid, credits = d.credits })
end

function api_add_apikey()
	local token = http.formvalue("access_token") or ""
	if token == "" then fail("请填写 API Key", 400); return end
	local body = { access_token = token, nickname = http.formvalue("nickname") or "", uid = http.formvalue("uid") or "" }
	local d, status = panel_call("POST", "/panel/api/accounts/add_apikey", body)
	if not d then fail("添加失败：网关未运行", 503); return end
	respond({ ok = d.ok == true, uid = d.uid, message = d.error or "已添加", gateway_status = status })
end

function api_import()
	local text = http.formvalue("text") or ""
	if text == "" then fail("请粘贴账号 JSON", 400); return end
	local boundary = "----wb2api" .. tostring(os.time()) .. tostring(math.random(100000, 999999))
	local body = "--" .. boundary .. "\r\n"
		.. "Content-Disposition: form-data; name=\"file\"; filename=\"accounts.json\"\r\n"
		.. "Content-Type: application/json\r\n\r\n"
		.. text .. "\r\n--" .. boundary .. "--\r\n"
	local d, status = panel_call("POST", "/panel/api/import/cockpit", body,
		"multipart/form-data; boundary=" .. boundary)
	if not d then fail("导入失败：网关未运行", 503); return end
	respond({ ok = status >= 200 and status < 300, data = d, message = d.error, gateway_status = status })
end

function api_service()
	local action = http.formvalue("action") or ""
	if action ~= "start" and action ~= "stop" and action ~= "restart" then
		fail("非法操作", 400); return
	end
	sys.call(INIT .. " " .. action .. " >/dev/null 2>&1")
	respond({ ok = true, action = action, running = is_running() })
end

function api_config()
	local ok, err = ensure_config()
	if not ok then fail(err or "配置不可用", 500); return end
	local cfg = read_config() or {}
	respond({
		ok = true,
		listen = cfg.listen or "",
		api_key = cfg.api_key or "",
		auth_dir = cfg.auth_dir or "",
		state_file = cfg.state_file or "",
		enabled = (uci:get("wb2api", "main", "enabled") or "1") ~= "0",
		running = is_running()
	})
end

function api_config_save()
	local listen = (http.formvalue("listen") or ""):match("^%s*(.-)%s*$")
	if not listen:match("^[^:]+:%d+$") then fail("监听地址格式应为 地址:端口，例如 0.0.0.0:7863", 400); return end
	local api_key = (http.formvalue("api_key") or ""):match("^%s*(.-)%s*$")
	if api_key ~= "" and not api_key:match("^[%w%-_%.]+$") then fail("API 密钥只能包含字母、数字、- _ .", 400); return end
	local enabled = http.formvalue("enabled") == "1" and "1" or "0"

	local ok, err = ensure_config()
	if not ok then fail(err or "配置不可用", 500); return end
	local cfg = read_config()
	cfg.listen = listen
	cfg.api_key = api_key
	cfg.auth_dir = cfg.auth_dir or (APP_DIR .. "/auths")
	cfg.state_file = cfg.state_file or (APP_DIR .. "/data/state.json")
	local wok, werr = write_config(cfg)
	if not wok then fail(werr, 500); return end

	uci:set("wb2api", "main", "listen", listen)
	uci:set("wb2api", "main", "api_key", api_key)
	uci:set("wb2api", "main", "enabled", enabled)
	uci:commit("wb2api")

	if enabled == "0" and is_running() then
		sys.call(INIT .. " stop >/dev/null 2>&1")
	elseif enabled == "1" and (http.formvalue("restart") == "1" or not is_running()) then
		sys.call(INIT .. " restart >/dev/null 2>&1")
	end

	respond({ ok = true, running = is_running(), message = "配置已保存" })
end
