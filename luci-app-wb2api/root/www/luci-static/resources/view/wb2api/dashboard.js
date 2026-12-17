'use strict';
'require view';
'require ui';
'require rpc';
'require poll';

/* RPC declarations to the rpcd ucode plugin */
var callStatus = rpc.declare({ object: 'luci.wb2api', method: 'status' });
var callOverview = rpc.declare({ object: 'luci.wb2api', method: 'overview' });
var callLogs = rpc.declare({ object: 'luci.wb2api', method: 'logs' });
var callService = rpc.declare({ object: 'luci.wb2api', method: 'service', params: ['action'] });
var callLoginStart = rpc.declare({ object: 'luci.wb2api', method: 'login_start', params: ['site'] });
var callLoginPoll = rpc.declare({ object: 'luci.wb2api', method: 'login_poll', params: ['state'] });
var callAddApikey = rpc.declare({ object: 'luci.wb2api', method: 'add_apikey', params: ['access_token', 'nickname', 'uid'] });
var callImport = rpc.declare({ object: 'luci.wb2api', method: 'import', params: ['text'] });

var fmt = function(v) {
	return (v === null || v === undefined || v === '') ? '—' : Number(v).toLocaleString('zh-CN');
};

/* Summarize credits per realm (same logic as upstream panel). */
function summarize(accounts) {
	var out = { total: { rem: 0, count: 0, exp7: 0, unlimited: 0 }, cn: { rem: 0, count: 0, exp7: 0, unlimited: 0 }, global: { rem: 0, count: 0, exp7: 0, unlimited: 0 } };
	var pad = function(n) { return n < 10 ? '0' + n : '' + n; };
	var now = new Date();
	var today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
	var limitDate = new Date(now.getTime() + 7 * 24 * 3600 * 1000);
	var limit = limitDate.getFullYear() + '-' + pad(limitDate.getMonth() + 1) + '-' + pad(limitDate.getDate());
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
		var remain = Number(a && a.credits_earliest_remaining) || 0;
		if (e && remain > 0) res.push({ date: String(e).slice(0, 10), remain: remain });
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

function card(label, valueId, subId) {
	var children = [ E('div', { 'class': 'wb2-label' }, [ label ]), E('div', { 'class': 'wb2-value', 'id': valueId }, [ '—' ]) ];
	if (subId) children.push(E('div', { 'class': 'wb2-sub', 'id': subId }, [ '' ]));
	return E('div', { 'class': 'wb2-card' }, children);
}

return view.extend({
	load: function() {
		return Promise.all([ callStatus(), callOverview() ]);
	},

	render: function(data) {
		var status = data[0] || {};
		var overview = data[1] || {};

		var cards = E('div', { 'class': 'wb2-grid' }, [
			card(_('运行状态'), 'wb2-run', 'wb2-ver'),
			card(_('监听地址'), 'wb2-listen', 'wb2-auth'),
			card(_('账号池'), 'wb2-pool', 'wb2-pool-detail')
		]);
		var creditCards = E('div', { 'class': 'wb2-grid' }, [
			card(_('合计'), 'wb2-credit-total', 'wb2-credit-exp'),
			card(_('国内版 CN'), 'wb2-credit-cn', 'wb2-credit-cn-sub'),
			card(_('国际版 Global'), 'wb2-credit-global', 'wb2-credit-global-sub')
		]);

		var btn = function(label, cls, onclick) {
			return E('button', { 'class': 'btn ' + (cls || ''), 'click': onclick }, [ label ]);
		};
		var actions = E('div', { 'class': 'wb2-actions' }, [
			btn(_('启动'), 'cbi-button-apply', function() { doService('start'); }),
			btn(_('停止'), '', function() { doService('stop'); }),
			btn(_('重启'), '', function() { doService('restart'); }),
			btn(_('添加账号'), 'cbi-button-action', openAddModal),
			btn(_('访问 Web 面板'), '', openPanel),
			btn(_('设置'), '', function() { ui.showModal(_('提示'), [ E('p', {}, [ _('请在左侧菜单 服务 → WB2API 网关 → 设置 中修改监听地址与 API 密钥。') ]), E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('关闭') ]) ]) ]); })
		]);

		var accountsTable = E('table', { 'class': 'cbi-section-table', 'id': 'wb2-accounts' }, [
			E('tr', {}, [ E('th', {}, [_('账号')]), E('th', {}, [_('域')]), E('th', {}, [_('状态')]), E('th', {}, [_('积分')]), E('th', {}, [_('最近到期')]) ])
		]);

		var logBox = E('pre', { 'id': 'wb2-logs', 'style': 'max-height:320px;overflow:auto;background:#111;color:#ddd;padding:8px;font-size:12px' }, [ _('加载中…') ]);

		var view = E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ _('WorkBuddy2API 网关') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('服务状态 / 积分 / 账号池 / 日志') ]),
			E('div', { 'class': 'cbi-section' }, [ E('h3', {}, [ _('服务状态') ]), cards, actions ]),
			E('div', { 'class': 'cbi-section' }, [ E('h3', {}, [ _('当前可用积分') ]), creditCards, accountsTable ]),
			E('div', { 'class': 'cbi-section' }, [ E('h3', {}, [ _('运行日志') ]), logBox ]),
			buildAddModal()
		]);

		var style = E('style', {}, [
			'.wb2-grid{display:flex;flex-wrap:wrap;gap:10px}' +
			'.wb2-card{flex:1 1 190px;border:1px solid #ccc;border-radius:6px;padding:10px 12px;min-width:180px}' +
			'.wb2-label{font-size:12px;opacity:.75}.wb2-value{font-size:26px;font-weight:600;margin:4px 0}' +
			'.wb2-sub{font-size:12px;opacity:.75}.wb2-actions{margin-top:10px;display:flex;gap:6px;flex-wrap:wrap}' +
			'.wb2-tabs{display:flex;gap:8px;border-bottom:1px solid #ddd;margin:10px 0}' +
			'.wb2-ok{color:#2a8}.wb2-err{color:#d33}'
		]);
		view.appendChild(style);

		/* fill data after render */
		renderStatus(status);
		renderOverview(overview);
		refreshLogs();

		/* periodic refresh */
		var self = this;
		self.pollId = poll.add(function() {
			Promise.all([ callStatus(), callOverview() ]).then(function(d) {
				renderStatus(d[0] || {});
				renderOverview(d[1] || {});
			});
			refreshLogs();
		}, 5);
		this.onremove = function() { poll.remove(self.pollId); };

		return view;
	}
});

