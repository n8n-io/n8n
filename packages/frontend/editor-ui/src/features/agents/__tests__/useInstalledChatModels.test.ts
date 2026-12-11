import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import { useInstalledChatModels } from '../composables/useInstalledChatModels';

type Credential = { id: string; name: string; type: string };

const credentialsByType = vi.hoisted(() => ({ value: {} as Record<string, Credential[]> }));
const getChatModelNodes = vi.hoisted(() => vi.fn());
const getProviderModels = vi.hoisted(() => vi.fn());

vi.mock('../composables/useAgentApi', () => ({ getChatModelNodes, getProviderModels }));

vi.mock('@/features/credentials/credentials.store', () => ({
	useCredentialsStore: () => ({
		getUsableCredentialByType: (type: string) => credentialsByType.value[type] ?? [],
		getCredentialById: (id: string) =>
			Object.values(credentialsByType.value)
				.flat()
				.find((credential) => credential.id === id),
	}),
}));

const gatewayNode = {
	nodeType: 'CUSTOM.gatewayChatModel',
	displayName: 'Gateway Chat Model',
	credentialTypes: ['gatewayApi'],
};

describe('useInstalledChatModels', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
		vi.clearAllMocks();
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

	it('prefers the saved credential, then the one the user picked', async () => {
		const bound = ref<string | null>('cred-b');
		const { groups, selectCredential } = useInstalledChatModels('project-1', bound);
		await flushPromises();
		expect(groups.value[0]?.credentialId).toBe('cred-b');

		bound.value = 'openai-cred';
		selectCredential('CUSTOM.gatewayChatModel', 'cred-b');
		await flushPromises();
		expect(groups.value[0]?.credentialId).toBe('cred-b');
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
