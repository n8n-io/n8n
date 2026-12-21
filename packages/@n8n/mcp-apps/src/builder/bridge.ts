import {
	App,
	applyDocumentTheme,
	applyHostStyleVariables,
	type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

type ResultHandler = (result: CallToolResult) => void;

declare global {
	interface Window {
		mcpApp: {
			onResult: (handler: ResultHandler) => void;
			callTool: (name: string, args?: Record<string, unknown>) => Promise<CallToolResult>;
		};
	}
}

function applyContext(context?: McpUiHostContext) {
	if (context?.theme) applyDocumentTheme(context.theme);
	if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
}

const app = new App({ name: 'n8n MCP App', version: '1.0.0' });
const handlers = new Set<ResultHandler>();
let latest: CallToolResult | undefined;
app.ontoolresult = (result) => {
	latest = result;
	for (const handler of handlers) handler(result);
};
app.onhostcontextchanged = applyContext;

// The SDK observes document.body for size changes after it connects.
const ready = new Promise<void>((resolve) => {
	document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
}).then(async () => {
	await app.connect();
	applyContext(app.getHostContext());
});
void ready.catch((error: unknown) => window.reportError(error));

window.mcpApp = {
	onResult(handler) {
		handlers.add(handler);
		if (latest) handler(latest);
	},
	async callTool(name, args = {}) {
		await ready;
		return await app.callServerTool({ name, arguments: args });
	},
};
