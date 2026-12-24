import { mount } from '@vue/test-utils';
import { ref } from 'vue';

import type { AgentChannelRuntime } from '@/features/agents/channels/types';
import AgentChannelTeamsSetupKindSelector from './AgentChannelTeamsSetupKindSelector.vue';
import type { TeamsChannelRuntime, TeamsSetupKind } from './useTeamsChannelRuntime';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

describe('AgentChannelTeamsSetupKindSelector', () => {
	it('stores the manual setup when the user selects it', async () => {
		const setupKind = ref<TeamsSetupKind>('managed');
		const runtime: AgentChannelRuntime & Pick<TeamsChannelRuntime, 'managedSetup' | 'setupKind'> = {
			load: async () => {},
			loading: ref(false),
			managedSetup: ref({
				managedSetupAvailable: true,
				managerCredentials: [],
				adminConsentUrl: null,
			}),
			setupKind,
		};
		const wrapper = mount(AgentChannelTeamsSetupKindSelector, {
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

		await wrapper.get('[data-testid="teams-setup-kind-selector"]').setValue('manual');

		expect(setupKind.value).toBe('manual');
	});
});
