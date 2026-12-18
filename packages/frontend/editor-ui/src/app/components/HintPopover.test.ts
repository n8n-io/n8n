import { configure, screen } from '@testing-library/vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import { defineComponent, h } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';

import HintPopover from './HintPopover.vue';

configure({ testIdAttribute: 'data-test-id' });

const STORAGE_KEY = 'N8N_TEST_HINT_DISMISSED';

/** The element that the popover is anchored to, when it is given one. */
let reference: unknown;

// The test setup stubs the reka popover, so the stub shows what the hint gives to N8nPopover.
const N8nPopover = defineComponent({
	props: ['open', 'reference'],
	setup(props, { slots }) {
		return () => {
			reference = props.reference;
			return h('div', [
				h('div', { 'data-test-id': 'popover-trigger' }, slots.trigger?.()),
				props.open ? slots.content?.() : null,
			]);
		};
	},
});

const renderComponent = createComponentRenderer(HintPopover, {
	props: { storageKey: STORAGE_KEY, title: 'Title', body: 'Body', testId: 'test-hint' },
	slots: { default: '<span data-test-id="target">Target</span>' },
	global: { stubs: { N8nPopover } },
});

describe('HintPopover', () => {
	beforeEach(() => {
		createTestingPinia();
		localStorage.removeItem(STORAGE_KEY);
		reference = undefined;
		// jsdom has no `scrollIntoView`.
		Element.prototype.scrollIntoView = vi.fn();
	});

	afterEach(() => {
		Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
	});

	it('makes its target the popover trigger by default', async () => {
		renderComponent({ props: { active: true } });

		expect(await screen.findByTestId('test-hint')).toBeInTheDocument();
		expect(screen.getByTestId('popover-trigger')).toContainElement(screen.getByTestId('target'));
		expect(reference).toBeUndefined();
	});

	it('only anchors the hint to its target with anchorOnly', async () => {
		renderComponent({ props: { active: true, anchorOnly: true } });

		expect(await screen.findByTestId('test-hint')).toBeInTheDocument();
		const target = screen.getByTestId('target');
		expect(screen.getByTestId('popover-trigger')).not.toContainElement(target);
		expect(reference).toBe(target);
	});
});
