import type { McpServerApp, McpServerAppEvent } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { createHash } from 'node:crypto';

export const APPS_EXTENSION_ID = 'io.modelcontextprotocol/ui';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';
/** The bridge of an app sets its app ID here on each call. It is only a label, not a permission. */
const APP_CALL_META_KEY = 'n8n.io/app';

export function supportsApps(capabilities: unknown) {
	if (!isRecord(capabilities) || !isRecord(capabilities.extensions)) return false;
	const ui = capabilities.extensions[APPS_EXTENSION_ID];
	return isRecord(ui) && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(APP_MIME_TYPE);
}

export function appResource(uri: string, app: McpServerApp) {
	const csp = {
		connectDomains: [],
		resourceDomains: (app.imageDomains ?? []).map((domain) => `https://${domain}`),
		frameDomains: [],
		baseUriDomains: [],
	};
	return { uri, mimeType: APP_MIME_TYPE, _meta: { ui: { csp } } };
}

/** The hash changes with the content, so a client that caches by URI gets each new content. */
export function appUri(app: McpServerApp) {
	const hash = createHash('sha256')
		.update(JSON.stringify([app.html, app.imageDomains ?? []]))
		.digest('hex')
		.slice(0, 16);
	return `ui://n8n-mcp/${hash}/${app.id}.html`;
}

/**
 * The current app for a URI. A client can keep a URI from an older tool list, so only the app ID
 * counts, not the hash.
 */
export function findAppByUri(apps: McpServerApp[], uri: string) {
	const id = /^ui:\/\/n8n-mcp\/[^/]+\/([a-z0-9-]+)\.html$/.exec(uri)?.[1];
	return apps.find((app) => app.id === id);
}

export function appDeclaresTool(app: McpServerApp, key: string) {
	return (
		app.entryToolIds.includes(key) ||
		app.sharedToolIds.includes(key) ||
		app.appOnlyToolIds.includes(key)
	);
}

/** Visibility is a property of the tool, not the app that makes the call. */
export function appToolMeta(apps: McpServerApp[], key?: string) {
	if (apps.length === 0) return undefined;
	const entry = key && apps.find((app) => app.entryToolIds.includes(key));
	if (entry) {
		const resourceUri = appUri(entry);
		return { ui: { visibility: ['model', 'app'], resourceUri }, 'ui/resourceUri': resourceUri };
	}
	if (key && apps.some((app) => app.sharedToolIds.includes(key))) {
		return { ui: { visibility: ['model', 'app'] } };
	}
	const appOnly = key && apps.some((app) => app.appOnlyToolIds.includes(key));
	return { ui: { visibility: [appOnly ? 'app' : 'model'] } };
}

/** How a call relates to an app, for the log and telemetry. `undefined` when it has no link. */
export function appCallOf(
	apps: McpServerApp[],
	key: string,
	meta: unknown,
	clientShowsApps: boolean,
): { appId: string; event: McpServerAppEvent } | undefined {
	const callerId = isRecord(meta) ? meta[APP_CALL_META_KEY] : undefined;
	// Not every client passes the metadata on, but only an app can call an app-only tool.
	const caller =
		apps.find((app) => app.id === callerId) ?? apps.find((app) => app.appOnlyToolIds.includes(key));
	if (caller) return { appId: caller.id, event: 'called' };
	const opened = clientShowsApps && apps.find((app) => app.entryToolIds.includes(key));
	return opened ? { appId: opened.id, event: 'opened' } : undefined;
}

type NamedTool = { key: string; toolName: string };

/** `callTool('name'`. A name that the code builds or keeps in a variable is not found. */
const CALL_TOOL = /(\bcallTool\(\s*)(['"`])([\w-]+)\2/g;

/** Tools that the HTML of an app calls and that no app on the server can use. */
export function unavailableAppTools(apps: McpServerApp[], tools: NamedTool[]) {
	const usable = new Set(
		tools
			.filter((tool) => apps.some((app) => appDeclaresTool(app, tool.key)))
			.map((tool) => tool.toolName),
	);
	return apps.flatMap((app) => {
		const called = new Set(Array.from(app.html.matchAll(CALL_TOOL), ([, , , name]) => name));
		return [...called]
			.filter((toolName) => !usable.has(toolName))
			.map((toolName) => ({ appId: app.id, appName: app.name, toolName }));
	});
}

/** Moves the calls and the sample data of each app to the new names of the tools. */
export function renameAppTools(
	apps: McpServerApp[],
	before: NamedTool[],
	after: NamedTool[],
): McpServerApp[] {
	const next = new Map(after.map((tool) => [tool.key, tool.toolName]));
	const renamed = new Map<string, string>();
	for (const { key, toolName } of before) {
		const name = next.get(key);
		if (name !== undefined && name !== toolName) renamed.set(toolName, name);
	}
	if (renamed.size === 0) return apps;
	return apps.map((app) => ({
		...app,
		html: app.html.replace(
			CALL_TOOL,
			(call: string, start: string, quote: string, name: string) => {
				const newName = renamed.get(name);
				return newName ? `${start}${quote}${newName}${quote}` : call;
			},
		),
		samples: Object.fromEntries(
			Object.entries(app.samples).map(([name, sample]) => [renamed.get(name) ?? name, sample]),
		),
	}));
}
