import { AGENTS_N8N_CHAT_FLAG } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createPinia, setActivePinia } from 'pinia';
import { ref } from 'vue';

import { usePostHog } from '@/app/stores/posthog.store';
import { AGENT_N8N_CHAT_VIEW } from '../constants';
import { useTalkToAgent } from '../composables/useTalkToAgent';

const resolve = vi.fn((location: { params: { agentId: string } }) => ({
	href: `/assistant/agents/${location.params.agentId}`,
}));

vi.mock('vue-router', async () => ({
	...(await vi.importActual('vue-router')),
	useRouter: () => ({ resolve }),
}));

const instanceAiAvailable = ref(true);
vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiAvailable: () => instanceAiAvailable,
}));

describe('useTalkToAgent', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		useSettingsStore().settings.activeModules = ['agents'];
		resolve.mockClear();
		instanceAiAvailable.value = true;
	});

	it('is only enabled in variant C', () => {
		const posthog = usePostHog();
		posthog.overrides = { [AGENTS_N8N_CHAT_FLAG]: { value: 'variant-c' } };
		expect(useTalkToAgent().isTalkToAgentEnabled.value).toBe(true);
		posthog.overrides = { [AGENTS_N8N_CHAT_FLAG]: { value: 'variant-a' } };
		expect(useTalkToAgent().isTalkToAgentEnabled.value).toBe(false);
	});

	it('is off in variant C while the n8n Assistant is unavailable, as the route guard would send the user home', () => {
		usePostHog().overrides = { [AGENTS_N8N_CHAT_FLAG]: { value: 'variant-c' } };
		instanceAiAvailable.value = false;

		expect(useTalkToAgent().isTalkToAgentEnabled.value).toBe(false);
	});

	it('resolves the standalone agent chat route for a native link', () => {
		const href = useTalkToAgent().agentChatHref('agent-1');

		expect(resolve).toHaveBeenCalledWith({
			name: AGENT_N8N_CHAT_VIEW,
			params: { agentId: 'agent-1' },
		});
		expect(href).toBe('/assistant/agents/agent-1');
	});
});
