import {
	applyMcpServerAppPatch,
	mcpServerAppForReading,
	mcpServerAppSummary,
} from '../mcp-server-app-patch.schema';
import { mcpServerAppSchema, type McpServerApp } from '../mcp-server.schema';

const TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a02';
const OTHER_TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a03';
const PHOTO = 'iVBORw0KGgo'.repeat(40);
const OTHER_PHOTO = 'R0lGODlhAQAB'.repeat(40);

const listings: McpServerApp = {
	id: 'listings',
	name: 'New listings',
	html: `<style>.eyebrow{color:var(--accent)}</style><div class="eyebrow">LISBON</div><img src="data:image/png;base64,${PHOTO}">`,
	entryToolIds: [TOOL_ID],
	appOnlyToolIds: [],
	sharedToolIds: [],
	samples: { list_homes: { data: [{ city: 'Lisbon' }] }, get_home: { city: 'Lisbon' } },
};
const tasks: McpServerApp = {
	...listings,
	id: 'tasks',
	name: 'Tasks',
	html: '<p>Tasks</p>',
	entryToolIds: [OTHER_TOOL_ID],
	samples: { list_tasks: { data: [] } },
};

function patched(...args: Parameters<typeof applyMcpServerAppPatch>) {
	const result = applyMcpServerAppPatch(...args);
	if ('error' in result) throw new Error(result.error);
	return result.apps;
}

describe('applyMcpServerAppPatch', () => {
	it('changes one place in the HTML and keeps the other apps and fields', () => {
		const apps = patched([listings, tasks], {
			id: 'listings',
			htmlEdits: [{ oldString: 'color:var(--accent)', newString: 'color:#e99a44' }],
		});

		expect(apps).toEqual([
			{ ...listings, html: listings.html.replace('var(--accent)', '#e99a44') },
			tasks,
		]);
	});

	it('applies the edits in order, and replaces each occurrence only with replaceAll', () => {
		const [app] = patched([{ ...tasks, html: '<p>a</p><p>a</p>' }], {
			id: 'tasks',
			htmlEdits: [
				{ oldString: '<p>a</p>', newString: '<p>$&b</p>', replaceAll: true },
				{ oldString: '<p>$&b</p><p>', newString: '<p>' },
			],
		});

		expect(app.html).toBe('<p>$&b</p>');
	});

	it.each([
		[{ oldString: '<p>Missing</p>', newString: '' }, 'does not contain "<p>Missing</p>"'],
		[{ oldString: 'a', newString: 'b' }, 'contains "a" 2 times'],
	])('gives the reason when the edit %j does not apply', (edit, reason) => {
		const result = applyMcpServerAppPatch([{ ...tasks, html: '<p>a</p><p>a</p>' }], {
			id: 'tasks',
			htmlEdits: [{ oldString: '</p><p>', newString: '</p> <p>' }, edit],
		});

		expect(result).toEqual({ error: expect.stringContaining(reason) });
	});

	it('refuses edits that multiply the HTML, before it builds the text', () => {
		const htmlEdits = Array.from({ length: 50 }, () => ({
			oldString: 'a',
			newString: 'a'.repeat(1000),
			replaceAll: true,
		}));
		expect(applyMcpServerAppPatch([tasks], { id: 'tasks', htmlEdits })).toEqual({
			error: expect.stringContaining('more than 100000 characters'),
		});
	});

	it('replaces the sample of one tool, removes a sample with null, and keeps the others', () => {
		const [app] = patched([listings], {
			id: 'listings',
			samples: { get_home: null, book_visit: { booked: true } },
		});

		expect(app.samples).toEqual({
			list_homes: listings.samples.list_homes,
			book_visit: { booked: true },
		});
	});

	it('adds an app with an ID that the server does not have', () => {
		const apps = patched([listings], {
			id: 'tasks',
			name: 'Tasks',
			html: '<p>Tasks</p>',
			entryToolIds: [OTHER_TOOL_ID],
			samples: { list_tasks: { data: [] } },
		});

		expect(apps).toEqual([listings, tasks]);
	});

	it('refuses an unknown app ID without the fields of a new app', () => {
		expect(applyMcpServerAppPatch([listings], { id: 'listing', name: 'Homes' })).toEqual({
			error: expect.stringContaining('The server has no app "listing"'),
		});
	});

	it('removes one app, and refuses to remove an app that the server does not have', () => {
		expect(patched([listings, tasks], { id: 'listings', remove: true })).toEqual([tasks]);
		expect(applyMcpServerAppPatch([tasks], { id: 'listings', remove: true })).toEqual({
			error: 'The server has no app "listings".',
		});
	});

	it('refuses a result that breaks the rules of the apps, and names the field', () => {
		expect(
			applyMcpServerAppPatch([listings, tasks], { id: 'tasks', entryToolIds: [TOOL_ID] }),
		).toEqual({ error: expect.stringContaining('one app per entry tool') });
		expect(applyMcpServerAppPatch([tasks], { id: 'tasks', html: 'x'.repeat(100_001) })).toEqual({
			error: expect.stringContaining('html: '),
		});
	});
});

