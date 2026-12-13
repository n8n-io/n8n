import { createComponentRenderer } from '@/__tests__/render';
import { chatHubLLMProviderSchema, chatHubVectorStoreProviderSchema } from '@n8n/api-types';
import { EMBEDDINGS_NODE_TYPE_MAP } from '@n8n/chat-hub';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createChatHubModuleSettings } from './__test__/data';
import ChatHubSemanticSearchSettings from './ChatHubSemanticSearchSettings.vue';
import { providerDisplayNames, vectorStoreProviderDisplayNames } from './constants';

const { updateSemanticSearchSettingsApi } = vi.hoisted(() => ({
	updateSemanticSearchSettingsApi: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./chat.api', () => ({
	updateSemanticSearchSettingsApi,
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: vi.fn(), showMessage: vi.fn() }),
}));

vi.mock('./chat.store', async () => {
	const { defineStore } = await import('pinia');
	const { ref } = await import('vue');

	return {
		useChatStore: defineStore('chatHubSemanticSearchTest', () => ({
			semanticSearchReadiness: ref({
				isReadyForCurrentUser: true,
				vectorStoreIssue: undefined,
				embeddingIssue: undefined,
			}),
		})),
	};
});

const renderComponent = createComponentRenderer(ChatHubSemanticSearchSettings, {
	global: {
		stubs: {
			CredentialPicker: { template: '<div data-test-id="credential-picker" />' },
			// The select file name is Select, which is the name Vue Test Utils stubs.
			Select: {
				props: ['modelValue', 'items'],
				emits: ['update:modelValue'],
				template:
					'<select :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="item in items" :key="item.value" :value="item.value">{{ item.label }}</option></select>',
			},
		},
	},
});

const embeddingProviders = chatHubLLMProviderSchema.options.filter((provider) =>
	Object.hasOwn(EMBEDDINGS_NODE_TYPE_MAP, provider),
);

function selectOffering(label: string): HTMLSelectElement {
	const found = Array.from(document.querySelectorAll('select')).find((select) =>
		Array.from(select.options).some((option) => option.textContent === label),
	);
	if (!found) {
		throw new Error(`No select offers ${label}`);
	}
	return found;
}

async function choose(select: HTMLSelectElement, value: string) {
	await userEvent.selectOptions(select, value);
	await flushPromises();
}

describe('ChatHubSemanticSearchSettings', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('saves each provider the dropdowns select', async () => {
		const pinia = createTestingPinia();
		const settingsStore = useSettingsStore(pinia);
		settingsStore.moduleSettings = {
			'chat-hub': createChatHubModuleSettings(),
		};

		renderComponent({ pinia });

		const vectorSelect = selectOffering(vectorStoreProviderDisplayNames.pgvector);
		const embeddingSelect = selectOffering(providerDisplayNames.azureEntraId);
		expect(vectorSelect.className).toContain('typeSelect');
		expect(embeddingSelect.className).toContain('typeSelect');

		for (const provider of chatHubVectorStoreProviderSchema.options) {
			const callsBefore = updateSemanticSearchSettingsApi.mock.calls.length;
			await choose(vectorSelect, provider);
			if (provider === 'qdrant') {
				expect(updateSemanticSearchSettingsApi.mock.calls).toHaveLength(callsBefore);
				continue;
			}
			expect(updateSemanticSearchSettingsApi).toHaveBeenLastCalledWith(expect.anything(), {
				vectorStore: { provider, credentialId: null },
				embeddingModel: { provider: 'openai', credentialId: null },
			});
		}

		updateSemanticSearchSettingsApi.mockClear();

		for (const provider of embeddingProviders) {
			const callsBefore = updateSemanticSearchSettingsApi.mock.calls.length;
			await choose(embeddingSelect, provider);
			if (provider === 'openai') {
				expect(updateSemanticSearchSettingsApi.mock.calls).toHaveLength(callsBefore);
				continue;
			}
			expect(updateSemanticSearchSettingsApi).toHaveBeenLastCalledWith(expect.anything(), {
				vectorStore: { provider: 'qdrant', credentialId: null },
				embeddingModel: { provider, credentialId: null },
			});
		}
	});
});
