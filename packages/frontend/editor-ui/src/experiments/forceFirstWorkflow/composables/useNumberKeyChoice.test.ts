import { fireEvent, render } from '@testing-library/vue';
import { defineComponent, h, ref } from 'vue';

import { useNumberKeyChoice } from './useNumberKeyChoice';

const choose = vi.fn();

const Host = defineComponent({
	setup() {
		const group = ref<HTMLElement>();
		useNumberKeyChoice(group, choose);
		return () =>
			h('div', [
				h('div', { ref: group, 'data-test-id': 'group' }, [
					h('button', { 'data-test-id': 'inside' }),
				]),
				h('input', { 'data-test-id': 'field' }),
				h('button', { 'data-test-id': 'outside' }),
			]);
	},
});

const InactiveHost = defineComponent({
	setup() {
		const group = ref<HTMLElement>();
		useNumberKeyChoice(group, choose, () => false);
		return () => h('div', { ref: group }, [h('button')]);
	},
});

describe('useNumberKeyChoice', () => {
	beforeEach(() => {
		choose.mockClear();
		// jsdom has no layout, so every element looks hidden unless it reports a box.
		vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
			{},
		] as unknown as DOMRectList);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('picks the option at the position of the key', async () => {
		render(Host);

		await fireEvent.keyDown(document.body, { key: '2' });

		expect(choose).toHaveBeenCalledWith(1);
	});

	it('leaves the key alone for a group that is not active, so the active one can take it', async () => {
		render(InactiveHost);

		const event = new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true });
		document.body.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(false);
		expect(choose).not.toHaveBeenCalled();
	});

	it('picks when the focus is on an option', async () => {
		const { getByTestId } = render(Host);

		await fireEvent.keyDown(getByTestId('inside'), { key: '1' });

		expect(choose).toHaveBeenCalledWith(0);
	});

	it('ignores the keys while the user types', async () => {
		const { getByTestId } = render(Host);

		await fireEvent.keyDown(getByTestId('field'), { key: '1' });

		expect(choose).not.toHaveBeenCalled();
	});

	it('ignores the keys when the focus is on something else', async () => {
		const { getByTestId } = render(Host);

		await fireEvent.keyDown(getByTestId('outside'), { key: '1' });

		expect(choose).not.toHaveBeenCalled();
	});

	it('ignores 0, letters and shortcuts with a modifier', async () => {
		render(Host);

		await fireEvent.keyDown(document.body, { key: '0' });
		await fireEvent.keyDown(document.body, { key: 'a' });
		await fireEvent.keyDown(document.body, { key: '1', metaKey: true });

		expect(choose).not.toHaveBeenCalled();
	});

	it('stops listening after the component is gone', async () => {
		const { unmount } = render(Host);
		unmount();

		await fireEvent.keyDown(document.body, { key: '1' });

		expect(choose).not.toHaveBeenCalled();
	});
});
