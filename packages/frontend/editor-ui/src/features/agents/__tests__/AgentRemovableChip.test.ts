import { configure } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentRemovableChip from '@/features/agents/components/AgentRemovableChip.vue';

configure({ testIdAttribute: 'data-testid' });

const renderChip = createComponentRenderer(AgentRemovableChip, {
	props: {
		name: 'Billing',
		actionLabel: 'Remove from agent',
		actionAriaLabel: 'Remove Billing',
		testId: 'agent-collections-chip',
	},
});

describe('AgentRemovableChip', () => {
	it('removes the item from the x without opening it', async () => {
		const { getByRole, getByTestId, emitted } = renderChip();

		const remove = getByRole('button', { name: 'Remove Billing' });
		expect(remove).toBe(getByTestId('agent-collections-chip-remove'));
		await userEvent.click(remove);

		expect(emitted('remove')).toEqual([[]]);
		expect(emitted('open')).toBeUndefined();
	});

	it('opens the item from the chip', async () => {
		const { getByRole, emitted } = renderChip();

		await userEvent.click(getByRole('button', { name: 'Billing' }));

		expect(emitted('open')).toEqual([[]]);
		expect(emitted('remove')).toBeUndefined();
	});

	it('offers no x when the chip is disabled', () => {
		const { queryByRole } = renderChip({ props: { disabled: true } });

		expect(queryByRole('button', { name: 'Remove Billing' })).toBeNull();
	});

	it('keeps the chip usable but offers no x when the item cannot be removed', async () => {
		const { getByRole, queryByRole, emitted } = renderChip({ props: { removable: false } });

		await userEvent.click(getByRole('button', { name: 'Billing' }));

		expect(emitted('open')).toEqual([[]]);
		expect(queryByRole('button', { name: 'Remove Billing' })).toBeNull();
	});
});
