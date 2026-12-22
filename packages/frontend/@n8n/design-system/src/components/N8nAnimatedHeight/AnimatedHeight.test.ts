import { render } from '@testing-library/vue';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import N8nAnimatedHeight from './AnimatedHeight.vue';

// jsdom has no layout. The fake layout gives the wrapper the content height, or its fixed height.
let contentHeight = 100;
let transitionDuration = '0.2s';
const resizeCallbacks = new Map<Element, () => void>();

const layout = (el: HTMLElement) => {
	const fixed = parseFloat(el.style.height);
	return Number.isNaN(fixed) ? contentHeight : fixed;
};

describe('N8nAnimatedHeight', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		contentHeight = 100;
		transitionDuration = '0.2s';
		resizeCallbacks.clear();
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(private readonly onResize: () => void) {}
				observe(el: Element) {
					resizeCallbacks.set(el, this.onResize);
				}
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

	// The observers start observing after the first render, so the tests wait for it.
	const renderHeight = async () => {
		const wrapper = render(N8nAnimatedHeight, { slots: { default: '<p>Content</p>' } }).container
			.firstElementChild as HTMLElement;
		await nextTick();
		return wrapper;
	};

	const notify = (el: Element | null) => {
		const onResize = el ? resizeCallbacks.get(el) : undefined;
		expect(onResize).toBeDefined();
		onResize?.();
	};
	const resizeContent = (wrapper: HTMLElement) => notify(wrapper.firstElementChild);
	const resizeParent = (wrapper: HTMLElement) => notify(wrapper.parentElement);

	it('renders the content', async () => {
		const wrapper = await renderHeight();

		expect(wrapper).toHaveTextContent('Content');
	});

	it('sets the height of the content on the first measure, without hiding the scrollbar', async () => {
		const wrapper = await renderHeight();

		resizeContent(wrapper);

		expect(wrapper.style.height).toBe('100px');
		expect(wrapper.style.overflowY).toBe('');
	});

	it('moves to the new height of the content and hides the scrollbar until the transition ends', async () => {
		const wrapper = await renderHeight();
		resizeContent(wrapper);

		contentHeight = 300;
		resizeContent(wrapper);

		expect(wrapper.style.height).toBe('300px');
		expect(wrapper.style.overflowY).toBe('hidden');
		expect(wrapper.style.scrollbarGutter).toBe('stable');

		vi.advanceTimersByTime(249);
		expect(wrapper.style.overflowY).toBe('hidden');

		vi.advanceTimersByTime(1);
		expect(wrapper.style.overflowY).toBe('');
		expect(wrapper.style.scrollbarGutter).toBe('');
	});

	it('does not hide the scrollbar when the transition is off', async () => {
		transitionDuration = '0s';
		const wrapper = await renderHeight();
		resizeContent(wrapper);

		contentHeight = 300;
		resizeContent(wrapper);

		expect(wrapper.style.height).toBe('300px');
		expect(wrapper.style.overflowY).toBe('');
	});

	it('measures the height again when the space of the parent changes', async () => {
		const wrapper = await renderHeight();
		resizeContent(wrapper);

		contentHeight = 180;
		resizeParent(wrapper);

		expect(wrapper.style.height).toBe('180px');
		expect(wrapper.style.overflowY).toBe('');
	});

	it('follows a change of the parent after the animation ends, and does not stop the animation', async () => {
		const wrapper = await renderHeight();
		resizeContent(wrapper);
		contentHeight = 300;
		resizeContent(wrapper);

		contentHeight = 500;
		resizeParent(wrapper);

		expect(wrapper.style.height).toBe('300px');

		vi.advanceTimersByTime(250);

		expect(wrapper.style.height).toBe('500px');
		expect(wrapper.style.overflowY).toBe('');
	});
});
