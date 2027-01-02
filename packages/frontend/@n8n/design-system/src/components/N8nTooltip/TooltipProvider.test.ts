import { mount } from '@vue/test-utils';
import { defineComponent, nextTick } from 'vue';

import Tooltip from './Tooltip.vue';
import TooltipProvider from './TooltipProvider.vue';

function hover(element: Element) {
	element.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
}

function leave(element: Element) {
	element.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
}

describe('N8nTooltipProvider', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([false, true])(
		'replaces an enterable tooltip on the first sibling hover (asChild: %s)',
		async (asChild) => {
			vi.useFakeTimers();
			const wrapper = mount(TooltipProvider, {
				attachTo: document.body,
				slots: {
					default: defineComponent({
						components: { Tooltip },
						setup: () => ({ asChild }),
						template: `
							<Tooltip content="First" :as-child="asChild" :teleported="false"><button>First</button></Tooltip>
							<Tooltip content="Second" :as-child="asChild" :teleported="false"><button>Second</button></Tooltip>
						`,
					}),
				},
			});

			try {
				// Vue ignores bubbling events with the same timestamp as their listeners.
				await vi.advanceTimersByTimeAsync(1);
				const [first, second] = wrapper.findAll('[data-grace-area-trigger]');
				hover(first.element);
				await vi.advanceTimersByTimeAsync(700);
				expect(first.attributes('data-state')).toBe('delayed-open');

				leave(first.element);
				await nextTick();
				hover(second.element);
				await vi.advanceTimersByTimeAsync(0);

				expect(second.attributes('data-state')).toBe('instant-open');
				expect(first.attributes('data-state')).toBe('closed');
				expect(wrapper.findAll('.n8n-tooltip')).toHaveLength(1);
				expect(wrapper.find('.n8n-tooltip').text()).toContain('Second');
			} finally {
				wrapper.unmount();
			}
		},
	);

	it.each([undefined, 500])(
		'shares the skip delay window (%s) across tooltips',
		async (duration) => {
			vi.useFakeTimers();
			const wrapper = mount(TooltipProvider, {
				props: { skipDelayDuration: duration },
				slots: {
					default: defineComponent({
						components: { Tooltip },
						template: `
						<Tooltip content="First" :teleported="false" :enterable="false"><button>First</button></Tooltip>
						<Tooltip content="Second" :teleported="false" :enterable="false"><button>Second</button></Tooltip>
					`,
					}),
				},
			});

			try {
				await vi.advanceTimersByTimeAsync(1);
				const [first, second] = wrapper.findAll('[data-grace-area-trigger]');
				hover(first.element);
				await vi.advanceTimersByTimeAsync(699);
				expect(first.attributes('data-state')).toBe('closed');
				await vi.advanceTimersByTimeAsync(1);
				expect(first.attributes('data-state')).toBe('delayed-open');

				leave(first.element);
				await vi.advanceTimersByTimeAsync((duration ?? 2_000) - 1);
				hover(second.element);
				await vi.advanceTimersByTimeAsync(0);
				expect(second.attributes('data-state')).toBe('instant-open');

				leave(second.element);
				await vi.advanceTimersByTimeAsync((duration ?? 2_000) + 1);
				hover(first.element);
				await vi.advanceTimersByTimeAsync(699);
				expect(first.attributes('data-state')).toBe('closed');
				await vi.advanceTimersByTimeAsync(1);
				expect(first.attributes('data-state')).toBe('delayed-open');
			} finally {
				wrapper.unmount();
			}
		},
	);
});
