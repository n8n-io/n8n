import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { fireEvent } from '@testing-library/vue';
import { createMemoryHistory, createRouter } from 'vue-router';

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
		expect(getByTestId('limit-policy-card-badge')).toHaveTextContent('Applies to all');
		expect(getByText('4 projects')).toBeInTheDocument();
		expect(getByText('20k/mo')).toBeInTheDocument();
		expect(getByTestId('limit-policy-icon')).toHaveAttribute('aria-hidden', 'true');
		expect(getByTestId('limit-policy-icon').querySelector('[data-icon="globe"]')).not.toBeNull();
		expect(getByRole('button', { name: 'Instance policy' })).toBeInTheDocument();
	});

	it('describes the row with the description, the details and the full limit', () => {
		const { getByRole } = renderComponent({
			props: baseProps,
			slots: { details: '<span>4 projects</span>' },
		});

		expect(getByRole('button', { name: 'Instance policy' })).toHaveAccessibleDescription(
			'One limit on total executions across the whole instance. 4 projects 20,000 executions per month',
		);
	});

	it('describes a row with no limit and no description by its limit text', () => {
		const { getByRole } = renderComponent({
			props: { ...baseProps, description: undefined, maxExecutions: null },
		});

		expect(getByRole('button', { name: 'Instance policy' })).toHaveAccessibleDescription(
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

	it('links the title to the target, so the whole row opens it as a link', () => {
		const router = createRouter({
			history: createMemoryHistory(),
			routes: [{ path: '/instance', name: 'instance', component: { template: '<div />' } }],
		});
		const { getByRole, queryByRole, getByTestId } = renderComponent({
			props: { ...baseProps, to: { name: 'instance' } },
			global: { plugins: [router], stubs: { RouterLink: false } },
		});

		const link = getByRole('link', { name: 'Instance policy' });
		expect(link).toHaveAttribute('href', '/instance');
		expect(link).toHaveAccessibleDescription(
			'One limit on total executions across the whole instance. 20,000 executions per month',
		);
		expect(queryByRole('button')).not.toBeInTheDocument();
		expect(
			getByTestId('limit-policy-card').querySelector('[data-icon="chevron-right"]'),
		).not.toBeNull();
	});

	it('is not a button and shows no chevron when it is not clickable', async () => {
		const { getByTestId, queryByRole, emitted } = renderComponent({
			props: { ...baseProps, clickable: false },
		});

		await fireEvent.click(getByTestId('limit-policy-card'));

		expect(queryByRole('button')).not.toBeInTheDocument();
		expect(getByTestId('limit-policy-card')).not.toHaveAttribute('tabindex');
		expect(
			getByTestId('limit-policy-card').querySelector('[data-icon="chevron-right"]'),
		).toBeNull();
		expect(emitted().select).toBeUndefined();
	});
});
