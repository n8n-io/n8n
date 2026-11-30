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

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {} }),
}));

const getAgentVersion = vi.fn();
vi.mock('../composables/useAgentApi', () => ({
	getAgentVersion: (...args: unknown[]) => getAgentVersion(...args),
}));

describe('useTalkToAgent', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		useSettingsStore().settings.activeModules = ['agents'];
		resolve.mockClear();
		getAgentVersion.mockReset();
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

	describe('openPublishedAgentChat', () => {
		function fakeTab() {
			return { opener: {}, location: { href: '' }, close: vi.fn() } as unknown as Window;
		}

		it('opens the chat page when the published version includes Chat', async () => {
			const tab = fakeTab();
			vi.spyOn(window, 'open').mockReturnValue(tab);
			getAgentVersion.mockResolvedValue({ includesN8nChat: true });

			const opened = await useTalkToAgent().openPublishedAgentChat('p1', 'agent-served', 'v1');

			expect(opened).toBe(true);
			expect(tab.location.href).toBe('/assistant/agents/agent-served');
			expect(tab.close).not.toHaveBeenCalled();
		});

		it('does not link to a chat the published version cannot serve', async () => {
			const tab = fakeTab();
			vi.spyOn(window, 'open').mockReturnValue(tab);
			getAgentVersion.mockResolvedValue({ includesN8nChat: false });

			const opened = await useTalkToAgent().openPublishedAgentChat('p1', 'agent-no-chat', 'v1');

			expect(opened).toBe(false);
			expect(tab.location.href).toBe('');
			expect(tab.close).toHaveBeenCalled();
		});

		it('reads each published version once, and again after a failed read', async () => {
			const { doesPublishedVersionServeChat } = useTalkToAgent();
			getAgentVersion.mockResolvedValueOnce({ includesN8nChat: true });

			await doesPublishedVersionServeChat('p1', 'agent-cache', 'v1');
			await doesPublishedVersionServeChat('p1', 'agent-cache', 'v1');
			expect(getAgentVersion).toHaveBeenCalledTimes(1);

			getAgentVersion.mockRejectedValueOnce(new Error('network'));
			await expect(doesPublishedVersionServeChat('p1', 'agent-fail', 'v1')).resolves.toBe(false);
			getAgentVersion.mockResolvedValueOnce({ includesN8nChat: true });
			await expect(doesPublishedVersionServeChat('p1', 'agent-fail', 'v1')).resolves.toBe(true);
		});
	});
});
