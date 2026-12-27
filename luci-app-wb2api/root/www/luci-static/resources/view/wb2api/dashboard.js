'use strict';
'require view';
'require ui';
'require rpc';

var callStatus = rpc.declare({ object: 'luci.wb2api', method: 'status' });
var callOverview = rpc.declare({ object: 'luci.wb2api', method: 'overview' });
var callDashboardPoll = rpc.declare({ object: 'luci.wb2api', method: 'dashboard_poll' });
var callLogs = rpc.declare({ object: 'luci.wb2api', method: 'logs' });
var callService = rpc.declare({ object: 'luci.wb2api', method: 'service', params: ['action'] });
var callConfigFull = rpc.declare({ object: 'luci.wb2api', method: 'config_full' });
var callConfigSaveFull = rpc.declare({
	object: 'luci.wb2api', method: 'config_save_full',
	params: ['listen', 'checkin_enabled', 'travel_enabled', 'keepalive_enabled', 'activity_enabled', 'web_activity_enabled',
		'checkin_hours', 'travel_hours', 'keepalive_hours', 'activity_hours', 'keepalive_refresh_window',
		'alerting_enabled', 'webhook_url']
});
var callBridgeConfig = rpc.declare({ object: 'luci.wb2api', method: 'bridge_config' });
var callBridgeSave = rpc.declare({
	object: 'luci.wb2api', method: 'bridge_save',
	params: ['type', 'app_token', 'uids', 'topic_ids', 'target_url', 'listen', 'content_type', 'notify_types']
});
var callBridgeService = rpc.declare({ object: 'luci.wb2api', method: 'bridge_service', params: ['action'] });
var callBootSet = rpc.declare({ object: 'luci.wb2api', method: 'boot_set', params: ['enabled'] });
var callUpdateConfig = rpc.declare({ object: 'luci.wb2api', method: 'update_config' });
var callUpdateConfigSave = rpc.declare({
	object: 'luci.wb2api', method: 'update_config_save', params: ['proxy', 'repo']
});
var callUpdateCheck = rpc.declare({ object: 'luci.wb2api', method: 'update_check' });
var callUpdateDownload = rpc.declare({ object: 'luci.wb2api', method: 'update_download' });
var callDeviceTokenStatus = rpc.declare({ object: 'luci.wb2api', method: 'device_token_status' });
var callDeviceTokenSet = rpc.declare({ object: 'luci.wb2api', method: 'device_token_set', params: ['content'] });
var callDeviceTokenClear = rpc.declare({ object: 'luci.wb2api', method: 'device_token_clear' });
var callDeviceTokenCheck = rpc.declare({ object: 'luci.wb2api', method: 'device_token_check' });
var callUpdateInstall = rpc.declare({ object: 'luci.wb2api', method: 'update_install', params: ['dir'] });

var fmt = function(v) {
	return (v === null || v === undefined || v === '') ? '—' : Number(v).toLocaleString('zh-CN');
};

function poolSummary(accounts) {
	var s = { total: 0, healthy: 0, cooling: 0, paused: 0, disabled: 0 };
	(accounts || []).forEach(function(a) {
		if (!a) return;
		s.total++;
		if (a.disabled) s.disabled++;
		else if (a.paused) s.paused++;
		else if (a.cooling_until || a.cooldown_until) s.cooling++;
		else s.healthy++;
	});
	return s;
}

function creditSummary(accounts) {
	var out = { total: { rem: 0, count: 0, exp7: 0, unlimited: 0 }, cn: { rem: 0, count: 0, exp7: 0, unlimited: 0 }, global: { rem: 0, count: 0, exp7: 0, unlimited: 0 } };
	var pad = function(n) { return n < 10 ? '0' + n : '' + n; };
	var now = new Date();
	var today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
	var lim = new Date(now.getTime() + 7 * 24 * 3600 * 1000);
	var limit = lim.getFullYear() + '-' + pad(lim.getMonth() + 1) + '-' + pad(lim.getDate());
	var buckets = function(a) {
		var raw = (a && a.credits_expiry_buckets) || [];
		var res = [];
		for (var i = 0; i < raw.length; i++) {
			var d = String(raw[i].date || '').slice(0, 10);
			var n = Number(raw[i].remain) || 0;
			if (d && n > 0) res.push({ date: d, remain: n });
		}
		if (res.length) return res;
		var e = a && a.credits_earliest_expiry;
		var rem = Number(a && a.credits_earliest_remaining) || 0;
		if (e && rem > 0) res.push({ date: String(e).slice(0, 10), remain: rem });
		return res;
	};
	(accounts || []).forEach(function(a) {
		if (!a) return;
		var b = (a.realm === 'global') ? out.global : out.cn;
		var rem = Math.max(0, Number(a.credits) || 0);
		b.rem += rem; out.total.rem += rem;
		b.count++; out.total.count++;
		if (Number(a.credits_total) === -1) { b.unlimited++; out.total.unlimited++; }
		buckets(a).forEach(function(x) {
			if (x.date >= today && x.date <= limit) { b.exp7 += x.remain; out.total.exp7 += x.remain; }
		});
	});
	return out;
}

function statCard(label, value, sub) {
	return E('div', { 'class': 'wb2-card' }, [
		E('div', { 'class': 'wb2-label' }, [ label ]),
		E('div', { 'class': 'wb2-value' }, [ value ]),
		E('div', { 'class': 'wb2-sub' }, [ sub ])
	]);
}

/* 全部使用 LuCI bootstrap 主题的语义 CSS 变量，
 * 浅色/深色由 :root[data-darkmode="true"] 自动切换，无需硬编码颜色。
 * 每个 var() 带中性兜底：非 bootstrap 主题下退回继承色，不会白底白字。 */
