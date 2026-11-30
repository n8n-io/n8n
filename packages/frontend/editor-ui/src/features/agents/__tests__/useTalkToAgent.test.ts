import { AGENTS_N8N_CHAT_FLAG } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createPinia, setActivePinia } from 'pinia';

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

describe('useTalkToAgent', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		useSettingsStore().settings.activeModules = ['agents'];
		resolve.mockClear();
	});

	it('is only enabled in variant C', () => {
		const posthog = usePostHog();
		posthog.overrides = { [AGENTS_N8N_CHAT_FLAG]: { value: 'variant-c' } };
		expect(useTalkToAgent().isTalkToAgentEnabled.value).toBe(true);
		posthog.overrides = { [AGENTS_N8N_CHAT_FLAG]: { value: 'variant-a' } };
		expect(useTalkToAgent().isTalkToAgentEnabled.value).toBe(false);
	});

	it('opens the standalone agent chat route in a new tab', () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);

		useTalkToAgent().openAgentChat('agent-1');

		expect(resolve).toHaveBeenCalledWith({
			name: AGENT_N8N_CHAT_VIEW,
			params: { agentId: 'agent-1' },
		});
		expect(open).toHaveBeenCalledWith('/assistant/agents/agent-1', '_blank', 'noopener,noreferrer');
		open.mockRestore();
	});
});
