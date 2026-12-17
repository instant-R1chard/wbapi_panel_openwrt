'use strict';
'require view';
'require ui';
'require rpc';
'require poll';

var callStatus = rpc.declare({ object: 'luci.wb2api', method: 'status' });
var callOverview = rpc.declare({ object: 'luci.wb2api', method: 'overview' });
var callLogs = rpc.declare({ object: 'luci.wb2api', method: 'logs' });
var callService = rpc.declare({ object: 'luci.wb2api', method: 'service', params: ['action'] });
var callLoginStart = rpc.declare({ object: 'luci.wb2api', method: 'login_start', params: ['site'] });
var callLoginPoll = rpc.declare({ object: 'luci.wb2api', method: 'login_poll', params: ['state'] });
var callAddApikey = rpc.declare({ object: 'luci.wb2api', method: 'add_apikey', params: ['access_token', 'nickname', 'uid'] });
var callImport = rpc.declare({ object: 'luci.wb2api', method: 'import', params: ['text'] });
var callConfigFull = rpc.declare({ object: 'luci.wb2api', method: 'config_full' });
var callConfigSaveFull = rpc.declare({
	object: 'luci.wb2api', method: 'config_save_full',
	params: ['listen', 'checkin_enabled', 'travel_enabled', 'keepalive_enabled',
		'checkin_hours', 'travel_hours', 'keepalive_hours', 'alerting_enabled', 'webhook_url']
});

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

var STYLE = [
	'.wb2-tabs{display:flex;gap:0;border-bottom:1px solid #444;margin:10px 0 16px}' +
	'.wb2-tab{padding:8px 18px;color:#aaa;text-decoration:none;border-bottom:2px solid transparent}' +
	'.wb2-tab.active{color:#fff;border-bottom-color:#4da3ff;font-weight:600}' +
	'.wb2-grid{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:12px}' +
	'.wb2-card{flex:1 1 200px;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:14px 16px;min-width:180px}' +
	'.wb2-label{font-size:12px;color:#8b949e}.wb2-value{font-size:30px;font-weight:600;color:#fff;margin:6px 0}' +
	'.wb2-sub{font-size:12px;color:#8b949e}' +
	'.wb2-actions{margin:6px 0;display:flex;gap:8px;flex-wrap:wrap}' +
	'.wb2-set-toggle{display:block;font-size:13px;color:#4da3ff;text-decoration:none;margin:10px 0 6px}' +
	'.wb2-pool-tags{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}' +
	'.wb2-tag{background:#21262d;border:1px solid #30363d;border-radius:6px;padding:6px 12px;font-size:13px;color:#c9d1d9}' +
	'.wb2-table{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px}' +
	'.wb2-table th{text-align:left;color:#8b949e;font-weight:400;border-bottom:1px solid #30363d;padding:8px}' +
	'.wb2-table td{border-bottom:1px solid #21262d;padding:8px;color:#c9d1d9}' +
	'.wb2-pill{display:inline-block;background:#1a3a2a;color:#3fb950;border-radius:10px;padding:2px 10px;font-size:12px}' +
	'.wb2-pill.warn{background:#3a2a1a;color:#d29922}.wb2-pill.off{background:#3a1a1a;color:#f85149}' +
	'.wb2-log{background:#0d1117;color:#8b949e;border:1px solid #30363d;border-radius:6px;padding:10px;max-height:420px;overflow:auto;font-size:12px;line-height:1.5}' +
	'.wb2-field{margin:6px 0}.wb2-field label{display:inline-block;width:140px;color:#c9d1d9}' +
	'.wb2-field input[type=text],.wb2-field input[type=password],.wb2-field input[type=number]{background:#0d1117;color:#c9d1d9;border:1px solid #30363d;border-radius:4px;padding:4px 8px}' +
	'.wb2-hint{font-size:12px;color:#8b949e;margin-left:148px}'
].join('');

