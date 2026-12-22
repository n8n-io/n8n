import { defineComponent } from 'vue';
import { mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import { describe, expect, it, vi } from 'vitest';

import en from '@n8n/i18n/locales/en.json';

import AgentBudgetNoticeCard from '@/features/agents/components/AgentBudgetNoticeCard.vue';

vi.mock('@/app/composables/useAiGatewayTopUp', () => ({
	useAiGatewayTopUp: () => ({ openTopUp: vi.fn() }),
}));

const routeState = { name: 'OtherView', params: {} as Record<string, string> };
vi.mock('vue-router', () => ({
	useRoute: () => routeState,
}));

const N8nLink = defineComponent({
	name: 'N8nLink',
	props: { to: { type: [String, Object], required: true } },
	template: '<a><slot /></a>',
});

describe('AgentBudgetNoticeCard with the real I18nT and en.json', () => {
	it('renders the dismissed sentence with the Guardrails link text', async () => {
		const i18n = createI18n({
			legacy: false,
			locale: 'en',
			messages: { en },
		});
		const wrapper = mount(AgentBudgetNoticeCard, {
			props: { code: 'budget.monthly', projectId: 'p1', agentId: 'a1' },
			global: { plugins: [i18n], stubs: { N8nLink } },
		});
		await wrapper.get('[data-testid="agent-budget-notice-not-now"]').trigger('click');

		const dismissed = wrapper.get('[data-testid="agent-budget-notice-dismissed"]');
		expect(dismissed.text().replace(/\s+/g, ' ')).toContain(
			'You can increase the monthly cap at any time from the Guardrails section of the Agent.',
		);
		expect(wrapper.find('[data-testid="agent-budget-notice-guardrails-link"]').exists()).toBe(true);
	});
});
