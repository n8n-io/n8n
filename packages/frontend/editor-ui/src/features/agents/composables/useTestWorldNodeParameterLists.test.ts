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

	beforeEach(async () => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		shownChat.value = { projectId: 'project-1', agentId: 'agent-1', testChatId: 'chat-1' };
		builder = effectScope();
		builder.run(() => useShownTestChat(shownChat));
		form = effectScope();
		hint = form.run(() => useTestWorldNodeParameterLists(() => 'agent-1'))!.hint;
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

	it.each([
		['the builder shows no test chat', () => (shownChat.value = null)],
		['the form closes', () => form.stop()],
		[
			'the builder shows another agent',
			() => (shownChat.value = { projectId: 'p', agentId: 'a2' }),
		],
	])('loads the lists from the REST API again when %s', async (_case, change) => {
		change();
		await nextTick();

		await useNodeTypesStore().getNodeParameterOptions(teams);

		expect(nodeTypesApi.getNodeParameterOptions).toHaveBeenCalled();
		expect(getAgentTestWorldList).not.toHaveBeenCalled();
	});
});
