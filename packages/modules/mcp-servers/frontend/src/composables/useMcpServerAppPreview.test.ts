import type { McpServerApp, McpServerDetailResponse } from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { effectScope, reactive } from 'vue';

import { useMcpServerAppPreview } from './useMcpServerAppPreview';

vi.mock('@n8n/rest-api-client', () => ({ makeRestApiRequest: vi.fn() }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));

function setup() {
	const app: McpServerApp = {
		id: 'app',
		name: 'Orders',
		html: '<main></main>',
		entryToolIds: ['a', 'b'],
		appOnlyToolIds: ['c'],
		sharedToolIds: ['d'],
		samples: { recent: { data: [1, 2] }, details: { data: { id: 2 } }, other: { data: [3] } },
	};
	const server = reactive({
		id: 'server',
		projectId: 'project',
		draftVersionId: 'v1',
		tools: [
			{ id: 'a', toolName: 'all' },
			{ id: 'b', toolName: 'recent' },
			{ id: 'c', toolName: 'details' },
			{ id: 'd', toolName: 'save' },
			{ id: 'e', toolName: 'other' },
		],
	} as McpServerDetailResponse);
	const scope = effectScope();
	onTestFinished(() => scope.stop());
	return { server, preview: scope.run(() => useMcpServerAppPreview({ app, server }))! };
}

describe('MCP app preview', () => {
	beforeEach(() => vi.clearAllMocks());

	it('uses sample data for the selected entry and app calls, and records their input and output', async () => {
		const { preview } = setup();
		expect(preview.session.value).toBeNull();
		preview.entryId.value = 'b';
		preview.input.value = '{"limit":2}';
		preview.start();
		const session = preview.session.value!;
		expect(session.entry).toEqual({ name: 'recent', arguments: { limit: 2 } });
		expect(await session.call(session.entry)).toMatchObject({
			structuredContent: { data: [1, 2] },
		});
		const details = await session.call({ name: 'details', arguments: { id: 2 } });
		expect(details.structuredContent).toEqual({ data: { id: 2 } });
		expect(preview.calls.value[0]).toMatchObject({
			name: 'details',
			input: { id: 2 },
			result: details,
		});
		expect(makeRestApiRequest).not.toHaveBeenCalled();
	});

	it.each(['other', 'save'])(
		'does not send sample data for an unavailable tool or missing sample: %s',
		async (name) => {
			const { preview } = setup();
			preview.start();
			const result = await preview.session.value!.call({ name });
			expect(result.isError).toBe(true);
			expect(result.structuredContent).toBeUndefined();
			expect(makeRestApiRequest).not.toHaveBeenCalled();
		},
	);

	it('asks before each draft call, including the first, and uses the saved tool ID', async () => {
		const { preview } = setup();
		preview.mode.value = 'live';
		preview.start();
		const session = preview.session.value!;
		const first = session.call(session.entry);
		expect(preview.pending.value).toMatchObject({ name: 'all', input: {} });
		expect(makeRestApiRequest).not.toHaveBeenCalled();
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce({
			content: [],
			structuredContent: { data: [5] },
		});
		preview.pending.value!.decide(true);
		expect(await first).toMatchObject({ structuredContent: { data: [5] } });
		expect(makeRestApiRequest).toHaveBeenCalledWith(
			{},
			'POST',
			'/projects/project/mcp-servers/server/apps/preview-call',
			{
				draftVersionId: 'v1',
				appId: 'app',
				toolId: 'a',
				arguments: {},
			},
		);
		const next = session.call({ name: 'save', arguments: { id: 5 } });
		expect(preview.pending.value).toMatchObject({ name: 'save', input: { id: 5 } });
		preview.pending.value!.decide(false);
		expect((await next).isError).toBe(true);
		expect(preview.pending.value).toBeNull();
		expect(makeRestApiRequest).toHaveBeenCalledTimes(1);
	});

	it('keeps only one pending call and does not pass request errors to the app', async () => {
		const { preview } = setup();
		preview.mode.value = 'live';
		preview.start();
		const session = preview.session.value!;
		const first = session.call(session.entry);
		const second = session.call({ name: 'save' });
		expect(preview.pending.value?.name).toBe('all');
		expect((await second).isError).toBe(true);
		vi.mocked(makeRestApiRequest).mockRejectedValueOnce(new Error('Request details'));
		preview.pending.value!.decide(true);
		const result = await first;
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result)).not.toContain('Request details');
		expect(preview.busy.value).toBe(false);
	});

	it('discards an approval and closes the previous session when the draft changes', async () => {
		const { preview, server } = setup();
		preview.mode.value = 'live';
		preview.start();
		const session = preview.session.value!;
		const request = session.call(session.entry);
		preview.pending.value!.decide(true);
		server.draftVersionId = 'v2';
		expect(preview.mode.value).toBe('sample');
		expect(preview.session.value).toBeNull();
		expect(preview.pending.value).toBeNull();
		expect((await request).isError).toBe(true);
		expect((await session.call({ name: 'recent' })).isError).toBe(true);
		expect(preview.calls.value).toEqual([]);
		expect(makeRestApiRequest).not.toHaveBeenCalled();
	});
});
