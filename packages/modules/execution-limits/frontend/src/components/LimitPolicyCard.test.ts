import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { fireEvent } from '@testing-library/vue';

import LimitPolicyCard from './LimitPolicyCard.vue';

const renderComponent = createComponentRenderer(LimitPolicyCard);

const baseProps = {
	title: 'Instance policy',
	description: 'One limit on total executions across the whole instance.',
	icon: 'globe',
	periodUnit: 'month',
	maxExecutions: 20000,
} as const;

describe('LimitPolicyCard', () => {
	it('shows the policy, the slots and the limit', () => {
		const { getByText, getByTestId, getByRole } = renderComponent({
			props: baseProps,
			slots: {
				badge: '<span>Applies to all</span>',
				details: '<span>4 projects</span>',
			},
		});

		expect(getByText('Instance policy')).toBeInTheDocument();
		expect(
			getByText('One limit on total executions across the whole instance.'),
		).toBeInTheDocument();
		expect(getByText('Applies to all')).toBeInTheDocument();
		expect(getByText('4 projects')).toBeInTheDocument();
		expect(getByText('20k/mo')).toBeInTheDocument();
		expect(getByTestId('limit-policy-icon')).toHaveAttribute('aria-hidden', 'true');
		expect(getByTestId('limit-policy-icon').querySelector('[data-icon="globe"]')).not.toBeNull();
		expect(getByRole('button', { name: 'Instance policy' })).toBeInTheDocument();
	});

	it.each([undefined, ''])('shows no description line for %j', (description) => {
		const { queryByTestId } = renderComponent({ props: { ...baseProps, description } });

		expect(queryByTestId('limit-policy-card-description')).not.toBeInTheDocument();
	});

	it('shows no badge and no details without slots', () => {
		const { queryByTestId, queryByText } = renderComponent({ props: baseProps });

		expect(queryByTestId('limit-policy-card-details')).not.toBeInTheDocument();
		expect(queryByText('Applies to all')).not.toBeInTheDocument();
	});

	it('emits select on a click', async () => {
		const { getByRole, emitted } = renderComponent({ props: baseProps });

		await fireEvent.click(getByRole('button', { name: 'Instance policy' }));

		expect(emitted().select).toHaveLength(1);
	});

	it.each(['Enter', ' '])('emits select on the %j key', async (key) => {
		const { getByRole, emitted } = renderComponent({ props: baseProps });

		await fireEvent.keyDown(getByRole('button', { name: 'Instance policy' }), { key });

		expect(emitted().select).toHaveLength(1);
	});

	it('does not emit select when a control in a slot is clicked', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: baseProps,
			slots: { badge: '<button data-test-id="badge-button">Info</button>' },
		});

		await fireEvent.click(getByTestId('badge-button'));

		expect(emitted().select).toBeUndefined();
	});
});
