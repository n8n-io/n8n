import type { McpServerApp } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

export const APPS_EXTENSION_ID = 'io.modelcontextprotocol/ui';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';

export function supportsApps(capabilities: unknown) {
	if (!isRecord(capabilities) || !isRecord(capabilities.extensions)) return false;
	const ui = capabilities.extensions[APPS_EXTENSION_ID];
	return isRecord(ui) && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(APP_MIME_TYPE);
}

export function appResource(uri: string) {
	const csp = { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] };
	return { uri, mimeType: APP_MIME_TYPE, _meta: { ui: { csp } } };
}

export function appUri(versionId: string, appId: string) {
	return `ui://n8n-mcp/${versionId}/${appId}.html`;
}

export function appDeclaresTool(app: McpServerApp, key: string) {
	return (
		app.entryToolIds.includes(key) ||
		app.sharedToolIds.includes(key) ||
		app.appOnlyToolIds.includes(key)
	);
}

/** Visibility is a property of the tool, not the app that makes the call. */
export function appToolMeta(apps: McpServerApp[], versionId: string, key?: string) {
	if (apps.length === 0) return undefined;
	const entry = key && apps.find((app) => app.entryToolIds.includes(key));
	if (entry) {
		const resourceUri = appUri(versionId, entry.id);
		return { ui: { visibility: ['model', 'app'], resourceUri }, 'ui/resourceUri': resourceUri };
	}
	if (key && apps.some((app) => app.sharedToolIds.includes(key))) {
		return { ui: { visibility: ['model', 'app'] } };
	}
	const appOnly = key && apps.some((app) => app.appOnlyToolIds.includes(key));
	return { ui: { visibility: [appOnly ? 'app' : 'model'] } };
}