describe('imageDomains', () => {
	it('keeps the list until a patch replaces it, and removes the field for an empty list', () => {
		const imageDomains = ['cdn.example.com', '*.example.org'];
		const added = patched([tasks], { id: 'tasks', imageDomains });
		expect(added[0].imageDomains).toEqual(imageDomains);
		expect(patched(added, { id: 'tasks', name: 'To do' })[0].imageDomains).toEqual(imageDomains);
		expect(patched(added, { id: 'tasks', imageDomains: [] })).toEqual([tasks]);
	});

	it.each([
		'https://cdn.example.com',
		'cdn.example.com/path',
		'example.com; script-src *',
		'*',
		'*.com',
		'localhost',
		'10.0.0.1',
	])('refuses %s', (domain) => {
		expect(mcpServerAppSchema.shape.imageDomains.safeParse([domain]).success).toBe(false);
	});
});

describe('mcpServerAppForReading', () => {
	const withPhotoSample = {
		...listings,
		samples: { list_homes: { data: [{ photo: OTHER_PHOTO }] } },
	};
	const read = mcpServerAppForReading(withPhotoSample);
	const htmlPlaceholder = `[base64 ${/\[base64 ([0-9a-f]{8}),/.exec(read.html)?.[1]}, ${PHOTO.length} characters omitted]`;

	it('replaces long base64 runs in the HTML and the samples with placeholders', () => {
		expect(read.html).toBe(
			`<style>.eyebrow{color:var(--accent)}</style><div class="eyebrow">LISBON</div><img src="data:image/png;base64,${htmlPlaceholder}">`,
		);
		expect(JSON.stringify(read.samples)).toMatch(
			new RegExp(`"photo":"\\[base64 [0-9a-f]{8}, ${OTHER_PHOTO.length} characters omitted\\]"`),
		);
		expect(mcpServerAppForReading(tasks)).toEqual(tasks);
	});

	it('puts the data back for the placeholders of a patch', () => {
		const [app] = patched([withPhotoSample], {
			id: 'listings',
			html: `<main><img src="data:image/png;base64,${htmlPlaceholder}"></main>`,
			htmlEdits: [
				{
					oldString: `<img src="data:image/png;base64,${htmlPlaceholder}">`,
					newString: `<img alt="Home" src="data:image/png;base64,${htmlPlaceholder}">`,
				},
			],
			samples: { list_homes: read.samples.list_homes },
		});

		expect(app.html).toBe(`<main><img alt="Home" src="data:image/png;base64,${PHOTO}"></main>`);
		expect(app.samples).toEqual(withPhotoSample.samples);
	});

	it('refuses a placeholder that names no data of the draft', () => {
		expect(
			applyMcpServerAppPatch([tasks], {
				id: 'tasks',
				html: '<img src="data:image/png;base64,[base64 0a1b2c3d, 440 characters omitted]">',
			}),
		).toEqual({ error: expect.stringContaining('placeholder') });
	});
});

describe('mcpServerAppSummary', () => {
	it('gives the tools and the size of an app without its HTML and sample data', () => {
		expect(mcpServerAppSummary(listings)).toEqual({
			id: 'listings',
			name: 'New listings',
			entryToolIds: [TOOL_ID],
			appOnlyToolIds: [],
			sharedToolIds: [],
			sampleToolNames: ['list_homes', 'get_home'],
			htmlLength: listings.html.length,
		});
	});
});
