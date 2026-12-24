import { mount } from '@vue/test-utils';
import { ref } from 'vue';

import type { AgentChannelRuntime } from '@/features/agents/channels/types';
import AgentChannelSlackSetupKindSelector from './AgentChannelSlackSetupKindSelector.vue';
import type { SlackChannelRuntime, SlackSetupKind } from './useSlackChannelRuntime';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

describe('AgentChannelSlackSetupKindSelector', () => {
	it('stores the manual setup when the user selects it', async () => {
		const setupKind = ref<SlackSetupKind>('managed');
		const runtime: AgentChannelRuntime & Pick<SlackChannelRuntime, 'setup' | 'setupKind'> = {
			load: async () => {},
			loading: ref(false),
			setup: ref({ managedSetupAvailable: true, managerCredentials: [] }),
			setupKind,
		};
		const wrapper = mount(AgentChannelSlackSetupKindSelector, {
			props: { runtime },
			global: {
				stubs: {
					Select: {
						props: ['modelValue', 'items'],
						emits: ['update:modelValue'],
						template:
							'<select v-bind="$attrs" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="item in items" :key="item.value" :value="item.value">{{ item.label }}</option></select>',
					},
				},
			},
		});

		await wrapper.get('[data-testid="slack-setup-kind-selector"]').setValue('manual');

		expect(setupKind.value).toBe('manual');
	});
});
