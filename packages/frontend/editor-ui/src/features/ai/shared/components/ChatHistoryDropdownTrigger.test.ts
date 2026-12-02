import { mount } from '@vue/test-utils';

import ChatHistoryDropdownTrigger from './ChatHistoryDropdownTrigger.vue';

const tooltipStub = {
	name: 'N8nTooltip',
	props: ['visible', 'disabled'],
	template: '<div data-test-id="tooltip" :data-disabled="String(disabled)"><slot /></div>',
};

function render(props: { title?: string; hideTooltip?: boolean }) {
	return mount(ChatHistoryDropdownTrigger, {
		props,
		global: { stubs: { N8nTooltip: tooltipStub } },
	});
}

describe('ChatHistoryDropdownTrigger', () => {
	const disabled = (wrapper: ReturnType<typeof render>) =>
		wrapper.get('[data-test-id="tooltip"]').attributes('data-disabled');

	it('leaves the tooltip to hover and focus when there is a title', () => {
		expect(disabled(render({ title: 'My chat' }))).toBe('false');
	});

	it('disables the tooltip, so focus returning to the button cannot open it, while asked to hide it', () => {
		expect(disabled(render({ title: 'My chat', hideTooltip: true }))).toBe('true');
	});

	it('has no tooltip without a title', () => {
		expect(disabled(render({}))).toBe('true');
	});
});