var STYLE = [
	'.wb2-tabs{display:flex;gap:0;border-bottom:1px solid var(--border-color,currentColor);margin:10px 0 16px}' +
	'.wb2-tab{padding:8px 18px;color:var(--text-color-medium,currentColor);text-decoration:none;border-bottom:2px solid transparent}' +
	'.wb2-tab.active{color:var(--text-color-high,currentColor);border-bottom-color:var(--primary-color-medium,#4da3ff);font-weight:600}' +
	'.wb2-grid{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:12px}' +
	'.wb2-card{flex:1 1 200px;background:var(--background-color-low,transparent);border:1px solid var(--border-color,currentColor);border-radius:8px;padding:14px 16px;min-width:180px}' +
	'.wb2-label{font-size:12px;color:var(--text-color-medium,currentColor)}' +
	'.wb2-value{font-size:30px;font-weight:600;color:var(--text-color-high,currentColor);margin:6px 0}' +
	'.wb2-sub{font-size:12px;color:var(--text-color-medium,currentColor)}' +
	'.wb2-actions{margin:6px 0;display:flex;gap:8px;flex-wrap:wrap}' +
	'.wb2-pool-tags{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}' +
	'.wb2-tag{background:var(--background-color-low,transparent);border:1px solid var(--border-color,currentColor);border-radius:6px;padding:6px 12px;font-size:13px;color:var(--text-color-high,currentColor)}' +
	'.wb2-table{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px}' +
	'.wb2-table th{text-align:left;color:var(--text-color-medium,currentColor);font-weight:400;border-bottom:1px solid var(--border-color,currentColor);padding:8px}' +
	'.wb2-table td{border-bottom:1px solid var(--border-color,currentColor);padding:8px;color:var(--text-color-high,currentColor)}' +
	'.wb2-pill{display:inline-block;background:var(--success-color-low,transparent);color:var(--success-color-high,inherit);border-radius:10px;padding:2px 10px;font-size:12px}' +
	'.wb2-pill.warn{background:var(--background-color-low,transparent);color:var(--warn-color-high,inherit)}' +
	'.wb2-pill.off{background:var(--error-color-low,transparent);color:var(--error-color-high,inherit)}' +
	'.wb2-log{background:var(--background-color-low,transparent);color:var(--text-color-medium,currentColor);border:1px solid var(--border-color,currentColor);border-radius:6px;padding:10px;max-height:420px;overflow:auto;font-size:12px;line-height:1.5}' +
	'.wb2-field{margin:6px 0}.wb2-field label{display:inline-block;width:140px;color:var(--text-color-high,currentColor);vertical-align:middle}' +
	'.wb2-field input[type=text],.wb2-field input[type=password],.wb2-field input[type=number],.wb2-field select{background:var(--background-color-medium,transparent);color:var(--text-color-high,currentColor);border:1px solid var(--border-color,currentColor);border-radius:4px;padding:4px 8px}' +
	'.wb2-hint{font-size:12px;color:var(--text-color-medium,currentColor);margin-left:148px}' +
	'.wb2-sep{border-top:1px solid var(--border-color,currentColor);margin:14px 0 10px;padding-top:8px;color:var(--text-color-medium,currentColor);font-size:12px}' +
	/* webhook 区：统一网格，label 固定宽，输入框统一宽，hint 在下方 */
	'.wb2-form{display:grid;grid-template-columns:110px minmax(0,1fr);gap:8px 12px;align-items:center;margin:8px 0}' +
	'.wb2-form label{color:var(--text-color-high,currentColor);font-size:13px}' +
	'.wb2-form input,.wb2-form select{width:100%;box-sizing:border-box}' +
	'.wb2-form .wb2-hint{margin:3px 0 0;display:block;font-size:11px}' +
	'.wb2-form-wide{grid-column:1 / -1}' +
	'.wb2-form-btns{display:flex;gap:8px;align-items:center;flex-wrap:wrap}' +
	/* 操作行右对齐，与 OpenWrt 的「保存并应用」一致 */
	'.wb2-actions-right{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin:8px 0}' +
	/* 更新区卡片化 */
	'.wb2-update{background:var(--background-color-low,transparent);border:1px solid var(--border-color,currentColor);border-radius:8px;padding:12px 14px;margin:8px 0}' +
	'.wb2-update-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:6px 0}' +
	'.wb2-update-row label{min-width:88px;color:var(--text-color-high,currentColor);font-size:13px}' +
	'.wb2-update-row input{flex:1;min-width:200px}' +
	'.wb2-version{margin:10px 0;padding:8px 10px;border-left:3px solid var(--primary-color-medium,#4da3ff);background:var(--background-color-medium,transparent);font-size:13px;line-height:1.7}' +
	'.wb2-version .up{color:var(--success-color-high,inherit)}' +
	/* 更新操作日志：单行动态更新 */
	'.wb2-update-log{margin:8px 0 0;padding:6px 10px;border:1px solid var(--border-color,currentColor);border-radius:4px;background:var(--background-color-medium,transparent);font-size:12px;line-height:1.5;color:var(--text-color-high,currentColor);min-height:18px}' +
	/* 鸣谢居中 */
	'.wb2-credit{text-align:center;line-height:1.9;margin:8px 0}' +
	'.wb2-credit a{margin-left:4px}'
].join('');

