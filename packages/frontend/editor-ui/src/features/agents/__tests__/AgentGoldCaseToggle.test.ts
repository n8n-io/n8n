/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { h, type Slots } from 'vue';

import AgentGoldCaseToggle from '@/features/agents/components/AgentGoldCaseToggle.vue';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

// The real tooltip shows its content in a portal after a hover. The stub shows it at once.
const TooltipStub = {
	name: 'N8nTooltip',
	setup(_props: unknown, { slots }: { slots: Slots }) {
		return () =>
			h('div', [
				slots.default?.(),
				h('div', { 'data-test-id': 'tooltip-content' }, slots.content?.()),
			]);
	},
};

type State = 'gold' | 'rejected' | 'empty';

function render(props: { state: State; variant: 'icon' | 'pill'; disabled?: boolean }) {
	return mount(AgentGoldCaseToggle, {
		props,
		global: { stubs: { N8nTooltip: TooltipStub } },
	});
}

describe('AgentGoldCaseToggle', () => {
	it.each([
		['gold', 'true'],
		['rejected', 'false'],
		['empty', 'false'],
	] as const)('is pressed only for a gold case (%s)', (state, pressed) => {
		const wrapper = render({ state, variant: 'icon' });

		const button = wrapper.get('[data-test-id="agent-gold-case-toggle"]');
		expect(button.attributes('aria-pressed')).toBe(pressed);
		expect(button.attributes('data-state')).toBe(state);
	});

	it.each(['gold', 'rejected', 'empty'] as const)(
		'names the button after what a click does (%s)',
		(state) => {
			const wrapper = render({ state, variant: 'icon' });

			expect(wrapper.get('[data-test-id="agent-gold-case-toggle"]').attributes('aria-label')).toBe(
				`agentSessions.goldCase.aria.${state}`,
			);
		},
	);

	it.each([
		['gold', 'agentSessions.goldCase.pillAria.gold'],
		['rejected', 'agentSessions.goldCase.pillAria.rejected'],
		['empty', 'agentSessions.goldCase.aria.empty'],
	] as const)('starts the name of the pill with its visible text (%s)', (state, key) => {
		const wrapper = render({ state, variant: 'pill' });

		expect(wrapper.get('[data-test-id="agent-gold-case-toggle"]').attributes('aria-label')).toBe(
			key,
		);
	});

	it.each(['gold', 'rejected', 'empty'] as const)(
		'shows the label of the state in the pill variant (%s)',
		(state) => {
			const wrapper = render({ state, variant: 'pill' });

			expect(wrapper.get('[data-test-id="agent-gold-case-toggle"]').text()).toContain(
				`agentSessions.goldCase.pill.${state}`,
			);
		},
	);

	it('shows no label in the icon variant', () => {
		const wrapper = render({ state: 'gold', variant: 'icon' });

		expect(wrapper.get('[data-test-id="agent-gold-case-toggle"]').text()).toBe('');
	});

	it.each(['gold', 'rejected', 'empty'] as const)(
		'explains the state and the click in the tooltip (%s)',
		(state) => {
			const wrapper = render({ state, variant: 'icon' });

			const tooltip = wrapper.get('[data-test-id="tooltip-content"]').text();
			expect(tooltip).toContain(`agentSessions.goldCase.tooltip.${state}.title`);
			expect(tooltip).toContain(`agentSessions.goldCase.tooltip.${state}.body`);
		},
	);

	it('emits toggle on a click and does not let the click reach the row behind it', async () => {
		const onRowClick = vi.fn();
		const wrapper = mount(
			{
				components: { AgentGoldCaseToggle },
				setup: () => ({ onRowClick }),
				template:
					'<div @click="onRowClick"><AgentGoldCaseToggle state="empty" variant="icon" /></div>',
			},
			{ global: { stubs: { N8nTooltip: TooltipStub } } },
		);

		await wrapper.get('[data-test-id="agent-gold-case-toggle"]').trigger('click');

		expect(wrapper.findComponent(AgentGoldCaseToggle).emitted('toggle')).toHaveLength(1);
		expect(onRowClick).not.toHaveBeenCalled();
	});

	it.each([
		['gold', 'star-filled'],
		['rejected', 'star'],
		['empty', 'star'],
	] as const)('fills the star only for a gold case (%s)', (state, icon) => {
		const wrapper = render({ state, variant: 'pill' });

		expect(wrapper.get('[data-icon]').attributes('data-icon')).toBe(icon);
	});

	it('renders an icon-only button for the icon variant and a regular button for the pill variant', () => {
		const iconWrapper = render({ state: 'gold', variant: 'icon' });
		const pillWrapper = render({ state: 'gold', variant: 'pill' });

		expect(
			iconWrapper.get('[data-test-id="agent-gold-case-toggle"]').attributes('data-icon-only'),
		).toBe('true');
		expect(
			pillWrapper.get('[data-test-id="agent-gold-case-toggle"]').attributes('data-icon-only'),
		).toBeUndefined();
	});

	it('shows the star in both variants', () => {
		expect(render({ state: 'gold', variant: 'icon' }).find('svg').exists()).toBe(true);
		expect(render({ state: 'gold', variant: 'pill' }).find('svg').exists()).toBe(true);
	});

	it.each(['icon', 'pill'] as const)('does not emit when it is disabled (%s)', async (variant) => {
		const wrapper = render({ state: 'empty', variant, disabled: true });

		await wrapper.get('[data-test-id="agent-gold-case-toggle"]').trigger('click');

		expect(wrapper.emitted('toggle')).toBeUndefined();
	});
});
