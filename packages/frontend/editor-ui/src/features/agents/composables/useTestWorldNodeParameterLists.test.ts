import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick, ref } from 'vue';
import * as nodeTypesApi from '@n8n/rest-api-client/api/nodeTypes';
import type { OptionsRequestDto, ResourceLocatorRequestDto } from '@n8n/api-types';

import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

import { getAgentTestWorldList } from './useAgentApi';
import {
	type TestWorldChat,
	useShownTestChat,
	useTestWorldNodeParameterLists,
} from './useTestWorldNodeParameterLists';

vi.mock('./useAgentApi', () => ({ getAgentTestWorldList: vi.fn() }));
vi.mock('@n8n/rest-api-client/api/nodeTypes', () => ({
	getNodeParameterOptions: vi.fn(),
	getResourceLocatorResults: vi.fn(),
	getResourceMapperFields: vi.fn(),
}));

const teams: OptionsRequestDto = {
	path: 'parameters.teamId',
	nodeTypeAndVersion: { name: 'n8n-nodes-base.linearTool', version: 1.1 },
	currentNodeParameters: {},
	methodName: 'getTeams',
};

const channels: ResourceLocatorRequestDto = {
	path: 'parameters.channelId',
	nodeTypeAndVersion: { name: 'n8n-nodes-base.slackTool', version: 2.3 },
	currentNodeParameters: {},
	methodName: 'getChannels',
};