return view.extend({
	load: function() {
		// 一次 dashboard_poll 拿 status+overview（原来 status+overview 各打一次网关），
		// logs 单独首次加载，之后不再随轮询反复调用（logread 会拖慢单线程 rpcd）。
		return Promise.all([ callDashboardPoll(), callLogs(), callConfigFull(), callBridgeConfig() ]);
	},

	render: function(data) {
		var pollData = data[0] || {};
		var status = pollData.status || {};
		var overview = pollData.overview || {};
		var logs = data[1] || {};
		var cfgData = data[2] || {};
		var bridge = data[3] || {};
		var cfg = cfgData.config || {};

		var tabs = [
			{ id: 'status', title: _('服务状态') },
			{ id: 'credits', title: _('积分概览') },
			{ id: 'settings', title: _('设置') }
		];
		var tabBar = E('div', { 'class': 'wb2-tabs' });
		var panes = {};
		tabs.forEach(function(t, i) {
			var a = E('a', { 'href': 'javascript:void(0)', 'class': 'wb2-tab' + (i === 0 ? ' active' : '') }, [ t.title ]);
			a.onclick = function() {
				tabs.forEach(function(x) { panes[x.id].style.display = 'none'; });
				Array.prototype.forEach.call(tabBar.children, function(el) { el.classList.remove('active'); });
				a.classList.add('active');
				panes[t.id].style.display = 'block';
			};
			tabBar.appendChild(a);
			panes[t.id] = E('div', { 'class': 'wb2-pane', 'style': i === 0 ? '' : 'display:none' });
		});

		/* pane 1 */
		var runBtn = E('button', { 'class': 'btn cbi-button-apply', 'id': 'wb2-run-btn' }, [ '—' ]);
		runBtn.onclick = function() { doService(runBtn.getAttribute('data-running') === '1' ? 'stop' : 'start'); };
		var statusCards = E('div', { 'class': 'wb2-grid' }, [
			statCard(_('运行状态'), '—', ''),
			statCard(_('监听地址'), status.listen || '—', ''),
			statCard(_('账号池'), '—', '')
		]);
		statusCards.children[0].querySelector('.wb2-value').id = 'wb2-run';
		statusCards.children[0].querySelector('.wb2-sub').id = 'wb2-ver';
		statusCards.children[1].querySelector('.wb2-sub').id = 'wb2-auth';
		statusCards.children[2].querySelector('.wb2-value').id = 'wb2-pool';
		statusCards.children[2].querySelector('.wb2-sub').id = 'wb2-pool-detail';
		panes.status.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('服务状态') ]), statusCards,
			E('div', { 'class': 'wb2-actions' }, [ runBtn, E('button', { 'class': 'btn', 'click': openPanel }, [ _('访问 Web 面板') ]) ])
		]));

		/* 运行日志并入服务状态，作为一个板块 */
		var logBox = E('pre', { 'id': 'wb2-logs', 'class': 'wb2-log' }, [ _('加载中…') ]);
		panes.status.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('运行日志') ]),
			E('button', { 'class': 'btn', 'click': refreshLogs }, [ _('刷新') ]), logBox
		]));

		/* pane 3：设置（独立标签页） */
		buildSettings(panes.settings, cfg, cfgData.error, status, bridge, bridge.error);

		/* pane 2 */
		var poolCards = E('div', { 'class': 'wb2-grid' }, [
			statCard(_('账号池状态'), '—', ''), statCard(_('当前可用积分'), '—', '')
		]);
		poolCards.children[0].querySelector('.wb2-value').id = 'wb2-pool-big';
		poolCards.children[0].querySelector('.wb2-sub').id = 'wb2-pool-big-sub';
		poolCards.children[1].querySelector('.wb2-value').id = 'wb2-credit-total';
		poolCards.children[1].querySelector('.wb2-sub').id = 'wb2-credit-exp';
		var realmCards = E('div', { 'class': 'wb2-grid' }, [
			statCard(_('国内版 CN'), '—', ''), statCard(_('国际版 Global'), '—', '')
		]);
		realmCards.children[0].querySelector('.wb2-value').id = 'wb2-credit-cn';
		realmCards.children[0].querySelector('.wb2-sub').id = 'wb2-credit-cn-sub';
		realmCards.children[1].querySelector('.wb2-value').id = 'wb2-credit-global';
		realmCards.children[1].querySelector('.wb2-sub').id = 'wb2-credit-global-sub';
		var poolTags = E('div', { 'class': 'wb2-pool-tags', 'id': 'wb2-pool-tags' });
		var accTable = E('table', { 'class': 'wb2-table', 'id': 'wb2-accounts' }, [
			E('tr', {}, [ E('th', {}, [_('账号')]), E('th', {}, [_('状态')]), E('th', {}, [_('积分')]),
				E('th', {}, [_('成功/失败')]), E('th', {}, [_('在途')]), E('th', {}, [_('用量')]) ])
		]);
		panes.credits.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('账号池与积分') ]), poolCards, poolTags, realmCards, accTable
		]));

		var view = E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ _('WorkBuddy2API 网关') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('服务状态 / 积分概览 / 设置') ]),
			tabBar, panes.status, panes.credits, panes.settings
		]);
		view.appendChild(E('style', {}, [ STYLE ]));

		renderStatus(status);
		renderOverview(overview);
		if (logs && logs.error) logBox.textContent = logs.error;
		else renderLogs(logs);

		// 后端状态来自常驻 bridge 写的本地缓存（rpcd 零网络 I/O）。
		// 这里只做展示：缓存的新鲜度用 cache_ts 计算，stale 时提示但不卡住。
		function applyPoll(d) {
			if (!d || !d.status) return;
			renderStatus(d.status);
			if (!d.busy) renderOverview(d.overview || {});
			var t = document.getElementById('wb2-ver');
			if (!t) return;
			if (d.busy) {
				t.textContent = _('网关繁忙（正在处理外部 API 请求）');
			} else if (d.cache && d.stale) {
				t.textContent += ' · ' + _('状态采集延迟');
			} else if (d.cache && d.cache_ts) {
				var age = Math.max(0, Math.floor(Date.now() / 1000) - d.cache_ts);
				t.textContent += ' · ' + _('数据更新于 ') + age + _(' 秒前');
			}
		}
		var self = this;
		applyPoll(pollData);
		// 使用原生定时器，避免 LuCI 版本差异或变量遮蔽导致 poll.add is not a function
		self.pollTimer = window.setInterval(function() {
			callDashboardPoll().then(applyPoll);
		}, 10000);
		this.onremove = function() { window.clearInterval(self.pollTimer); };

		return view;
	}
});

