import { effectScope } from 'vue';

import { defaultToolCallFilters, useMcpServerToolCalls } from './useMcpServerToolCalls';

const api = vi.hoisted(() => ({
	listMcpServerToolCalls: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));

const flushPromises = async () => await new Promise((resolve) => setTimeout(resolve));

const PROJECT_ID = 'project-1';
const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';
const USER_ID = '0190a8d6-4a2e-7000-8000-0000000000a1';

/** The query of the last list request. */
function lastQuery() {
	const calls = api.listMcpServerToolCalls.mock.calls;
	return calls[calls.length - 1][3] as Record<string, unknown>;
}

async function setup() {
	const scope = effectScope();
	const logs = scope.run(() => useMcpServerToolCalls(PROJECT_ID, SERVER_ID))!;
	onTestFinished(() => scope.stop());
	await flushPromises();
	return logs;
}

describe('useMcpServerToolCalls', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		api.listMcpServerToolCalls.mockResolvedValue({
			items: [],
			total: 60,
			filters: { tools: [], callers: [] },
		});
	});

	it('sends the offset of the page, and goes back to the first page when the page size changes', async () => {
		const logs = await setup();
		expect(lastQuery()).toEqual(expect.objectContaining({ limit: 25, offset: 0 }));

		logs.setPage(1, 25);
		await flushPromises();
		expect(lastQuery()).toEqual(expect.objectContaining({ limit: 25, offset: 25 }));

		logs.setPage(1, 50);
		await flushPromises();
		expect(logs.page.value).toBe(0);
		expect(lastQuery()).toEqual(expect.objectContaining({ limit: 50, offset: 0 }));
	});

	it('sends the filters together across pages and clears them on reset', async () => {
		const logs = await setup();
		logs.setPage(2, 25);
		await flushPromises();

		logs.setFilters({
			...defaultToolCallFilters(),
			toolName: 'get_pipeline',
			userId: USER_ID,
			status: 'error',
			target: 'preview',
		});
		await flushPromises();
		expect(lastQuery()).toEqual(
			expect.objectContaining({
				toolName: 'get_pipeline',
				userId: USER_ID,
				status: 'error',
				target: 'preview',
				offset: 0,
			}),
		);
		expect(logs.popoverFilterCount.value).toBe(3);

		logs.setPage(1, 25);
		await flushPromises();
		expect(lastQuery()).toMatchObject({ target: 'preview', offset: 25 });

		logs.resetFilters();
		await flushPromises();
		expect(lastQuery()).toEqual(
			expect.objectContaining({
				toolName: undefined,
				userId: undefined,
				status: undefined,
				target: undefined,
			}),
		);
		expect(logs.hasActiveFilters.value).toBe(false);
	});
});
