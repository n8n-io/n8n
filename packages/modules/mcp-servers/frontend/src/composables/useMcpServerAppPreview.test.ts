import type { McpServerApp, McpServerDetailResponse } from '@n8n/api-types';
import { effectScope, nextTick, reactive } from 'vue';

import { useMcpServerAppPreview } from './useMcpServerAppPreview';

const app: McpServerApp = {
	id: 'app',
	name: 'Orders',
	html: '<main></main>',
	entryToolIds: ['a', 'b'],
	appOnlyToolIds: ['c'],
	sharedToolIds: ['d'],
	samples: {
		list_orders: { data: [1] },
		recent: { data: [1, 2] },
		details: { data: { id: 2 } },
		other: { data: [3] },
	},
};
const tools = [
	{ id: 'a', toolName: 'list_orders' },
	{ id: 'b', toolName: 'recent' },
	{ id: 'c', toolName: 'details' },
	{ id: 'd', toolName: 'save' },
	// On the server, but not a tool of the app.
	{ id: 'e', toolName: 'other' },
] as McpServerDetailResponse['tools'];

function setup() {
	const props = reactive<{
		app: McpServerApp;
		server: Pick<McpServerDetailResponse, 'tools'>;
		samples?: McpServerApp['samples'];
	}>({ app, server: { tools } });
	const scope = effectScope();
	onTestFinished(() => scope.stop());
	return { props, preview: scope.run(() => useMcpServerAppPreview(props))! };
}

describe('useMcpServerAppPreview', () => {
	afterEach(() => vi.useRealTimers());

	it('starts at once with the first tool that opens the app, and gives each call its sample', () => {
		const { preview } = setup();
		const session = preview.session.value!;
		expect(session.entry).toBe('list_orders');
		expect(session.call({ name: 'list_orders' })).toEqual({
			content: [],
			structuredContent: { data: [1] },
		});
		expect(session.call({ name: 'details' }).structuredContent).toEqual({ data: { id: 2 } });
		expect(preview.missingSamples.value).toEqual([]);
	});

	describe('a call with arguments', () => {
		const rows = [
			{ id: 1, status: 'Open' },
			{ id: 2, status: 'Waiting' },
		];
		const call = (sample: McpServerApp['samples'][string], args: Record<string, unknown>) => {
			const { props, preview } = setup();
			props.samples = { list_orders: sample };
			const { structuredContent } = preview.session.value!.call({
				name: 'list_orders',
				arguments: args,
			});
			return { structuredContent, fixed: preview.fixedSamples.value };
		};

		it.each([
			['the rows that match', { status: 'open' }, [rows[0]]],
			['no rows for a value that the data does not have', { status: 'pending' }, []],
			['all rows for an empty filter', { status: '' }, rows],
		])('gets %s', (_, args, data) => {
			expect(call({ data: rows }, args)).toEqual({ structuredContent: { data }, fixed: [] });
		});

		it('says when the arguments cannot change the sample', () => {
			expect(call({ data: rows }, { query: 'late' })).toEqual({
				structuredContent: { data: rows },
				fixed: ['list_orders'],
			});
			// One row is often the answer of a tool that changes something.
			expect(call({ data: [rows[0]] }, { status: 'Closed' }).structuredContent).toEqual({
				data: [rows[0]],
			});
		});
	});

	it('gives an error, and no data, to a call of a tool that is not a tool of the app', () => {
		const { preview } = setup();
		const result = preview.session.value!.call({ name: 'other' });
		expect(result.isError).toBe(true);
		expect(result.structuredContent).toBeUndefined();
		// The tool has a sample, so this is not a sample that the user must add.
		expect(preview.missingSamples.value).toEqual([]);
	});

	it('names each tool of the app that was called and has no sample, one time', () => {
		const { preview } = setup();
		const session = preview.session.value!;
		expect(session.call({ name: 'save' }).isError).toBe(true);
		session.call({ name: 'save' });
		expect(preview.missingSamples.value).toEqual(['save']);
	});

	it('starts again when the user picks another tool that opens the app', async () => {
		const { preview } = setup();
		const first = preview.session.value!;
		first.call({ name: 'save' });
		preview.entryId.value = 'b';
		await nextTick();
		expect(preview.session.value!.id).not.toBe(first.id);
		expect(preview.session.value!.entry).toBe('recent');
		expect(preview.missingSamples.value).toEqual([]);
	});

	it('gives edited sample data to the running app, with no new start', async () => {
		const { props, preview } = setup();
		const first = preview.session.value!;
		first.call({ name: 'save' });
		const revision = preview.sampleRevision.value;

		props.samples = { list_orders: { data: ['New order'] }, save: { ok: true } };
		await nextTick();

		expect(preview.session.value).toBe(first);
		expect(preview.sampleRevision.value).toBe(revision + 1);
		expect(first.call({ name: 'list_orders' }).structuredContent).toEqual({ data: ['New order'] });
		// The tool has a sample now.
		expect(preview.missingSamples.value).toEqual([]);
	});

	it('keeps the warning of a tool that still has no sample after another tool gets one', async () => {
		const { props, preview } = setup();
		props.samples = { list_orders: { data: [1] } };
		await nextTick();
		const session = preview.session.value!;
		session.call({ name: 'save' });
		session.call({ name: 'details' });

		props.samples = { ...props.samples, save: { ok: true } };
		await nextTick();

		expect(preview.missingSamples.value).toEqual(['details']);
	});

	it('keeps the running app when a reload of the server gives the same app', async () => {
		const { props, preview } = setup();
		const first = preview.session.value;
		props.app = structuredClone(app);
		props.server = { tools: structuredClone(tools) };
		await nextTick();
		expect(preview.session.value).toBe(first);
	});

	it('starts again when the app changes', async () => {
		const { props, preview } = setup();
		const first = preview.session.value!;
		props.app = { ...app, html: '<main>New</main>' };
		await nextTick();
		expect(preview.session.value!.id).not.toBe(first.id);
	});

	it('has nothing to run when no tool on the server opens the app', async () => {
		const { props, preview } = setup();
		props.server = { tools: tools.filter(({ id }) => id !== 'a' && id !== 'b') };
		await nextTick();
		expect(preview.session.value).toBeNull();
		expect(preview.entries.value).toEqual([]);
	});
});