function renderStatus(d) {
	var run = document.getElementById('wb2-run');
	if (!run) return;
	run.textContent = d.running ? _('运行中') : _('已停止');
	run.style.color = d.running ? 'var(--success-color-high)' : 'var(--error-color-high)';
	var ver = document.getElementById('wb2-ver');
	if (ver) {
		var up = '';
		if (d.uptime_sec) {
			var days = d.uptime_sec / 86400;
			up = _('已运行 ') + (days < 1 ? days.toFixed(1) : Math.floor(days)) + _(' 天');
		}
		ver.textContent = (d.version ? _('版本 ') + d.version + ' · ' : '') + up;
	}
	var btn = document.getElementById('wb2-run-btn');
	if (btn) {
		btn.textContent = d.running ? _('停止服务') : _('启动服务');
		btn.setAttribute('data-running', d.running ? '1' : '0');
		btn.className = 'btn ' + (d.running ? '' : 'cbi-button-apply');
	}
	var auth = document.getElementById('wb2-auth');
	if (auth) auth.textContent = d.auth_required ? _('已启用 API 密钥鉴权') : _('未设置密钥');
}

function renderOverview(d) {
	var total = document.getElementById('wb2-credit-total');
	if (!total) return;
	if (d.error) { total.textContent = '—'; return; }
	var c = creditSummary(d.accounts);
	var ps = poolSummary(d.accounts);
	var set = function(id, v) { var e = document.getElementById(id); if (e) e.textContent = v; };
	set('wb2-pool-big', fmt(ps.total) + _(' 个账号'));
	set('wb2-pool-big-sub', _('可用 ') + ps.healthy + ' · ' + _('冷却 ') + ps.cooling + ' · ' + _('暂停 ') + ps.paused + ' · ' + _('禁用 ') + ps.disabled);
	set('wb2-pool', fmt(ps.total) + _(' 个账号'));
	set('wb2-pool-detail', _('可用 ') + ps.healthy + ' · ' + _('冷却 ') + ps.cooling + ' · ' + _('暂停 ') + ps.paused + ' · ' + _('禁用 ') + ps.disabled);
	set('wb2-credit-total', fmt(c.total.rem));
	set('wb2-credit-exp', _('7 日内到期 ') + fmt(c.total.exp7) + (c.total.unlimited ? _(' · 不限量 ') + c.total.unlimited : ''));
	set('wb2-credit-cn', fmt(c.cn.rem));
	set('wb2-credit-cn-sub', c.cn.count + _(' 个账号 · 7 日内到期 ') + fmt(c.cn.exp7));
	set('wb2-credit-global', fmt(c.global.rem));
	set('wb2-credit-global-sub', c.global.count + _(' 个账号 · 7 日内到期 ') + fmt(c.global.exp7));

	var tags = document.getElementById('wb2-pool-tags');
	if (tags) {
		tags.innerHTML = '';
		[ [_('可用'), ps.healthy], [_('冷却'), ps.cooling], [_('暂停'), ps.paused], [_('禁用'), ps.disabled] ].forEach(function(x) {
			tags.appendChild(E('span', { 'class': 'wb2-tag' }, [ x[0] + ': ' + x[1] ]));
		});
	}
	var t = document.getElementById('wb2-accounts');
	if (t) {
		while (t.children.length > 1) t.removeChild(t.lastElementChild);
		(d.accounts || []).forEach(function(a) {
			var st = a.disabled ? _('禁用') : a.paused ? _('暂停') : (a.cooling_until || a.cooldown_until) ? _('冷却') : _('可用');
			var cls = a.disabled ? 'wb2-pill off' : (a.paused || a.cooling_until || a.cooldown_until) ? 'wb2-pill warn' : 'wb2-pill';
			var uid = a.nickname || a.uid || '';
			var short = String(a.auth_file || a.uid || '').slice(0, 12);
			t.appendChild(E('tr', {}, [
				E('td', {}, [ E('div', {}, [ uid ]), E('div', { 'class': 'wb2-sub' }, [ short ]) ]),
				E('td', {}, [ E('span', { 'class': cls }, [ st ]) ]),
				E('td', {}, [ fmt(a.credits) ]),
				E('td', {}, [ (a.success_count || 0) + ' / ' + (a.fail_count || 0) ]),
				E('td', {}, [ String(a.in_flight || 0) ]),
				E('td', {}, [ String(a.usage || 0) ])
			]));
		});
	}
}

function renderLogs(d) {
	var box = document.getElementById('wb2-logs');
	if (!box) return;
	if (d && d.error) { box.textContent = d.error; return; }
	var entries = (d && d.entries) || [];
	if (!entries.length) { box.textContent = _('暂无插件日志'); return; }
	// 插件自身日志来自 logread：整行文本在 text 里，无需再拼 ts/level/channel
	if (d && d.source === 'logread') {
		box.textContent = entries.map(function(e) { return e.text || ''; }).join('\n');
	} else {
		box.textContent = entries.map(function(e) {
			var t = e.ts || e.time || '';
			if (typeof t === 'number') { try { t = new Date(t * 1000).toLocaleString('zh-CN'); } catch (x) {} }
			return '[' + t + '] [' + (e.level || '') + '] [' + (e.channel || '') + '] ' + (e.text || e.message || '');
		}).join('\n');
	}
	box.scrollTop = box.scrollHeight;
}

function refreshLogs() { callLogs().then(function(d) { renderLogs(d); }); }