describe('useTestWorldNodeParameterLists', () => {
	const shownChat = ref<TestWorldChat | null>(null);
	let builder: ReturnType<typeof effectScope>;
	let form: ReturnType<typeof effectScope>;
	let hint: Readonly<{ value: string | undefined }>;
	const onTestWorldList = vi.fn();

	beforeEach(async () => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		shownChat.value = { projectId: 'project-1', agentId: 'agent-1', testChatId: 'chat-1' };
		builder = effectScope();
		builder.run(() => useShownTestChat(shownChat));
		form = effectScope();
		hint = form.run(() => useTestWorldNodeParameterLists(() => 'agent-1', onTestWorldList))!.hint;
		await nextTick();
	});

	afterEach(() => {
		form.stop();
		builder.stop();
	});

	it('loads the lists of a node tool from the test world of the shown chat', async () => {
		vi.mocked(getAgentTestWorldList).mockResolvedValueOnce({
			result: [{ name: 'Engineering', value: 'team-1' }],
		});

		await expect(useNodeTypesStore().getNodeParameterOptions(teams)).resolves.toEqual([
			{ name: 'Engineering', value: 'team-1' },
		]);
		expect(getAgentTestWorldList).toHaveBeenCalledWith(
			expect.anything(),
			'project-1',
			'agent-1',
			'options',
			{ ...teams, testChatId: 'chat-1' },
		);
		expect(nodeTypesApi.getNodeParameterOptions).not.toHaveBeenCalled();
		expect(hint.value).toBeUndefined();
	});

	it('reports the items of a list only when the test world served them', async () => {
		const store = useNodeTypesStore();
		const items = [{ name: 'Engineering', value: 'team-1' }];
		vi.mocked(getAgentTestWorldList)
			.mockResolvedValueOnce({ result: [{ name: 'Europe/Berlin', value: 'Europe/Berlin' }] })
			.mockResolvedValueOnce({ result: items, fromTestWorld: true })
			.mockResolvedValueOnce({ result: { results: items }, fromTestWorld: true });

		await store.getNodeParameterOptions(teams);
		expect(onTestWorldList).not.toHaveBeenCalled();

		await store.getNodeParameterOptions(teams);
		await store.getResourceLocatorResults(channels);
		expect(onTestWorldList.mock.calls).toEqual([
			['parameters.teamId', items],
			['parameters.channelId', items],
		]);
	});

	it('shows the hint of an empty list', async () => {
		vi.mocked(getAgentTestWorldList).mockResolvedValueOnce({
			result: { results: [] },
			hint: 'Send a message in the test chat first.',
		});

		await expect(useNodeTypesStore().getResourceLocatorResults(channels)).resolves.toEqual({
			results: [],
		});
		expect(hint.value).toBe('Send a message in the test chat first.');
		expect(nodeTypesApi.getResourceLocatorResults).not.toHaveBeenCalled();
	});

	it('keeps the hint of a list while another list of the form loads', async () => {
		const store = useNodeTypesStore();
		vi.mocked(getAgentTestWorldList)
			.mockResolvedValueOnce({
				result: { results: [] },
				hint: 'Send a message in the test chat first.',
			})
			.mockResolvedValueOnce({ result: [{ name: 'Engineering', value: 'team-1' }] })
			.mockResolvedValueOnce({ result: { results: [{ name: 'general', value: 'C1' }] } });

		await store.getResourceLocatorResults(channels);
		await store.getNodeParameterOptions(teams);
		expect(hint.value).toBe('Send a message in the test chat first.');

		await store.getResourceLocatorResults(channels);
		expect(hint.value).toBeUndefined();
	});

	it('shows each different hint of the lists once', async () => {
		const store = useNodeTypesStore();
		vi.mocked(getAgentTestWorldList)
			.mockResolvedValueOnce({ result: { results: [] }, hint: 'No channels yet.' })
			.mockResolvedValueOnce({ result: [], hint: 'No teams yet.' })
			.mockResolvedValueOnce({ result: [], hint: 'No teams yet.' });

		await store.getResourceLocatorResults(channels);
		await store.getNodeParameterOptions(teams);
		await store.getNodeParameterOptions(teams);

		expect(hint.value).toBe('No channels yet. No teams yet.');
	});

	it('loads the fields of a resource mapper from the test world', async () => {
		const fields = { fields: [] };
		vi.mocked(getAgentTestWorldList).mockResolvedValueOnce({ result: fields });
		const mapper = { ...teams, methodName: 'getMappingColumns' };

		await expect(useNodeTypesStore().getResourceMapperFields(mapper)).resolves.toEqual(fields);
		expect(getAgentTestWorldList).toHaveBeenCalledWith(
			expect.anything(),
			'project-1',
			'agent-1',
			'resource-mapper-fields',
			{ ...mapper, testChatId: 'chat-1' },
		);
		expect(nodeTypesApi.getResourceMapperFields).not.toHaveBeenCalled();
	});

	it('drops a list of the chat that the builder showed before', async () => {
		let answer: (value: Awaited<ReturnType<typeof getAgentTestWorldList>>) => void = () => {};
		vi.mocked(getAgentTestWorldList).mockReturnValueOnce(
			new Promise((resolve) => (answer = resolve)),
		);
		const options = useNodeTypesStore().getNodeParameterOptions(teams);

		shownChat.value = { projectId: 'project-1', agentId: 'agent-1', testChatId: 'chat-2' };
		await nextTick();
		answer({ result: [{ name: 'Old', value: 'old' }], hint: 'Old hint' });

		await expect(options).rejects.toThrow('The test chat changed. Open the list again.');
		expect(hint.value).toBeUndefined();
	});

	it('marks the node setting lists as test world lists while the builder shows the chat', () => {
		expect(useNodeTypesStore().isParameterListSourceActive).toBe(true);
	});

	it('keeps the lists marked as test world lists when a list fails to load', async () => {
		vi.mocked(getAgentTestWorldList).mockRejectedValueOnce(new Error('The test world is gone.'));

		await expect(useNodeTypesStore().getNodeParameterOptions(teams)).rejects.toThrow(
			'The test world is gone.',
		);
		expect(useNodeTypesStore().isParameterListSourceActive).toBe(true);
	});

	it.each([
		['the builder shows no test chat', () => (shownChat.value = null)],
		['the form closes', () => form.stop()],
		['the builder closes on a route change', () => builder.stop()],
		[
			'the builder shows another agent',
			() => (shownChat.value = { projectId: 'p', agentId: 'a2' }),
		],
	])('loads the lists from the REST API again when %s', async (_case, change) => {
		change();
		await nextTick();

		await useNodeTypesStore().getNodeParameterOptions(teams);

		expect(useNodeTypesStore().isParameterListSourceActive).toBe(false);
		expect(nodeTypesApi.getNodeParameterOptions).toHaveBeenCalled();
		expect(getAgentTestWorldList).not.toHaveBeenCalled();
	});

	it('does not mark the lists of the normal node editor', () => {
		form.stop();
		builder.stop();
		setActivePinia(createPinia());

		expect(useNodeTypesStore().isParameterListSourceActive).toBe(false);
	});
});
