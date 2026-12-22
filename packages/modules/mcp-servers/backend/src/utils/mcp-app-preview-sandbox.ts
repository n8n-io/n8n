import { APP_INSPECTOR_MESSAGE_SOURCE } from '@n8n/api-types';

// The editor's nonce policy does not apply to this document. Its child inherits this policy.
// Images allow each HTTPS host here. The policy in the app document allows only its own domains.
export const previewPolicy =
	"sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; frame-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: https:";
export const previewSandbox = `<!doctype html>
<html>
<head>
	<meta http-equiv="x-dns-prefetch-control" content="off">
	<meta name="referrer" content="no-referrer">
	<style>body { margin: 0 } iframe { display: block; border: 0; width: 100%; height: 100vh }</style>
</head>
<body>
<script>
	let app;
	const inspector = '${APP_INSPECTOR_MESSAGE_SOURCE}';
	const commands = new Set(['inspect:enable', 'inspect:disable', 'inspect:clear']);
	const fromHost = new Set([
		'ui/notifications/tool-input',
		'ui/notifications/tool-result',
		'ui/notifications/host-context-changed',
	]);
	const fromApp = new Set([
		'ui/initialize',
		'ui/notifications/initialized',
		'ui/notifications/size-changed',
		'tools/call',
		'ui/message',
		'ui/open-link',
		'ui/update-model-context',
		'ui/request-display-mode',
	]);
	addEventListener('message', ({ source, origin, data }) => {
		if (source === parent && parent !== window) {
			if (app && data?.source === inspector && commands.has(data.type)) {
				app.contentWindow.postMessage({ source: inspector, type: data.type }, '*');
				return;
			}
			if (data?.jsonrpc !== '2.0') return;
			if (!app && data.method === 'ui/notifications/sandbox-resource-ready') {
				app = document.createElement('iframe');
				app.sandbox = 'allow-scripts';
				app.referrerPolicy = 'no-referrer';
				app.srcdoc = data.params.html;
				document.body.append(app);
			} else if (app && (fromHost.has(data.method) || (!data.method && data.id != null))) {
				app.contentWindow.postMessage(data, '*');
			}
			return;
		}
		if (!app || source !== app.contentWindow || origin !== 'null') return;
		// Pass only JSON, without transferables or app-specific message fields.
		let message;
		if (data?.source === inspector && (data.type === 'inspect:selected' || data.type === 'inspect:cancelled')) {
			message = { source: inspector, type: data.type, element: data.element };
		} else if (data?.jsonrpc === '2.0' && fromApp.has(data.method)) {
			const { id, method, params } = data;
			message = { jsonrpc: '2.0', id, method, params };
		} else return;
		try {
			const json = JSON.stringify(message);
			if (json.length <= 262144) parent.postMessage(JSON.parse(json), '*');
		} catch {
			// Ignore values that JSON cannot represent.
		}
	});
	parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-proxy-ready', params: {} }, '*');
</script>
</body>
</html>`;
