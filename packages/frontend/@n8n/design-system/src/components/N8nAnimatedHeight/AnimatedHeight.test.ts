import { fireEvent, render } from '@testing-library/vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import N8nAnimatedHeight from './AnimatedHeight.vue';

// jsdom has no layout. The fake layout gives the wrapper the content height, or its fixed height.
let contentHeight = 100;
let transitionDuration = '0.2s';
let resizeCallback: () => void = () => {};

const layout = (el: HTMLElement) => {
	const fixed = parseFloat(el.style.height);
	return Number.isNaN(fixed) ? contentHeight : fixed;
};

describe('N8nAnimatedHeight', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		contentHeight = 100;
		transitionDuration = '0.2s';
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(onResize: () => void) {
					resizeCallback = onResize;
				}
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		);
		vi.spyOn(window, 'getComputedStyle').mockImplementation(
			(el) =>
				({
					height: `${layout(el as HTMLElement)}px`,
					transitionDuration,
				}) as CSSStyleDeclaration,
		);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	const renderHeight = () =>
		render(N8nAnimatedHeight, { slots: { default: '<p>Content</p>' } }).container
			.firstElementChild as HTMLElement;

	it('renders the content', () => {
		const wrapper = renderHeight();

		expect(wrapper).toHaveTextContent('Content');
	});

	it('sets the height of the content on the first measure, without hiding the scrollbar', async () => {
		const wrapper = renderHeight();

		resizeCallback();

		expect(wrapper.style.height).toBe('100px');
		expect(wrapper.style.overflowY).toBe('');
	});

	it('moves to the new height of the content and hides the scrollbar until the transition ends', () => {
		const wrapper = renderHeight();
		resizeCallback();

		contentHeight = 300;
		resizeCallback();

		expect(wrapper.style.height).toBe('300px');
		expect(wrapper.style.overflowY).toBe('hidden');

		vi.advanceTimersByTime(249);
		expect(wrapper.style.overflowY).toBe('hidden');

		vi.advanceTimersByTime(1);
		expect(wrapper.style.overflowY).toBe('');
	});

	it('does not hide the scrollbar when the transition is off', () => {
		transitionDuration = '0s';
		const wrapper = renderHeight();
		resizeCallback();

		contentHeight = 300;
		resizeCallback();

		expect(wrapper.style.height).toBe('300px');
		expect(wrapper.style.overflowY).toBe('');
	});

	it('measures the height again when the window changes size', async () => {
		const wrapper = renderHeight();
		resizeCallback();

		contentHeight = 180;
		await fireEvent(window, new Event('resize'));

		expect(wrapper.style.height).toBe('180px');
		expect(wrapper.style.overflowY).toBe('');
	});
});
