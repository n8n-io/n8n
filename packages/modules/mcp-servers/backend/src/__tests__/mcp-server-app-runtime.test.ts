import { appToolMeta, supportsApps } from '../utils/mcp-server-app-runtime';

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

const app = {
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
	expect(appToolMeta(apps, 'v1', key)?.ui.visibility).toEqual(visibility);
});

it('links only the entry tool to the versioned resource with both URI keys', () => {
	expect(appToolMeta([app], 'v1', 'open')).toEqual({
		ui: { visibility: ['model', 'app'], resourceUri: 'ui://n8n-mcp/v1/sales.html' },
		'ui/resourceUri': 'ui://n8n-mcp/v1/sales.html',
	});
	expect(appToolMeta([app], 'v1', 'search')).toEqual({ ui: { visibility: ['model', 'app'] } });
	expect(appToolMeta([app], 'v1')).toEqual({ ui: { visibility: ['model'] } });
	expect(appToolMeta([], 'v1', 'other')).toBeUndefined();
});