function renderStatus(d) {
	var run = document.getElementById('wb2-run');
	if (!run) return;
	run.textContent = d.running ? _('运行中') : _('已停止');
	run.style.color = d.running ? '#2a8' : '#d33';
	var ver = document.getElementById('wb2-ver');
	if (ver) ver.textContent = (d.version ? _('版本 ') + d.version + ' · ' : '') + (d.uptime_sec ? _('已运行 ') + Math.floor(d.uptime_sec / 60) + _(' 分钟') : '');
	var listen = document.getElementById('wb2-listen');
	if (listen) listen.textContent = d.listen || '—';
	var auth = document.getElementById('wb2-auth');
	if (auth) auth.textContent = d.auth_required ? _('已启用 API 密钥鉴权') : _('未设置密钥');
}

function renderOverview(d) {
	var pool = document.getElementById('wb2-pool');
	if (!pool) return;
	if (d.error) {
		pool.textContent = '—';
		var det = document.getElementById('wb2-pool-detail');
		if (det) det.textContent = d.error;
		return;
	}
	pool.textContent = fmt(d.total) + _(' 个账号');
	var det = document.getElementById('wb2-pool-detail');
	if (det) det.textContent = _('可用 ') + fmt(d.healthy) + ' · ' + _('冷却 ') + fmt(d.cooling) + ' · ' + _('暂停 ') + fmt(d.paused) + ' · ' + _('禁用 ') + fmt(d.disabled);

	var c = summarize(d.accounts);
	var set = function(id, v) { var e = document.getElementById(id); if (e) e.textContent = v; };
	set('wb2-credit-total', fmt(c.total.rem));
	set('wb2-credit-exp', _('7 日内到期 ') + fmt(c.total.exp7) + (c.total.unlimited ? _(' · 不限量 ') + c.total.unlimited : ''));
	set('wb2-credit-cn', fmt(c.cn.rem));
	set('wb2-credit-cn-sub', c.cn.count + _(' 个账号 · 7 日内到期 ') + fmt(c.cn.exp7));
	set('wb2-credit-global', fmt(c.global.rem));
	set('wb2-credit-global-sub', c.global.count + _(' 个账号 · 7 日内到期 ') + fmt(c.global.exp7));

	var t = document.getElementById('wb2-accounts');
	if (t) {
		while (t.children.length > 1) t.removeChild(t.lastElementChild);
		(d.accounts || []).forEach(function(a) {
			var st = a.disabled ? _('禁用') : a.paused ? _('暂停') : (a.cooling_until || a.cooldown_until) ? _('冷却') : _('可用');
			t.appendChild(E('tr', {}, [
				E('td', {}, [ a.nickname || a.uid || '' ]),
				E('td', {}, [ a.realm || 'cn' ]),
				E('td', {}, [ st ]),
				E('td', {}, [ fmt(a.credits) ]),
				E('td', {}, [ String(a.credits_earliest_expiry || '').slice(0, 10) || '—' ])
			]));
		});
	}
}

function refreshLogs() {
	callLogs().then(function(d) {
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
	});
}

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
	var impText = E('textarea', { 'id': 'wb2-import-text', 'rows': 7, 'style': 'width:100%' });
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
		E('p', {}, [ _('粘贴面板导出的账号 JSON（{"accounts":[...]}）：') ]), impText,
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
		E('div', { 'style': 'background:#fff;color:#222;max-width:640px;margin:6% auto;padding:18px;border-radius:8px' }, [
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
