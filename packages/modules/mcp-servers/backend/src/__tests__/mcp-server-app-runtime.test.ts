import type { McpServerApp } from '@n8n/api-types';

import {
	appCallOf,
	appResource,
	appToolMeta,
	appUri,
	findAppByUri,
	renameAppTools,
	supportsApps,
	unavailableAppTools,
} from '../utils/mcp-server-app-runtime';

it.each([
	[undefined, false],
	[{}, false],
	[{ extensions: { 'io.modelcontextprotocol/ui': {} } }, false],
	[{ extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html'] } } }, false],
	[
		{ extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } },
		true,
	],
] as const)('checks the host MIME types in %j', (capabilities, expected) => {
	expect(supportsApps(capabilities)).toBe(expected);
});

const app: McpServerApp = {
	id: 'sales',
	name: 'Sales',
	html: '<h1>Sales</h1>',
	entryToolIds: ['open'],
	appOnlyToolIds: ['refresh', 'lookup'],
	sharedToolIds: ['search'],
	samples: {},
};

it.each([
	['open', ['model', 'app']],
	['refresh', ['app']],
	['search', ['model', 'app']],
	['lookup', ['model', 'app']],
	['other', ['model']],
] as const)('combines visibility for %s across apps', (key, visibility) => {
	const apps = [app, { ...app, id: 'cost', entryToolIds: ['cost'], sharedToolIds: ['lookup'] }];
	expect(appToolMeta(apps, key)?.ui.visibility).toEqual(visibility);
});

it('links only the entry tool to the resource, with both URI keys', () => {
	const resourceUri = appUri(app);
	expect(appToolMeta([app], 'open')).toEqual({
		ui: { visibility: ['model', 'app'], resourceUri },
		'ui/resourceUri': resourceUri,
	});
	expect(appToolMeta([app], 'search')).toEqual({ ui: { visibility: ['model', 'app'] } });
	expect(appToolMeta([app])).toEqual({ ui: { visibility: ['model'] } });
	expect(appToolMeta([], 'other')).toBeUndefined();
});

describe('app URI', () => {
	it('changes only when the content that the client loads changes', () => {
		const uri = appUri(app);
		expect(appUri({ ...app, name: 'Sales 2', samples: { open: { data: [1] } } })).toBe(uri);
		expect(appUri({ ...app, html: '<h1>New</h1>' })).not.toBe(uri);
		expect(appUri({ ...app, imageDomains: ['cdn.example.com'] })).not.toBe(uri);
	});

	it('still finds the app for the URI of an older version', () => {
		const changed = { ...app, html: '<h1>New</h1>' };
		expect(findAppByUri([changed], appUri(app))).toBe(changed);
		expect(findAppByUri([changed], 'ui://n8n-mcp/abc/cost.html')).toBeUndefined();
		expect(findAppByUri([changed], 'ui://other/abc/sales.html')).toBeUndefined();
	});
});

it('lets the client load images only from the domains of the app', () => {
	const csp = (value: McpServerApp) => appResource('ui://x', value)._meta.ui.csp;
	expect(csp(app).resourceDomains).toEqual([]);
	expect(csp({ ...app, imageDomains: ['cdn.example.com'] })).toEqual({
		connectDomains: [],
		resourceDomains: ['https://cdn.example.com'],
		frameDomains: [],
		baseUriDomains: [],
	});
});

describe('renameAppTools', () => {
	const calls = {
		...app,
		html: '<p>refresh</p><script>mcpApp.callTool(\'refresh\', {}); mcpApp.callTool("search")</script>',
		samples: { refresh: { data: [1] }, search: { data: [2] } },
	};
	const before = [
		{ key: 'refresh', toolName: 'refresh' },
		{ key: 'search', toolName: 'search' },
	];

	it('changes the calls and the sample data, and not other text', () => {
		const after = [{ key: 'refresh', toolName: 'reload' }, before[1]];
		expect(renameAppTools([calls], before, after)).toEqual([
			{
				...calls,
				html: '<p>refresh</p><script>mcpApp.callTool(\'reload\', {}); mcpApp.callTool("search")</script>',
				samples: { reload: { data: [1] }, search: { data: [2] } },
			},
		]);
	});

	it('handles two tools that swap names', () => {
		const after = [
			{ key: 'refresh', toolName: 'search' },
			{ key: 'search', toolName: 'refresh' },
		];
		expect(renameAppTools([calls], before, after)[0].samples).toEqual({
			search: { data: [1] },
			refresh: { data: [2] },
		});
	});

	it('gives the same apps when no name changed', () => {
		const apps = [calls];
		expect(renameAppTools(apps, before, before.slice(1))).toBe(apps);
	});
});

it('finds the calls of an app to tools that no app can use, one time for each tool', () => {
	const html =
		'<script>callTool("refresh"); callTool( "gone" ); callTool(\'gone\'); callTool("model_only"); callTool(name)</script>';
	const tools = [
		{ key: 'refresh', toolName: 'refresh' },
		{ key: 'other', toolName: 'model_only' },
	];
	expect(unavailableAppTools([{ ...app, html }], tools)).toEqual([
		{ appId: 'sales', appName: 'Sales', toolName: 'gone' },
		{ appId: 'sales', appName: 'Sales', toolName: 'model_only' },
	]);
});

it.each([
	['the model calls the entry tool', 'open', undefined, true, { appId: 'sales', event: 'opened' }],
	['the client shows no apps', 'open', undefined, false, undefined],
	[
		'the app names itself',
		'open',
		{ 'n8n.io/app': 'sales' },
		true,
		{ appId: 'sales', event: 'called' },
	],
	['the tool is app-only', 'refresh', undefined, true, { appId: 'sales', event: 'called' }],
	['the app ID is unknown', 'search', { 'n8n.io/app': 'gone' }, true, undefined],
] as const)('labels the call when %s', (_, key, meta, clientShowsApps, expected) => {
	expect(appCallOf([app], key, meta, clientShowsApps)).toEqual(expected);
});