return view.extend({
	load: function() {
		return Promise.all([ callStatus(), callOverview(), callLogs(), callConfigFull() ]);
	},

	render: function(data) {
		var status = data[0] || {};
		var overview = data[1] || {};
		var logs = data[2] || {};
		var cfgData = data[3] || {};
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

		/* pane 1: status */
		var runBtn = E('button', { 'class': 'btn cbi-button-apply', 'id': 'wb2-run-btn' }, [ '—' ]);
		runBtn.onclick = function() {
			doService(runBtn.getAttribute('data-running') === '1' ? 'stop' : 'start');
		};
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
		var actions = E('div', { 'class': 'wb2-actions' }, [
			runBtn,
			E('button', { 'class': 'btn cbi-button-action', 'click': openAddModal }, [ _('添加账号') ]),
			E('button', { 'class': 'btn', 'click': openPanel }, [ _('访问 Web 面板') ])
		]);
		panes.status.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('服务状态') ]), statusCards, actions
		]));

		var setToggle = E('a', { 'href': 'javascript:void(0)', 'class': 'wb2-set-toggle' }, [ '▸ ' + _('设置') ]);
		var setBody = E('div', { 'style': 'display:none' });
		setToggle.onclick = function() {
			var open = setBody.style.display === 'none';
			setBody.style.display = open ? 'block' : 'none';
			setToggle.textContent = (open ? '▾ ' : '▸ ') + _('设置');
		};
		panes.status.appendChild(E('div', { 'class': 'cbi-section' }, [ setToggle, setBody ]));
		buildSettings(setBody, cfg, cfgData.error);

		/* pane 2: credits */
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
			E('tr', {}, [
				E('th', {}, [_('账号')]), E('th', {}, [_('状态')]), E('th', {}, [_('积分')]),
				E('th', {}, [_('成功/失败')]), E('th', {}, [_('在途')]), E('th', {}, [_('用量')])
			])
		]);
		panes.credits.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('账号池与积分') ]), poolCards, poolTags, realmCards, accTable
		]));

		/* pane 3: logs */
		var logBox = E('pre', { 'id': 'wb2-logs', 'class': 'wb2-log' }, [ _('加载中…') ]);
		panes.logs.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ _('运行日志') ]),
			E('button', { 'class': 'btn', 'click': refreshLogs }, [ _('刷新') ]), logBox
		]));

		var view = E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ _('WorkBuddy2API 网关') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('服务状态 / 积分概览 / 运行日志') ]),
			tabBar, panes.status, panes.credits, panes.logs,
			buildAddModal()
		]);
		view.appendChild(E('style', {}, [ STYLE ]));

		renderStatus(status);
		renderOverview(overview);
		if (logs && logs.error) logBox.textContent = logs.error;
		else renderLogs(logs);

		var self = this;
		self.pollId = poll.add(function() {
			Promise.all([ callStatus(), callOverview(), callLogs() ]).then(function(d) {
				renderStatus(d[0] || {});
				renderOverview(d[1] || {});
				renderLogs(d[2] || {});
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
	run.style.color = d.running ? '#3fb950' : '#f85149';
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
	if (d.pool) {
		var p = document.getElementById('wb2-pool');
		var pd = document.getElementById('wb2-pool-detail');
		if (p) p.textContent = fmt(d.pool.total) + _(' 个账号');
		if (pd) pd.textContent = _('可用 ') + fmt(d.pool.healthy) + ' · ' + _('冷却 ') + fmt(d.pool.cooling) + ' · ' + _('暂停 ') + fmt(d.pool.paused) + ' · ' + _('禁用 ') + fmt(d.pool.disabled);
	}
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

function buildSettings(host, cfg, err) {
	var sched = cfg.schedule || {};
	var alert = cfg.alerting || {};
	var pm = String(cfg.listen || '0.0.0.0:7863').match(/:(\d+)$/);
	var port = pm ? pm[1] : '7863';
	var listenHost = String(cfg.listen || '0.0.0.0:7863').split(':')[0];
	var hostInput = E('input', { 'type': 'text', 'value': listenHost, 'style': 'width:130px' });
	var portInput = E('input', { 'type': 'number', 'value': port, 'min': '1', 'max': '65535', 'style': 'width:90px' });
	var msg = E('span', { 'class': 'wb2-sub' });

	function toggle(label, key, hoursKey, defHours) {
		var cb = E('input', { 'type': 'checkbox', 'checked': sched[key] === true });
		var h = E('input', { 'type': 'text', 'value': (sched[hoursKey] || defHours).join(','), 'style': 'width:120px', 'placeholder': '9,21' });
		return {
			vals: function() { return [ cb.checked ? '1' : '0', h.value ]; },
			node: E('div', { 'class': 'wb2-field' }, [
				cb, ' ' + label,
				E('span', { 'style': 'margin-left:20px;color:#8b949e;font-size:12px' }, [ _('小时：') ]), h,
				E('span', { 'class': 'wb2-hint' }, [ _('逗号分隔，0-23') ])
			])
		};
	}
	var ci = toggle(_('自动签到'), 'checkin_enabled', 'checkin_hours', [9, 21]);
	var tr = toggle(_('旅行'), 'travel_enabled', 'travel_hours', [9, 21]);
	var ka = toggle(_('保活'), 'keepalive_enabled', 'keepalive_hours', [22]);
	var alertCb = E('input', { 'type': 'checkbox', 'checked': alert.enabled === true });
	var webhook = E('input', { 'type': 'text', 'value': alert.webhook_url || '', 'style': 'width:360px', 'placeholder': 'https://...' });

	var saveBtn = E('button', { 'class': 'btn cbi-button-apply' }, [ _('保存设置') ]);
	saveBtn.onclick = function() {
		msg.textContent = _('保存中…');
		var h = hostInput.value.trim() || '0.0.0.0';
		var pt = portInput.value.trim();
		if (!/^\d+$/.test(pt) || +pt < 1 || +pt > 65535) { msg.textContent = _('端口无效'); return; }
		var a = ci.vals(), b = tr.vals(), c = ka.vals();
		callConfigSaveFull(h + ':' + pt, a[0], b[0], c[0], a[1], b[1], c[1], alertCb.checked ? '1' : '0', webhook.value.trim())
			.then(function(d) { msg.textContent = (d && d.error) || (d && d.message || _('已保存')); });
	};

	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('监听地址') ]), hostInput, ':', portInput ]));
	host.appendChild(E('div', { 'class': 'wb2-hint', 'style': 'margin:2px 0 12px 148px' }, [ _('改端口需重启进程；保存后到服务状态点重启。') ]));
	host.appendChild(ci.node);
	host.appendChild(tr.node);
	host.appendChild(ka.node);
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ alertCb, ' ' + _('启用提醒推送') ]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ E('label', {}, [ _('Webhook URL') ]), webhook ]));
	host.appendChild(E('div', { 'class': 'wb2-hint', 'style': 'margin:2px 0 12px 148px' }, [
		_('网关发通用 JSON（event/message/snapshot）；企微/飞书/wxpusher 需格式转换桥接，勿直接填原生 API 地址。')
	]));
	host.appendChild(E('div', { 'class': 'wb2-field' }, [ saveBtn, msg ]));
	if (err) host.appendChild(E('div', { 'class': 'wb2-sub' }, [ _('配置读取失败：') + err ]));
}

