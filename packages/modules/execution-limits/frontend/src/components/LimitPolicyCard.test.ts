import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';

import LimitPolicyCard from './LimitPolicyCard.vue';

const router = createRouter({
	history: createMemoryHistory(),
	routes: [{ path: '/instance', name: 'instance', component: { template: '<div />' } }],
});

const renderComponent = createComponentRenderer(LimitPolicyCard, {
	global: { plugins: [router], stubs: { RouterLink: false } },
});

const baseProps = {
	title: 'Instance policy',
	description: 'One limit on total executions across the whole instance.',
	icon: 'globe',
	periodUnit: 'month',
	maxExecutions: 20000,
	to: { name: 'instance' },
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
		expect(getByTestId('limit-policy-card-badge')).toHaveTextContent('Applies to all');
		expect(getByText('4 projects')).toBeInTheDocument();
		expect(getByText('20k/mo')).toBeInTheDocument();
		expect(getByTestId('limit-policy-icon')).toHaveAttribute('aria-hidden', 'true');
		expect(getByTestId('limit-policy-icon').querySelector('[data-icon="globe"]')).not.toBeNull();
		expect(getByRole('link', { name: 'Instance policy' })).toHaveAttribute('href', '/instance');
	});

	it('describes the row with the description, the details and the full limit', () => {
		const { getByRole } = renderComponent({
			props: baseProps,
			slots: { details: '<span>4 projects</span>' },
		});

		expect(getByRole('link', { name: 'Instance policy' })).toHaveAccessibleDescription(
			'One limit on total executions across the whole instance. 4 projects 20,000 executions per month',
		);
	});

	it('describes a row with no limit and no description by its limit text', () => {
		const { getByRole } = renderComponent({
			props: { ...baseProps, description: undefined, maxExecutions: null },
		});

		expect(getByRole('link', { name: 'Instance policy' })).toHaveAccessibleDescription(
			'No limits yet',
		);
	});

	it('fills the icon tile with the subtle background by default', () => {
		const { getByTestId } = renderComponent({ props: baseProps });

		expect(
			getByTestId('limit-policy-icon').style.getPropertyValue('--limit-policy-icon--background'),
		).toBe('var(--background--subtle)');
	});

	it('fills the icon tile with the background of the caller', () => {
		const { getByTestId } = renderComponent({
			props: { ...baseProps, iconBackground: 'var(--background--brand)' },
		});

		expect(
			getByTestId('limit-policy-icon').style.getPropertyValue('--limit-policy-icon--background'),
		).toBe('var(--background--brand)');
	});

	it.each([undefined, ''])('shows no description line for %j', (description) => {
		const { queryByTestId } = renderComponent({ props: { ...baseProps, description } });

		expect(queryByTestId('limit-policy-card-description')).not.toBeInTheDocument();
	});

	it('shows no badge and no details without slots', () => {
		const { queryByTestId } = renderComponent({ props: baseProps });

		expect(queryByTestId('limit-policy-card-details')).not.toBeInTheDocument();
		expect(queryByTestId('limit-policy-card-badge')).not.toBeInTheDocument();
	});
});
