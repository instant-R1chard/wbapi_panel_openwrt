'use strict';
'require view';
'require ui';
'require rpc';
'require poll';

var callStatus = rpc.declare({ object: 'luci.wb2api', method: 'status' });
var callOverview = rpc.declare({ object: 'luci.wb2api', method: 'overview' });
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
var callUpdateInstall = rpc.declare({ object: 'luci.wb2api', method: 'update_install', params: ['file'] });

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
	'.wb2-set-toggle{display:block;font-size:13px;color:var(--primary-color-medium,#4da3ff);text-decoration:none;margin:10px 0 6px}' +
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
	'.wb2-sep{border-top:1px solid var(--border-color,currentColor);margin:14px 0 10px;padding-top:8px;color:var(--text-color-medium,currentColor);font-size:12px}'
].join('');

return view.extend({
	load: function() {
		return Promise.all([ callStatus(), callOverview(), callLogs(), callConfigFull(), callBridgeConfig() ]);
	},

	render: function(data) {
		var status = data[0] || {};
		var overview = data[1] || {};
		var logs = data[2] || {};
		var cfgData = data[3] || {};
		var bridge = data[4] || {};
		var cfg = cfgData.config || {};

		var tabs = [
			{ id: 'status', title: _('服务状态') },
			{ id: 'credits', title: _('积分概览') },
			{ id: 'logs', title: _('运行日志') }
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

		var setToggle = E('a', { 'href': 'javascript:void(0)', 'class': 'wb2-set-toggle' }, [ '▸ ' + _('设置') ]);
		var setBody = E('div', { 'style': 'display:none' });
		setToggle.onclick = function() {
			var open = setBody.style.display === 'none';
			setBody.style.display = open ? 'block' : 'none';
			setToggle.textContent = (open ? '▾ ' : '▸ ') + _('设置');
		};
		panes.status.appendChild(E('div', { 'class': 'cbi-section' }, [ setToggle, setBody ]));
		buildSettings(setBody, cfg, cfgData.error, status, bridge, bridge.error);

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

		/* pane 3 */
		var logBox = E('pre', { 'id': 'wb2-logs', 'class': 'wb2-log' }, [ _('加载中…') ]);
		panes.logs.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('运行日志') ]),
			E('button', { 'class': 'btn', 'click': refreshLogs }, [ _('刷新') ]), logBox
		]));

		var view = E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ _('WorkBuddy2API 网关') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('服务状态 / 积分概览 / 运行日志') ]),
			tabBar, panes.status, panes.credits, panes.logs
		]);
		view.appendChild(E('style', {}, [ STYLE ]));

		renderStatus(status);
		renderOverview(overview);
		if (logs && logs.error) logBox.textContent = logs.error;
		else renderLogs(logs);

		var self = this;
		self.pollId = poll.add(function() {
			Promise.all([ callStatus(), callOverview(), callLogs() ]).then(function(d) {
				renderStatus(d[0] || {}); renderOverview(d[1] || {}); renderLogs(d[2] || {});
			});
		}, 5);
		this.onremove = function() { poll.remove(self.pollId); };

		return view;
	}
});

function renderStatus(d) {
	var run = document.getElementById('wb2-run');
	if (!run) return;
	run.textContent = d.running ? _('运行中') : _('已停止');
	run.style.color = d.running ? 'var(--success-color-high)' : 'var(--error-color-high)';
	var ver = document.getElementById('wb2-ver');
	if (ver) ver.textContent = (d.version ? _('版本 ') + d.version + ' · ' : '') + (d.uptime_sec ? _('已运行 ') + Math.floor(d.uptime_sec / 60) + _(' 分钟') : '');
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
	if (!entries.length) { box.textContent = _('暂无日志'); return; }
	box.textContent = entries.map(function(e) {
		var t = e.ts || e.time || '';
		if (typeof t === 'number') { try { t = new Date(t * 1000).toLocaleString('zh-CN'); } catch (x) {} }
		return '[' + t + '] [' + (e.level || '') + '] [' + (e.channel || '') + '] ' + (e.text || e.message || '');
	}).join('\n');
	box.scrollTop = box.scrollHeight;
}

function refreshLogs() { callLogs().then(function(d) { renderLogs(d); }); }

