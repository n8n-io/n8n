import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import PolicySelectionBar from './PolicySelectionBar.vue';

const renderComponent = createComponentRenderer(PolicySelectionBar);

const setup = (props: Partial<{ count: number; canRestrict: boolean; canAllow: boolean }> = {}) =>
	renderComponent({ props: { count: 2, canRestrict: true, canAllow: true, ...props } });

describe('PolicySelectionBar', () => {
	it('shows the count and the actions in a named group', () => {
		const { getByRole, getByText } = setup();

		expect(getByRole('group', { name: 'Actions for the selected rows' })).toBeInTheDocument();
		expect(getByText('2 rows selected')).toBeInTheDocument();
		expect(getByRole('button', { name: 'Restrict' })).not.toHaveAttribute('aria-disabled');
		expect(getByRole('button', { name: 'Allow' })).not.toHaveAttribute('aria-disabled');
	});

	it('emits the action that the admin picks', async () => {
		const { getByRole, emitted } = setup();

		await userEvent.click(getByRole('button', { name: 'Restrict' }));
		await userEvent.click(getByRole('button', { name: 'Allow' }));
		await userEvent.click(getByRole('button', { name: 'Clear selection' }));

		expect(emitted('restrict')).toHaveLength(1);
		expect(emitted('allow')).toHaveLength(1);
		expect(emitted('clear')).toHaveLength(1);
	});

	it('enables Restrict and Allow when the page passes no state for them', () => {
		const { getByRole } = renderComponent({ props: { count: 2 } });

		expect(getByRole('button', { name: 'Restrict' })).not.toHaveAttribute('aria-disabled');
		expect(getByRole('button', { name: 'Allow' })).not.toHaveAttribute('aria-disabled');
	});

	it('shows the actions of the page in place of Restrict and Allow', async () => {
		const { getByRole, queryByRole, emitted } = renderComponent({
			props: { count: 2 },
			slots: { actions: '<button type="button">Delete policies</button>' },
		});

		expect(getByRole('button', { name: 'Delete policies' })).toBeInTheDocument();
		expect(queryByRole('button', { name: 'Restrict' })).not.toBeInTheDocument();
		await userEvent.click(getByRole('button', { name: 'Clear selection' }));
		expect(emitted('clear')).toHaveLength(1);
	});

	it('shows Let projects decide only on a page that can set it', async () => {
		expect(setup().queryByRole('button', { name: 'Let projects decide' })).not.toBeInTheDocument();

		const { getByRole, emitted } = renderComponent({ props: { count: 2, showDelegate: true } });
		await userEvent.click(getByRole('button', { name: 'Let projects decide' }));

		expect(emitted('delegate')).toHaveLength(1);
	});

	it('disables Let projects decide when every selected row already has it', () => {
		const { getByRole } = renderComponent({
			props: { count: 2, showDelegate: true, canDelegate: false },
		});

		expect(getByRole('button', { name: 'Let projects decide' })).toHaveAttribute(
			'aria-disabled',
			'true',
		);
	});

	it('disables an action that would change no selected row', () => {
		const { getByRole } = setup({ canAllow: false });

		expect(getByRole('button', { name: 'Allow' })).toHaveAttribute('aria-disabled', 'true');
		expect(getByRole('button', { name: 'Restrict' })).not.toHaveAttribute('aria-disabled');
	});

	it('clears the selection on Escape', async () => {
		const { getByRole, emitted } = setup();

		getByRole('button', { name: 'Allow' }).focus();
		await userEvent.keyboard('{Escape}');

		expect(emitted('clear')).toHaveLength(1);
	});

	it('keeps the status region when the bar hides, and announces each count', async () => {
		const { getByRole, queryByRole, rerender } = setup({ count: 0 });
		const status = getByRole('status');
		expect(status).toBeEmptyDOMElement();
		expect(queryByRole('group')).not.toBeInTheDocument();

		await rerender({ count: 1 });
		expect(status).toHaveTextContent('1 row selected');

		await rerender({ count: 0 });
		expect(getByRole('status')).toBe(status);
		expect(status).toHaveTextContent('Selection cleared');
	});
});
