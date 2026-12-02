import { mount } from '@vue/test-utils';

import ChatHistoryDropdownTrigger from './ChatHistoryDropdownTrigger.vue';

const tooltipStub = {
	name: 'N8nTooltip',
	props: ['visible', 'disabled'],
	template: '<div data-test-id="tooltip" :data-visible="String(visible)"><slot /></div>',
};

function render(props: { title?: string; hideTooltip?: boolean }) {
	return mount(ChatHistoryDropdownTrigger, {
		props,
		global: { stubs: { N8nTooltip: tooltipStub } },
	});
}

describe('ChatHistoryDropdownTrigger', () => {
	it('leaves the tooltip to hover and focus by default', () => {
		const wrapper = render({ title: 'My chat' });

		expect(wrapper.get('[data-test-id="tooltip"]').attributes('data-visible')).toBe('undefined');
	});

	it('forces the tooltip closed while asked to hide it', () => {
		const wrapper = render({ title: 'My chat', hideTooltip: true });

		expect(wrapper.get('[data-test-id="tooltip"]').attributes('data-visible')).toBe('false');
	});
});