function doService(action) {
	callService(action).then(function(d) {
		ui.addNotification(null, E('p', {}, [ d && d.error ? d.error : _('操作完成：') + action ]));
		return Promise.all([ callStatus(), callOverview() ]).then(function(r) {
			renderStatus(r[0] || {}); renderOverview(r[1] || {});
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
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ saveBtn, msg ]));

	/* Webhook 桥接 */
	host.appendChild(E('div', { 'class': 'wb2-sep' }, [ _('提醒推送 Webhook 桥接') ]));
	host.appendChild(E('div', { 'class': 'wb2-hint', 'style': 'margin:0 0 10px 0' }, [
		_('网关只发通用 JSON；桥接器转成 wxpusher 等平台格式。保存后网关 webhook 自动指向本机桥接器。')
	]));
	var bType = E('select', { 'style': 'width:140px' }, [
		E('option', { 'value': 'wxpusher' }, [ 'wxpusher' ]),
		E('option', { 'value': 'raw' }, [ _('原样透传') ])
	]);
	bType.value = bridge.type || 'wxpusher';
	var bListen = E('input', { 'type': 'text', 'value': bridge.listen || '127.0.0.1:7891', 'style': 'width:150px' });
	var bApp = E('input', { 'type': 'password', 'value': bridge.app_token || '', 'style': 'width:260px', 'placeholder': 'AT_xxx' });
	var bUids = E('input', { 'type': 'text', 'value': bridge.uids || '', 'style': 'width:260px', 'placeholder': 'UID_1,UID_2' });
	var bTopics = E('input', { 'type': 'text', 'value': bridge.topic_ids || '', 'style': 'width:150px', 'placeholder': '123,456' });
	var bTarget = E('input', { 'type': 'text', 'value': bridge.target_url || '', 'style': 'width:300px', 'placeholder': 'https://...' });
	var bCt = E('select', {}, [
		E('option', { 'value': '1' }, [ _('文字') ]), E('option', { 'value': '2' }, [ _('HTML') ]), E('option', { 'value': '3' }, [ 'Markdown' ])
	]);
	bCt.value = bridge.content_type || '2';
	var ntCur = String(bridge.notify_types || '');
	var ntDef = ntCur === '' ? ['checkin', 'travel', 'keepalive', 'activity'] : ntCur.split(',');
	var ntBoxes = {};
	var ntRow = E('div', { 'class': 'wb2-field' });
	ntRow.appendChild(E('label', {}, [ _('推送类型') ]));
	[ ['checkin', _('签到')], ['travel', _('旅行')], ['keepalive', _('保活')], ['activity', _('上报')] ].forEach(function(x) {
		var cb = E('input', { 'type': 'checkbox', 'checked': ntCur === '' || ntDef.indexOf(x[0]) >= 0 });
		ntBoxes[x[0]] = cb;
		ntRow.appendChild(E('span', { 'style': 'margin-right:14px' }, [ cb, ' ' + x[1] ]));
	});
	ntRow.appendChild(E('div', { 'class': 'wb2-sub', 'style': 'margin-left:148px' }, [ _('只推送勾选的任务通知；健康告警始终推送') ]));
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
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('类型') ]), bType ]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('桥接监听') ]), bListen, E('span', { 'class': 'wb2-hint' }, [ _('桥接器自己的端口，默认 7891；切勿填网关端口（网关另在服务参数设置）') ]) ]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('appToken') ]), bApp ]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('UID 列表') ]), bUids, E('span', { 'class': 'wb2-hint' }, [ _('逗号分隔') ]) ]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('主题 ID') ]), bTopics, E('span', { 'class': 'wb2-hint' }, [ _('逗号分隔，可选') ]) ]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('内容类型') ]), bCt ]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('透传 URL') ]), bTarget ]));
	host.appendChild(ntRow);
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ bSave, bSvc, bState ]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ bMsg ]));
	if (err) host.appendChild(E('div', { 'class': 'wb2-sub' }, [ _('网关配置读取失败：') + err ]));
	if (bridgeErr) host.appendChild(E('div', { 'class': 'wb2-sub' }, [ _('桥接配置读取失败：') + bridgeErr ]));

	/* ---------- 更新渠道 ---------- */
	host.appendChild(E('div', { 'class': 'wb2-sep' }, [ _('在线更新') ]));
	host.appendChild(E('div', { 'class': 'wb2-hint', 'style': 'margin:0 0 10px 0' }, [
		_('从 GitHub Release 检查并更新；luci 面板与网关二进制可分别更新。国内网络建议填 GitHub 代理前缀。')
	]));
	var uProxy = E('input', { 'type': 'text', 'value': '', 'style': 'width:320px', 'placeholder': 'https://ghproxy.net/' });
	var uRepo = E('input', { 'type': 'text', 'value': 'instant-R1chard/wbapi_panel_openwrt', 'style': 'width:260px' });
	var uMsg = E('span', { 'class': 'wb2-sub' });
	var uVerBox = E('div', { 'class': 'wb2-sub', 'style': 'margin:8px 0' }, [ _('当前版本：读取中…') ]);
	var uLatest = null;

	// 读更新配置
	callUpdateConfig().then(function(d) {
		if (d && !d.error) {
			uProxy.value = d.proxy || '';
			if (d.repo) uRepo.value = d.repo;
			uVerBox.textContent = _('当前版本：网关 ') + (d.wb_ver || '—') + _(' · LuCI ') + (d.luci_ver || '—');
		}
	});

	var uSaveCfg = E('button', { 'class': 'btn' }, [ _('保存更新源') ]);
	uSaveCfg.onclick = function() {
		uMsg.textContent = _('保存中…');
		callUpdateConfigSave(uProxy.value.trim(), uRepo.value.trim()).then(function(d) {
			uMsg.textContent = (d && d.error) || (d && d.message || _('已保存'));
		});
	};

	var uCheck = E('button', { 'class': 'btn cbi-button-apply' }, [ _('检查更新') ]);
	uCheck.onclick = function() {
		uMsg.textContent = _('检查中…');
		callUpdateCheck().then(function(d) {
			if (d && d.error) { uMsg.textContent = d.error; return; }
			uLatest = d;
			var wbChanged = d.wb_ver !== d.current_wb;
			var luciChanged = d.luci_ver !== d.current_luci;
			uVerBox.innerHTML = '';
			uVerBox.appendChild(E('div', {}, [
				_('网关：当前 ') + (d.current_wb || '—') + ' → ' + (d.wb_ver || '—') + (wbChanged ? '  ' + _('[可更新]') : '  ' + _('[最新]'))
			]));
			uVerBox.appendChild(E('div', {}, [
				_('LuCI：当前 ') + (d.current_luci || '—') + ' → ' + (d.luci_ver || '—') + (luciChanged ? '  ' + _('[可更新]') : '  ' + _('[最新]'))
			]));
			if (d.upstream) uVerBox.appendChild(E('div', { 'class': 'wb2-sub' }, [ _('上游二进制版本：') + d.upstream ]));
			uMsg.textContent = _('检查完成');
		});
	};

	function installBtn(kind) {
		var btn = E('button', { 'class': 'btn' }, [ _('更新') + ' ' + (kind === 'wb' ? _('网关') : _('LuCI')) ]);
		btn.onclick = function() {
			if (!uLatest) { uMsg.textContent = _('请先检查更新'); return; }
			var file = null;
			for (var i = 0; i < (uLatest.assets || []).length; i++) {
				var a = uLatest.assets[i];
				if (kind === 'wb' && /^wb2api-.*\.apk$/.test(a) && a.indexOf('luci') < 0) { file = a; break; }
				if (kind === 'luci' && /^luci-app-wb2api-.*\.apk$/.test(a)) { file = a; break; }
			}
			if (!file) { uMsg.textContent = _('未找到对应的 apk 资源'); return; }
			uMsg.textContent = _('安装中：') + file;
			callUpdateInstall(file).then(function(d) {
				uMsg.textContent = (d && d.error) || ((d && d.message) + _(' — 请重启对应服务后生效'));
			});
		};
		return btn;
	}

	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('GitHub 代理') ]), uProxy, E('span', { 'class': 'wb2-hint' }, [ _('留空=直连') ]) ]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('仓库') ]), uRepo, uSaveCfg ]));
	host.appendChild(uVerBox);
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ uCheck, installBtn('wb'), installBtn('luci') ]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ uMsg ]));
}
