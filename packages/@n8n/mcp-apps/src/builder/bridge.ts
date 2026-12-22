import {
	App,
	applyDocumentTheme,
	applyHostStyleVariables,
	type McpUiDisplayMode,
	type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

type ResultHandler = (result: CallToolResult) => void;
type HostFeature = 'message' | 'context' | 'links' | 'fullscreen';

declare global {
	interface Window {
		mcpApp: {
			onResult: (handler: ResultHandler) => void;
			callTool: (name: string, args?: Record<string, unknown>) => Promise<CallToolResult>;
			/** Whether the client has a feature. Hide a control that the client cannot serve. */
			supports: (feature: HostFeature) => Promise<boolean>;
			/** Sends a message to the chat as the user. `false` when the client did not take it. */
			sendMessage: (text: string) => Promise<boolean>;
			/** Tells the model about the state of the app. Each call replaces the last text. */
			updateContext: (text: string) => Promise<boolean>;
			/** Opens a web page outside the app. `false` when the client did not open it. */
			openLink: (url: string) => Promise<boolean>;
			/** Asks for another size, and gives the mode that the client set. */
			setDisplayMode: (mode: McpUiDisplayMode) => Promise<McpUiDisplayMode>;
		};
	}
}

function applyContext(context?: McpUiHostContext) {
	if (context?.theme) applyDocumentTheme(context.theme);
	if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
	if (context?.displayMode) document.documentElement.dataset.displayMode = context.displayMode;
}

const appId = document.querySelector<HTMLMetaElement>('meta[name="n8n-mcp-app"]')?.content;
const app = new App(
	{ name: 'n8n MCP App', version: '1.0.0' },
	{ availableDisplayModes: ['inline', 'fullscreen'] },
);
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

function hasFeature(feature: HostFeature) {
	const host = app.getHostCapabilities();
	switch (feature) {
		case 'message':
			return host?.message !== undefined;
		case 'context':
			return host?.updateModelContext !== undefined;
		case 'links':
			return host?.openLinks !== undefined;
		case 'fullscreen':
			return app.getHostContext()?.availableDisplayModes?.includes('fullscreen') === true;
	}
}

/** Runs a request to the client. A client that cannot do it, or that refuses, gives `false`. */
async function ask(feature: HostFeature, request: () => Promise<{ isError?: boolean } | object>) {
	await ready;
	if (!hasFeature(feature)) return false;
	try {
		const result = await request();
		return !('isError' in result && result.isError);
	} catch {
		return false;
	}
}

window.mcpApp = {
	onResult(handler) {
		handlers.add(handler);
		if (latest) handler(latest);
	},
	async callTool(name, args = {}) {
		await ready;
		return await app.callServerTool({
			name,
			arguments: args,
			// The log of the server shows that an app made the call.
			...(appId && { _meta: { 'n8n.io/app': appId } }),
		});
	},
	async supports(feature) {
		await ready;
		return hasFeature(feature);
	},
	async sendMessage(text) {
		return await ask(
			'message',
			async () => await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] }),
		);
	},
	async updateContext(text) {
		return await ask(
			'context',
			async () => await app.updateModelContext({ content: [{ type: 'text', text }] }),
		);
	},
	async openLink(url) {
		return await ask('links', async () => await app.openLink({ url }));
	},
	async setDisplayMode(mode) {
		await ready;
		const context = app.getHostContext();
		const current = context?.displayMode ?? 'inline';
		if (!context?.availableDisplayModes?.includes(mode)) return current;
		try {
			const result = await app.requestDisplayMode({ mode });
			applyContext({ displayMode: result.mode });
			return result.mode;
		} catch {
			return current;
		}
	},
};
