import type { AgentProviderModelsResponse } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import { useInstalledChatModels } from '@/features/agents/composables/useInstalledChatModels';

type Credential = { id: string; name: string; type: string };

const credentialsByType = vi.hoisted(() => ({ value: {} as Record<string, Credential[]> }));
const agentScopeLoaded = vi.hoisted(() => ({ value: true }));
const getChatModelNodes = vi.hoisted(() =>
	vi.fn<typeof import('@/features/agents/composables/useAgentApi')['getChatModelNodes']>(),
);
const getProviderModels = vi.hoisted(() =>
	vi.fn<typeof import('@/features/agents/composables/useAgentApi')['getProviderModels']>(),
);

vi.mock('@/features/agents/composables/useAgentApi', () => ({
	getChatModelNodes,
	getProviderModels,
}));

vi.mock('@/features/credentials/credentials.store', () => ({
	useCredentialsStore: () => ({
		getUsableCredentialsForScope: ({ forAgent }: { forAgent?: boolean }) =>
			forAgent && agentScopeLoaded.value
				? Object.fromEntries(
						Object.values(credentialsByType.value)
							.flat()
							.map((credential) => [credential.id, credential]),
					)
				: undefined,
		getCredentialById: (id: string) =>
			Object.values(credentialsByType.value)
				.flat()
				.find((credential) => credential.id === id),
	}),
}));

function modelsResponse(...ids: string[]): AgentProviderModelsResponse {
	return {
		provider: 'community',
		verified: true,
		models: ids.map((id) => ({ id, name: id, toolCall: true })),
	};
}

const gatewayNode = {
	nodeType: 'CUSTOM.gatewayChatModel',
	displayName: 'Gateway Chat Model',
	credentialTypes: ['gatewayApi'],
};

describe('useInstalledChatModels', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
		vi.clearAllMocks();
		agentScopeLoaded.value = true;
		credentialsByType.value = {
			gatewayApi: [
				{ id: 'cred-b', name: 'B gateway', type: 'gatewayApi' },
				{ id: 'cred-a', name: 'A gateway', type: 'gatewayApi' },
			],
			openAiApi: [{ id: 'openai-cred', name: 'OpenAI', type: 'openAiApi' }],
		};
		getChatModelNodes.mockResolvedValue([gatewayNode]);
		getProviderModels.mockResolvedValue({
			provider: 'community',
			verified: true,
			models: [{ id: 'mistral-small-4', name: 'Mistral Small 4', toolCall: true }],
		});
	});

	it('lists the models of the first credential of each installed node', async () => {
		const { groups } = useInstalledChatModels('project-1', null);
		await flushPromises();

		expect(groups.value).toEqual([
			{
				...gatewayNode,
				credentialId: 'cred-a',
				credentials: [
					{ id: 'cred-a', name: 'A gateway' },
					{ id: 'cred-b', name: 'B gateway' },
				],
				models: [{ id: 'mistral-small-4', name: 'Mistral Small 4' }],
				isLoading: false,
				unavailable: false,
			},
		]);
		expect(getChatModelNodes).toHaveBeenCalledWith(expect.anything(), 'project-1');
		expect(getProviderModels).toHaveBeenCalledWith(
			expect.anything(),
			'project-1',
			'community',
			'cred-a',
		);
	});

	it('offers no credential until the credentials of the agent are loaded', async () => {
		agentScopeLoaded.value = false;
		const { groups } = useInstalledChatModels('project-1', null);
		await flushPromises();

		expect(groups.value[0]).toMatchObject({ credentialId: null, credentials: [] });
		expect(getProviderModels).not.toHaveBeenCalled();
	});

	it('prefers the credential that the user picked, then the saved one', async () => {
		const bound = ref<string | null>('cred-b');
		const { groups, selectCredential } = useInstalledChatModels('project-1', bound);
		await flushPromises();
		expect(groups.value[0]?.credentialId).toBe('cred-b');

		selectCredential('CUSTOM.gatewayChatModel', 'cred-a');
		await flushPromises();
		expect(
			groups.value[0]?.credentialId,
			'the picked credential shows its models before the user saves it with a model',
		).toBe('cred-a');
		expect(getProviderModels).toHaveBeenLastCalledWith(
			expect.anything(),
			'project-1',
			'community',
			'cred-a',
		);
	});

	it('forgets the picked credential when another agent with its own credential opens', async () => {
		const bound = ref<string | null>(null);
		const { groups, selectCredential } = useInstalledChatModels('project-1', bound);
		selectCredential('CUSTOM.gatewayChatModel', 'cred-a');
		await flushPromises();

		bound.value = 'cred-b';
		await flushPromises();

		expect(
			groups.value[0]?.credentialId,
			'the next agent shows its saved credential, not the pick of the agent before',
		).toBe('cred-b');
	});

	it('loads the models again in the new project after a project switch', async () => {
		const projectId = ref('project-1');
		const { groups } = useInstalledChatModels(projectId, null);
		await flushPromises();

		getProviderModels.mockResolvedValue(modelsResponse('project-2-model'));
		projectId.value = 'project-2';
		await flushPromises();

		expect(getProviderModels).toHaveBeenLastCalledWith(
			expect.anything(),
			'project-2',
			'community',
			'cred-a',
		);
		expect(groups.value[0]?.models).toEqual([{ id: 'project-2-model', name: 'project-2-model' }]);
	});

	it('ignores a model list that arrives after a project switch', async () => {
		let resolveOldList: (value: AgentProviderModelsResponse) => void = () => {};
		getProviderModels.mockReturnValueOnce(new Promise((resolve) => (resolveOldList = resolve)));
		const projectId = ref('project-1');
		const { groups } = useInstalledChatModels(projectId, null);
		await flushPromises();

		getProviderModels.mockResolvedValue(modelsResponse('project-2-model'));
		projectId.value = 'project-2';
		await flushPromises();
		resolveOldList(modelsResponse('project-1-model'));
		await flushPromises();

		expect(groups.value[0]?.models).toEqual([{ id: 'project-2-model', name: 'project-2-model' }]);
	});

	it('marks the models of a node as unavailable when the node cannot list them', async () => {
		getProviderModels.mockRejectedValue(new Error('gateway down'));

		const { groups } = useInstalledChatModels('project-1', null);
		await flushPromises();

		expect(groups.value[0]).toMatchObject({ models: [], isLoading: false, unavailable: true });
	});

	it('finds the node of a saved config by the type of its credential', async () => {
		const { groupOfCredential } = useInstalledChatModels('project-1', null);
		await flushPromises();

		expect(groupOfCredential('cred-b')?.nodeType).toBe('CUSTOM.gatewayChatModel');
		expect(groupOfCredential('openai-cred')).toBeUndefined();
	});

	it('offers no nodes when the list cannot be loaded', async () => {
		getChatModelNodes.mockRejectedValue(new Error('offline'));

		const { groups } = useInstalledChatModels('project-1', null);
		await flushPromises();

		expect(groups.value).toEqual([]);
	});
});
