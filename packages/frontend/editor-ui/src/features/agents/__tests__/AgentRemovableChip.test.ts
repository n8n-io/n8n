import { configure } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentRemovableChip from '@/features/agents/components/AgentRemovableChip.vue';

configure({ testIdAttribute: 'data-testid' });

vi.mock('@n8n/i18n', () => {
	const i18n = {
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			[key, ...Object.values(options?.interpolate ?? {})].join(' '),
	};
	return { useI18n: () => i18n, i18n, i18nInstance: { install: vi.fn() } };
});

const renderChip = createComponentRenderer(AgentRemovableChip, {
	props: { name: 'Billing', removeLabel: 'Remove from agent', testId: 'agent-collections-chip' },
});

describe('AgentRemovableChip', () => {
	it('removes the item from the x without opening it', async () => {
		const { getByRole, getByTestId, emitted } = renderChip();

		const remove = getByRole('button', { name: 'agents.pillField.remove Billing' });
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

		expect(queryByRole('button', { name: 'agents.pillField.remove Billing' })).toBeNull();
	});
});
