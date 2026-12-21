import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentComparisonsMenu from '@/features/agents/components/AgentComparisonsMenu.vue';

const route = vi.hoisted(() => ({ query: {} as Record<string, string> }));

vi.mock('vue-router', () => ({ useRoute: () => route }));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

vi.mock('@n8n/design-system', () => ({
	N8nDropdownMenu: {
		name: 'N8nDropdownMenu',
		props: ['items'],
		emits: ['select'],
		template: '<div><slot name="trigger" /></div>',
	},
	N8nButton: { template: '<button v-bind="$attrs"><slot /></button>' },
	N8nIconButton: { props: ['icon'], template: '<button v-bind="$attrs" :data-icon="icon" />' },
	N8nIcon: { template: '<span />' },
}));

function render() {
	return mount(AgentComparisonsMenu);
}

describe('AgentComparisonsMenu', () => {
	beforeEach(() => {
		route.query = {};
	});

	it('shows a labelled Compare models menu by default', () => {
		const wrapper = render();

		const trigger = wrapper.get('[data-test-id="agent-comparisons-menu"]');
		expect(trigger.text()).toContain('agentComparison.compareButton');
		expect(
			wrapper
				.getComponent({ name: 'N8nDropdownMenu' })
				.props('items')
				.map((item: { label: string }) => item.label),
		).toEqual(['agentComparison.menu.new', 'agentComparison.pastComparisons']);
	});

	it('shows an icon-only More menu with the more query value', () => {
		route.query = { comparisonEntry: 'more' };
		const wrapper = render();

		const trigger = wrapper.get('[data-test-id="agent-comparisons-menu"]');
		expect(trigger.attributes('data-icon')).toBe('ellipsis');
		expect(
			wrapper
				.getComponent({ name: 'N8nDropdownMenu' })
				.props('items')
				.map((item: { label: string }) => item.label),
		).toEqual(['agentComparison.compareButton', 'agentComparison.pastComparisons']);
	});

	it('emits the action of the selected item', () => {
		const wrapper = render();
		const menu = wrapper.getComponent({ name: 'N8nDropdownMenu' });

		menu.vm.$emit('select', 'compare');
		menu.vm.$emit('select', 'past');

		expect(wrapper.emitted('compare')).toHaveLength(1);
		expect(wrapper.emitted('open-past')).toHaveLength(1);
	});
});
