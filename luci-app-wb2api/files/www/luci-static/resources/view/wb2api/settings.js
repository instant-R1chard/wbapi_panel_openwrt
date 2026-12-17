'use strict';
'require view';
'require ui';
'require rpc';
'require form';

var callConfig = rpc.declare({ object: 'luci.wb2api', method: 'config' });
var callConfigSave = rpc.declare({
	object: 'luci.wb2api', method: 'config_save',
	params: [ 'listen', 'api_key', 'enabled', 'restart' ]
});
var callService = rpc.declare({ object: 'luci.wb2api', method: 'service', params: [ 'action' ] });

return view.extend({
	load: function() {
		return callConfig();
	},

	render: function(cfg) {
		cfg = cfg || {};

		var listen = E('input', { 'type': 'text', 'id': 'wb2-listen', 'style': 'width:280px', 'value': cfg.listen || '', 'placeholder': '0.0.0.0:7863' });
		var apiKey = E('input', { 'type': 'password', 'id': 'wb2-key', 'style': 'width:280px', 'value': cfg.api_key || '', 'autocomplete': 'new-password' });
		var showBtn = E('button', { 'class': 'btn', 'id': 'wb2-show' }, [ _('显示') ]);
		var enabled = E('input', { 'type': 'checkbox', 'id': 'wb2-enabled', 'checked': cfg.enabled === true || cfg.enabled === '1' });
		var restart = E('input', { 'type': 'checkbox', 'id': 'wb2-restart', 'checked': true });
		var msg = E('span', { 'id': 'wb2-msg' });

		var stateText = E('td', {}, [ cfg.running ? _('运行中') : _('已停止') ]);
		var dirsText = E('td', { 'class': 'cbi-value-description' }, [
			'auths: ' + (cfg.auth_dir || '') + ' · state: ' + (cfg.state_file || '')
		]);

		var view = E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ _('WorkBuddy2API 网关 · 设置') ]),
			E('div', { 'class': 'cbi-map-descr' }, [ _('监听地址与 API 密钥保存在 /etc/wb2api/config.json；保存后可选重启生效。') ]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, [ _('服务') ]),
				E('table', { 'class': 'cbi-section-table' }, [
					E('tr', {}, [ E('td', { 'width': '30%' }, [ _('开机启用') ]), E('td', {}, [ enabled ]) ]),
					E('tr', {}, [ E('td', {}, [ _('当前状态') ]), stateText ]),
					E('tr', {}, [ E('td', {}, [ _('数据目录') ]), dirsText ])
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, [ _('监听地址与 API 密钥') ]),
				E('table', { 'class': 'cbi-section-table' }, [
					E('tr', {}, [
						E('td', { 'width': '30%' }, [ _('监听地址') ]),
						E('td', {}, [ listen, E('div', { 'class': 'cbi-value-description' }, [ _('改完需重启进程；0.0.0.0 允许局域网访问面板。') ]) ])
					]),
					E('tr', {}, [
						E('td', {}, [ _('API 密钥') ]),
						E('td', {}, [ apiKey, showBtn, E('div', { 'class': 'cbi-value-description' }, [ _('留空表示不鉴权（仅限本机/私网）。') ]) ])
					]),
					E('tr', {}, [ E('td', {}, [ _('保存后操作') ]), E('td', {}, [ E('label', {}, [ restart, _('重启服务使配置生效') ]) ]) ])
				]),
				E('div', { 'style': 'margin-top:10px' }, [
					E('button', { 'class': 'btn cbi-button-apply', 'click': save }, [ _('保存') ]), msg
				])
			])
		]);

		showBtn.onclick = function() {
			apiKey.type = apiKey.type === 'password' ? 'text' : 'password';
			showBtn.textContent = apiKey.type === 'password' ? _('显示') : _('隐藏');
		};

		function save() {
			msg.textContent = _('保存中…');
			callConfigSave(listen.value, apiKey.value, enabled.checked ? '1' : '0', restart.checked ? '1' : '0')
				.then(function(d) {
					if (d && d.error) { msg.textContent = d.error; msg.style.color = '#d33'; return; }
					msg.textContent = (d && d.message || _('配置已保存')) + (d && d.running ? _('（运行中）') : _('（已停止）'));
					msg.style.color = '#2a8';
				});
		}

		return view;
	}
});