function setMsg(text, ok) {
	var el = document.getElementById('wb2-add-msg');
	if (!el) return;
	el.textContent = text || '';
	el.className = 'wb2-sub ' + (ok === true ? 'wb2-ok' : ok === false ? 'wb2-err' : '');
}

function buildAddModal() {
	var siteCn = E('input', { 'type': 'radio', 'name': 'wb2-site', 'value': 'cn', 'checked': true });
	var siteIntl = E('input', { 'type': 'radio', 'name': 'wb2-site', 'value': 'intl' });
	var link = E('a', { 'id': 'wb2-login-link', 'href': '#', 'target': '_blank', 'style': 'display:none' }, [ _('打开授权页') ]);
	var impText = E('textarea', { 'id': 'wb2-import-text', 'rows': 7, 'style': 'width:100%;background:#0d1117;color:#c9d1d9;border:1px solid #30363d' });
	var keyInput = E('input', { 'type': 'text', 'id': 'wb2-key', 'style': 'width:100%', 'placeholder': 'ck_...' });
	var nickInput = E('input', { 'type': 'text', 'id': 'wb2-key-nick' });
	var msg = E('div', { 'id': 'wb2-add-msg', 'class': 'wb2-sub' });

	var paneBrowser = E('div', { 'data-pane': 'browser' }, [
		E('p', {}, [ _('站点：'), siteCn, _('国内版 CN'), siteIntl, _('国际版 Global') ]),
		E('p', {}, [
			E('button', { 'class': 'btn cbi-button-apply', 'click': function() {
				var site = document.querySelector('input[name=wb2-site]:checked').value;
				setMsg(_('正在获取授权链接…'), null);
				callLoginStart(site).then(function(d) {
					if (!d || d.error || !d.url) { setMsg((d && d.error) || _('获取失败'), false); return; }
					link.href = d.url; link.style.display = 'inline';
					setMsg(_('授权链接已生成，请在浏览器完成登录。'), true);
					window.open(d.url, '_blank');
					var n = 0;
					var timer = setInterval(function() {
						callLoginPoll(d.state).then(function(r) {
							n++;
							if (!r || r.error) { setMsg(r && r.error || _('轮询失败'), false); clearInterval(timer); return; }
							if (r.done) { setMsg(_('账号已添加：') + (r.uid || ''), true); clearInterval(timer); refreshLogs(); }
							else if (r.fatal) { setMsg(r.message || _('登录被拒绝'), false); clearInterval(timer); }
							else if (r.message) setMsg(r.message, null);
							if (n > 300) clearInterval(timer);
						});
					}, 3000);
				});
			} }, [ _('获取授权链接') ]), link
		])
	]);
	var paneJson = E('div', { 'data-pane': 'json', 'style': 'display:none' }, [
		E('p', {}, [ _('粘贴面板导出的账号 JSON：') ]), impText,
		E('p', {}, [ E('button', { 'class': 'btn cbi-button-apply', 'click': function() {
			setMsg(_('正在导入…'), null);
			callImport(impText.value).then(function(d) { setMsg((d && d.error) || _('导入请求已提交'), d && d.error ? false : true); });
		} }, [ _('导入') ]) ])
	]);
	var paneKey = E('div', { 'data-pane': 'apikey', 'style': 'display:none' }, [
		E('p', {}, [ _('静态 API Key（ck_ / pt_ 前缀）：') ]), keyInput,
		E('p', {}, [ _('备注（可选）'), nickInput ]),
		E('p', {}, [ E('button', { 'class': 'btn cbi-button-apply', 'click': function() {
			setMsg(_('正在验证…'), null);
			callAddApikey(keyInput.value, nickInput.value, '').then(function(d) {
				setMsg((d && d.error) || _('已添加 ') + (d && d.uid || ''), d && d.error ? false : true);
			});
		} }, [ _('添加') ]) ])
	]);

	var tabBrowser = E('a', { 'href': 'javascript:void(0)', 'class': 'wb2-tab active' }, [ _('浏览器登录') ]);
	var tabJson = E('a', { 'href': 'javascript:void(0)', 'class': 'wb2-tab' }, [ _('导入 JSON') ]);
	var tabKey = E('a', { 'href': 'javascript:void(0)', 'class': 'wb2-tab' }, [ _('API Key') ]);
	var panes = { browser: paneBrowser, json: paneJson, apikey: paneKey };
	var tabs = [ [tabBrowser, paneBrowser], [tabJson, paneJson], [tabKey, paneKey] ];
	tabs.forEach(function(pair) {
		pair[0].onclick = function() {
			tabs.forEach(function(p) { p[0].classList.remove('active'); p[1].style.display = 'none'; });
			pair[0].classList.add('active'); pair[1].style.display = 'block';
		};
	});

	return E('div', { 'id': 'wb2-add-modal', 'style': 'display:none;position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99' }, [
		E('div', { 'style': 'background:#161b22;color:#c9d1d9;max-width:640px;margin:6% auto;padding:18px;border-radius:8px;border:1px solid #30363d' }, [
			E('div', { 'style': 'float:right' }, [ E('a', { 'href': 'javascript:void(0)', 'click': function() { document.getElementById('wb2-add-modal').style.display = 'none'; } }, [ '✕' ]) ]),
			E('h3', {}, [ _('添加账号') ]),
			E('div', { 'class': 'wb2-tabs' }, [ tabBrowser, tabJson, tabKey ]),
			paneBrowser, paneJson, paneKey, msg
		])
	]);
}

function openAddModal() {
	var m = document.getElementById('wb2-add-modal');
	if (m) m.style.display = 'block';
}