function doService(action) {
	callService(action).then(function(d) {
		ui.addNotification(null, E('p', {}, [ d && d.error ? d.error : _('操作完成：') + action ]));
		return callDashboardPoll().then(function(p) {
			if (!p || !p.status) return;
			renderStatus(p.status);
			if (!p.busy) renderOverview(p.overview || {});
		});
	});
}

function openPanel() {
	callStatus().then(function(d) {
		var m = String(d.listen || '').match(/:(\d+)$/);
		var port = m ? m[1] : '7863';
		if (String(d.listen || '').indexOf('127.0.0.1') === 0) {
			ui.addNotification(null, E('p', {}, [ _('当前监听 127.0.0.1，请在设置中改为 0.0.0.0:') + port ]));
			return;
		}
		window.open('http://' + window.location.hostname + ':' + port + '/panel/', '_blank');
	});
}

function buildSettings(host, cfg, err, status, bridge, bridgeErr) {
	var sched = cfg.schedule || {};
	var alert = cfg.alerting || {};

	/* 开机自启 */
	var bootCb = E('input', { 'type': 'checkbox', 'checked': status.enabled === true || status.enabled === '1' });
	var bootMsg = E('span', { 'class': 'wb2-sub' });
	bootCb.onchange = function() {
		callBootSet(bootCb.checked ? '1' : '0').then(function(d) {
			bootMsg.textContent = (d && d.error) || (bootCb.checked ? _('已开启开机自启') : _('已关闭开机自启'));
		});
	};
	host.appendChild(E('div', { 'class': 'wb2-sep' }, [ _('启动设置') ]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ bootCb, ' ' + _('开机自动启动网关'), bootMsg ]));

	/* 服务参数 */
	host.appendChild(E('div', { 'class': 'wb2-sep' }, [ _('服务参数（保存后热生效，改端口需重启）') ]));
	var pm = String(cfg.listen || '0.0.0.0:7863').match(/:(\d+)$/);
	var port = pm ? pm[1] : '7863';
	var listenHost = String(cfg.listen || '0.0.0.0:7863').split(':')[0];
	var hostInput = E('input', { 'type': 'text', 'value': listenHost, 'style': 'width:130px' });
	var portInput = E('input', { 'type': 'number', 'value': port, 'min': '1', 'max': '65535', 'style': 'width:90px' });
	var msg = E('span', { 'class': 'wb2-sub' });
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('监听地址') ]), hostInput, ':', portInput ]));

	/* 定时任务：对齐 wb2 面板的 2x2 网格 */
	host.appendChild(E('div', { 'class': 'wb2-sep' }, [ _('定时任务') ]));
	function taskCard(title, key, hoursKey, defHours, extra) {
		var cb = E('input', { 'type': 'checkbox', 'checked': sched[key] === true });
		var h = E('input', { 'type': 'text', 'value': (sched[hoursKey] || defHours).join(','), 'style': 'width:100%;box-sizing:border-box', 'placeholder': '9,21' });
		var kids = [
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px' }, [
				E('span', { 'style': 'font-weight:600;color:var(--text-color-high)' }, [ title ]), cb
			]),
			E('div', { 'class': 'wb2-label' }, [ _('小时（逗号分隔）') ]), h
		];
		if (extra) kids = kids.concat(extra);
		return {
			cb: cb, hours: h,
			node: E('div', { 'class': 'wb2-card', 'style': 'flex:1 1 300px;min-width:280px' }, kids)
		};
	}
	var kaExtra = [];
	var kaWindow = E('input', { 'type': 'text', 'value': sched.keepalive_refresh_window || '720h', 'style': 'width:100%;box-sizing:border-box', 'placeholder': '720h' });
	kaExtra.push(E('div', { 'class': 'wb2-label', 'style': 'margin-top:8px' }, [ _('保活临期窗口（Go 时长）') ]));
	kaExtra.push(kaWindow);
	kaExtra.push(E('div', { 'class': 'wb2-sub' }, [ _('仅刷新剩余有效期不超过该时长的凭证；留空=沿用现值') ]));

	var ci = taskCard(_('自动签到'), 'checkin_enabled', 'checkin_hours', [9, 21]);
	var tr = taskCard(_('猫猫旅行'), 'travel_enabled', 'travel_hours', [9, 21]);
	var ka = taskCard(_('Token 保活'), 'keepalive_enabled', 'keepalive_hours', [22], kaExtra);
	var ac = taskCard(_('活跃上报'), 'activity_enabled', 'activity_hours', [10]);
	var webActCb = E('input', { 'type': 'checkbox', 'checked': sched.web_activity_enabled === true });
	ac.node.appendChild(E('div', { 'style': 'margin-top:8px;display:flex;align-items:center;gap:8px' }, [
		webActCb, E('span', { 'class': 'wb2-sub' }, [ _('国际版网页会话腿（默认关：每日 30 积分靠 /v2/report 即可到账）') ])
	]));
	host.appendChild(E('div', { 'class': 'wb2-grid' }, [ ci.node, tr.node, ka.node, ac.node ]));

	var saveBtn = E('button', { 'class': 'btn cbi-button-apply' }, [ _('保存服务参数') ]);
	saveBtn.onclick = function() {
		msg.textContent = _('保存中…');
		var h = hostInput.value.trim() || '0.0.0.0';
		var pt = portInput.value.trim();
		if (!/^\d+$/.test(pt) || +pt < 1 || +pt > 65535) { msg.textContent = _('端口无效'); return; }
		callConfigSaveFull(
			h + ':' + pt,
			ci.cb.checked ? '1' : '0', tr.cb.checked ? '1' : '0', ka.cb.checked ? '1' : '0',
			ac.cb.checked ? '1' : '0', webActCb.checked ? '1' : '0',
			ci.hours.value, tr.hours.value, ka.hours.value, ac.hours.value,
			kaWindow.value.trim(),
			alert.enabled ? '1' : '0', alert.webhook_url || ''
		).then(function(d) { msg.textContent = (d && d.error) || (d && d.message || _('已保存')); });
	};
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ msg ]));
	host.appendChild(E('div', { 'class': 'wb2-actions-right' }, [ saveBtn ]));

	/* Webhook 桥接 */
	host.appendChild(E('div', { 'class': 'wb2-sep' }, [ _('提醒推送 Webhook 桥接') ]));
	host.appendChild(E('div', { 'class': 'wb2-hint', 'style': 'margin:0 0 10px 0' }, [
		_('网关只发通用 JSON；桥接器转成 wxpusher 等平台格式。保存后网关 webhook 自动指向本机桥接器。')
	]));
	var bType = E('select', {}, [
		E('option', { 'value': 'wxpusher' }, [ 'wxpusher' ]),
		E('option', { 'value': 'raw' }, [ _('原样透传') ])
	]);
	bType.value = bridge.type || 'wxpusher';
	var bListen = E('input', { 'type': 'text', 'value': bridge.listen || '127.0.0.1:7891', 'placeholder': '127.0.0.1:7891' });
	var bApp = E('input', { 'type': 'password', 'value': bridge.app_token || '', 'placeholder': 'AT_xxx' });
	var bUids = E('input', { 'type': 'text', 'value': bridge.uids || '', 'placeholder': 'UID_1,UID_2' });
	var bTopics = E('input', { 'type': 'text', 'value': bridge.topic_ids || '', 'placeholder': '123,456（可选）' });
	var bTarget = E('input', { 'type': 'text', 'value': bridge.target_url || '', 'placeholder': 'https://...（raw 模式用）' });
	var bCt = E('select', {}, [
		E('option', { 'value': '1' }, [ _('文字') ]), E('option', { 'value': '2' }, [ _('HTML') ]), E('option', { 'value': '3' }, [ 'Markdown' ])
	]);
	bCt.value = bridge.content_type || '2';
	var ntCur = String(bridge.notify_types || '');
	var ntDef = ntCur === '' ? ['checkin', 'travel', 'keepalive', 'activity'] : ntCur.split(',');
	var ntBoxes = {};
	var ntChecks = E('div', { 'class': 'wb2-form-btns' });
	[ ['checkin', _('签到')], ['travel', _('旅行')], ['keepalive', _('保活')], ['activity', _('上报')] ].forEach(function(x) {
		var cb = E('input', { 'type': 'checkbox', 'checked': ntCur === '' || ntDef.indexOf(x[0]) >= 0 });
		ntBoxes[x[0]] = cb;
		ntChecks.appendChild(E('span', { 'style': 'margin-right:6px' }, [ cb, ' ' + x[1] ]));
	});
	var bMsg = E('span', { 'class': 'wb2-sub' });
	var bState = E('span', { 'class': 'wb2-sub' }, [ bridge.running ? _('（运行中）') : _('（未运行）') ]);
	var bSave = E('button', { 'class': 'btn cbi-button-apply' }, [ _('保存桥接配置') ]);
	bSave.onclick = function() {
		bMsg.textContent = _('保存中…');
		var nt = [];
		[ 'checkin', 'travel', 'keepalive', 'activity' ].forEach(function(k) { if (ntBoxes[k].checked) nt.push(k); });
		callBridgeSave(bType.value, bApp.value.trim(), bUids.value.trim(), bTopics.value.trim(),
			bTarget.value.trim(), bListen.value.trim(), bCt.value, nt.join(','))
			.then(function(d) { bMsg.textContent = (d && d.error) || (d && d.message || _('已保存')); });
	};
	var bSvc = E('button', { 'class': 'btn', 'id': 'wb2-bridge-btn' }, [ bridge.running ? _('停止桥接器') : _('启动桥接器') ]);
	bSvc.setAttribute('data-running', bridge.running ? '1' : '0');
	bSvc.onclick = function() {
		var running = bSvc.getAttribute('data-running') === '1';
		callBridgeService(running ? 'stop' : 'start').then(function(d) {
			bSvc.textContent = d && d.running ? _('停止桥接器') : _('启动桥接器');
			bSvc.setAttribute('data-running', d && d.running ? '1' : '0');
			bMsg.textContent = (d && d.error) || _('操作完成');
		});
	};
	// 统一网格：label + 控件，hint 在控件下方
	function row(labelText, control, hintText) {
		var box = E('div', {}, [ control ]);
		if (hintText) box.appendChild(E('div', { 'class': 'wb2-hint' }, [ hintText ]));
		return [ E('label', {}, [ labelText ]), box ];
	}
	var bridgeForm = E('div', { 'class': 'wb2-form' });
	row(_('类型'), bType).forEach(function(n) { bridgeForm.appendChild(n); });
	row(_('桥接监听'), bListen, _('桥接器自己的端口，默认 7891；切勿填网关端口')).forEach(function(n) { bridgeForm.appendChild(n); });
	row(_('appToken'), bApp, _('wxpusher 后台 appToken 菜单复制，AT_ 开头')).forEach(function(n) { bridgeForm.appendChild(n); });
	row(_('UID 列表'), bUids, _('逗号分隔；与主题 ID 至少填一个')).forEach(function(n) { bridgeForm.appendChild(n); });
	row(_('主题 ID'), bTopics, _('逗号分隔，可选')).forEach(function(n) { bridgeForm.appendChild(n); });
	row(_('内容类型'), bCt).forEach(function(n) { bridgeForm.appendChild(n); });
	row(_('透传 URL'), bTarget, _('仅 raw 模式需要')).forEach(function(n) { bridgeForm.appendChild(n); });
	bridgeForm.appendChild(E('label', {}, [ _('推送类型') ]));
	bridgeForm.appendChild(E('div', {}, [ ntChecks, E('div', { 'class': 'wb2-hint' }, [ _('只推送勾选的任务通知；健康告警始终推送') ]) ]));
	host.appendChild(bridgeForm);
	host.appendChild(bMsg);
	host.appendChild(E('div', { 'class': 'wb2-actions-right' }, [ bSave, bSvc, bState ]));
	if (err) host.appendChild(E('div', { 'class': 'wb2-sub' }, [ _('网关配置读取失败：') + err ]));
	if (bridgeErr) host.appendChild(E('div', { 'class': 'wb2-sub' }, [ _('桥接配置读取失败：') + bridgeErr ]));

	/* ---------- 设备令牌（X-Device-Token） ---------- */
	host.appendChild(E('div', { 'class': 'wb2-sep' }, [ _('设备令牌（X-Device-Token）') ]));
	var dtStatus = E('div', { 'class': 'wb2-sub' }, [ _('状态读取中…') ]);
	var dtMsg = E('div', { 'class': 'wb2-sub' });
	var dtFile = E('input', { 'type': 'file', 'accept': '.txt,text/plain' });
	var dtText = E('textarea', { 'class': 'cbi-input-textarea',
		'placeholder': _('粘贴 v3: 开头的令牌文本（等同上传 device-token.txt）'),
		'style': 'width:100%;height:60px;margin-top:8px;font-family:monospace' });
	function renderDtStatus(d) {
		if (!d || d.error) { dtStatus.textContent = (d && d.error) || _('读取失败'); return; }
		var g = d.gateway || {};
		var f = d.file || {};
		dtStatus.textContent = (d.active ? _('[活性通过] ') : _('[未就绪] ')) + (d.reason || '') +
			' | ' + _('来源') + ': ' + (g.source || 'none') + ' (' + (g.mode || '-') + ')' +
			' | ' + _('长度') + ': ' + (g.token_len || 0) +
			' | ' + _('前缀') + ': ' + (g.token_prefix || '-') +
			(f.exists ? ' | ' + _('文件') + ': ' + f.len + 'B' : '');
		dtStatus.style.color = d.active ? 'var(--success-color-high)' : 'var(--error-color-high)';
	}
	var dtUpload = E('button', { 'class': 'btn cbi-button-apply' }, [ _('上传并启用') ]);
	dtUpload.onclick = function() {
		var f = dtFile.files && dtFile.files[0];
		if (!f) { dtMsg.textContent = _('请先选择 device-token.txt'); return; }
		var rd = new FileReader();
		rd.onload = function() {
			dtMsg.textContent = _('上传并应用…');
			callDeviceTokenSet(String(rd.result || '')).then(function(d) {
				dtMsg.textContent = (d && d.error) || _('已启用');
				if (d && !d.error) renderDtStatus(d);
			});
		};
		rd.onerror = function() { dtMsg.textContent = _('读取文件失败'); };
		rd.readAsText(f);
	};
	var dtPaste = E('button', { 'class': 'btn' }, [ _('保存粘贴的令牌') ]);
	dtPaste.onclick = function() {
		var t = dtText.value.trim();
		if (!t) { dtMsg.textContent = _('请先粘贴令牌'); return; }
		dtMsg.textContent = _('保存并应用…');
		callDeviceTokenSet(t).then(function(d) {
			dtMsg.textContent = (d && d.error) || _('已保存并生效');
			if (d && !d.error) { renderDtStatus(d); dtText.value = ''; }
		});
	};
	var dtCheck = E('button', { 'class': 'btn' }, [ _('校验活性') ]);
	dtCheck.onclick = function() {
		dtMsg.textContent = _('校验中…');
		callDeviceTokenCheck().then(function(d) {
			renderDtStatus(d);
			dtMsg.textContent = (d && d.reason) || _('校验完成');
		});
	};
	var dtClear = E('button', { 'class': 'btn cbi-button-remove' }, [ _('清除令牌') ]);
	dtClear.onclick = function() {
		callDeviceTokenClear().then(function(d) {
			dtMsg.textContent = (d && d.error) || _('已清除');
			if (d && !d.error) renderDtStatus(d);
		});
	};
	host.appendChild(E('div', { 'class': 'wb2-hint', 'style': 'margin:0 0 8px 0' }, [
		_('CN 账号 401 需要官方 WorkBuddy 桌面端 SDK 生成的 v3: 令牌：在 Windows 用 generate.cjs 生成 device-token.txt 后上传，保存即热生效；上传后需对失效 CN 号重新 OAuth 登录。')
	]));
	host.appendChild(dtFile);
	host.appendChild(E('div', { 'class': 'wb2-actions-right', 'style': 'margin-top:8px' }, [ dtUpload, dtCheck, dtClear ]));
	host.appendChild(dtText);
	host.appendChild(E('div', { 'class': 'wb2-actions-right' }, [ dtPaste ]));
	host.appendChild(dtStatus);
	host.appendChild(dtMsg);
	callDeviceTokenStatus().then(renderDtStatus);

	/* ---------- 更新渠道 ---------- */
	host.appendChild(E('div', { 'class': 'wb2-sep' }, [ _('在线更新') ]));
	var uCard = E('div', { 'class': 'wb2-update' });
	uCard.appendChild(E('div', { 'class': 'wb2-hint', 'style': 'margin:0 0 8px 0' }, [
		_('通过本仓库 GitHub Release 检查更新，下载对应架构的完整包后用 install.sh 一键更新（网关与 LuCI 同时更新）。国内网络建议填 GitHub 代理前缀。')
	]));
	var uProxy = E('input', { 'type': 'text', 'value': '', 'placeholder': 'https://ghproxy.net/', 'style': 'flex:1;min-width:200px' });
	var uLog = E('div', { 'class': 'wb2-update-log' }, [ _('待检查更新') ]);
	var uVerBox = E('div', { 'class': 'wb2-version' }, [ _('当前版本：读取中…') ]);
	var uInfo = null;   // 检查结果
	var uDir = null;    // 下载解压后的临时目录
	var uState = 'idle';

	// 读更新配置（仓库地址固定，无需用户填）
	callUpdateConfig().then(function(d) {
		if (d && !d.error) {
			uProxy.value = d.proxy || '';
			uVerBox.textContent = _('当前版本：网关 ') + (d.wb_ver || '—') + _(' · LuCI ') + (d.luci_ver || '—');
		}
	});

	var uSaveCfg = E('button', { 'class': 'btn' }, [ _('保存代理') ]);
	uSaveCfg.onclick = function() {
		uLog.textContent = _('保存代理设置…');
		callUpdateConfigSave(uProxy.value.trim(), '').then(function(d) {
			uLog.textContent = (d && d.error) || (d && d.message || _('已保存'));
		});
	};

	var uBtn = E('button', { 'class': 'btn cbi-button-apply' }, [ _('检查更新') ]);
	// 更新按钮状态机：idle/check_failed → checking → download → downloading → install → installing → success/failed
	function setUState(st, label) {
		uState = st;
		uBtn.textContent = label;
		var busy = (st === 'checking' || st === 'downloading' || st === 'installing');
		uBtn.disabled = busy;
		uBtn.className = 'btn ' + (st === 'success' ? '' : 'cbi-button-apply');
	}

	function doCheck() {
		setUState('checking', _('检查中…'));
		uLog.textContent = _('正在检查本仓库 Release…');
		callUpdateCheck().then(function(d) {
			if (!d || d.error) {
				setUState('check_failed', _('重新检查'));
				uLog.textContent = _('检查失败：') + (d && d.error || _('未知错误'));
				return;
			}
			uInfo = d;
			uVerBox.innerHTML = '';
			uVerBox.appendChild(E('div', {}, [
				_('当前版本：') + (d.current || '—') + _(' · 最新：') + (d.version || '—') + ' ',
				E('span', { 'class': d.has_update ? 'up' : 'wb2-sub' }, [ d.has_update ? _('[可更新]') : _('[最新]') ])
			]));
			if (d.upstream) uVerBox.appendChild(E('div', { 'class': 'wb2-sub' }, [ _('上游二进制版本：') + d.upstream ]));
			if (d.has_update) {
				setUState('download', _('下载更新'));
				uLog.textContent = _('发现新版本 ') + d.version + _('，点击下载更新包');
			} else {
				setUState('idle', _('检查更新'));
				uLog.textContent = _('已是最新版本');
			}
		}).catch(function(e) {
			setUState('check_failed', _('重新检查'));
			uLog.textContent = _('检查异常：') + (e && e.message || e);
		});
	}

	function doDownload() {
		setUState('downloading', _('下载中…'));
		uLog.textContent = _('正在下载 ') + (uInfo && uInfo.asset || _('更新包')) + _('…');
		callUpdateDownload().then(function(d) {
			if (!d || d.error) {
				setUState('check_failed', _('重新检查'));
				uLog.textContent = _('下载失败：') + (d && d.error || _('未知错误'));
				return;
			}
			uDir = d.dir;
			setUState('install', _('开始更新'));
			uLog.textContent = d.message || _('更新包已就绪，点击开始更新');
		}).catch(function(e) {
			setUState('check_failed', _('重新检查'));
			uLog.textContent = _('下载异常：') + (e && e.message || e);
		});
	}

	function doInstall() {
		setUState('installing', _('更新中…'));
		uLog.textContent = _('正在执行 install.sh，请勿断开…');
		callUpdateInstall(uDir).then(function(d) {
			if (!d || d.error) {
				setUState('failed', _('更新失败'));
				uLog.textContent = _('更新失败：') + (d && d.error || _('未知错误'));
				return;
			}
			setUState('success', _('更新成功'));
			uLog.textContent = _('更新成功，请重启网关与桥接器使新版本生效');
		}).catch(function(e) {
			setUState('failed', _('更新失败'));
			uLog.textContent = _('更新异常：') + (e && e.message || e);
		});
	}

	uBtn.onclick = function() {
		if (uState === 'idle' || uState === 'check_failed' || uState === 'success' || uState === 'failed') doCheck();
		else if (uState === 'download') doDownload();
		else if (uState === 'install') doInstall();
	};

	uCard.appendChild(E('div', { 'class': 'wb2-update-row' }, [
		E('label', {}, [ _('GitHub 代理') ]), uProxy, uSaveCfg, E('span', { 'class': 'wb2-hint' }, [ _('留空=直连') ])
	]));
	uCard.appendChild(uVerBox);
	uCard.appendChild(E('div', { 'class': 'wb2-actions-right' }, [ uBtn ]));
	uCard.appendChild(uLog);
	host.appendChild(uCard);

	host.appendChild(E('div', { 'class': 'wb2-sep' }, [ _('鸣谢') ]));
	host.appendChild(E('div', { 'class': 'wb2-credit' }, [
		_('本插件：'),
		E('a', { 'href': 'https://github.com/instant-R1chard/wbapi_panel_openwrt', 'target': '_blank' }, [ 'instant-R1chard/wbapi_panel_openwrt' ])
	]));
	host.appendChild(E('div', { 'class': 'wb2-credit' }, [
		_('上游网关（二进制来源）：'),
		E('a', { 'href': 'https://github.com/misakano7545/workbuddy2api-panel', 'target': '_blank' }, [ 'misakano7545/workbuddy2api-panel' ])
	]));
}
