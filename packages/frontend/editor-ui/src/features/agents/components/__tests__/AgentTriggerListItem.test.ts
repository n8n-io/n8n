import { describe, expect, it } from 'vitest';
import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';
import AgentTriggerListItem from '@/features/agents/components/AgentTriggerListItem.vue';

const renderItem = createComponentRenderer(AgentTriggerListItem, {
	props: { icon: 'workflow', title: 'Lead enrichment', source: 'in Workflows' },
	global: {
		stubs: {
			N8nTooltip: { template: '<span><slot /><slot name="content" /></span>' },
		},
	},
});

describe('AgentTriggerListItem', () => {
	it('renders a button with the title and source', () => {
		const { getByRole } = renderItem();

		const button = getByRole('button');
		expect(button).toHaveAttribute('type', 'button');
		expect(button).toHaveTextContent('Lead enrichment');
		expect(button).toHaveTextContent('in Workflows');
	});

	it('shows the status after the full trigger label', () => {
		const { getByRole } = renderItem({
			props: { title: 'New chat thread', source: 'on Chat' },
			slots: { status: 'Suggested' },
		});

		expect(getByRole('button')).toHaveAccessibleName('New chat thread on Chat Suggested');
	});

	it('renders a div without button attributes', () => {
		const { container, queryByRole } = renderItem({ props: { as: 'div', disabled: true } });

		expect(queryByRole('button')).toBeNull();
		const main = container.querySelector('div > div');
		expect(main).not.toHaveAttribute('type');
		expect(main).not.toHaveAttribute('disabled');
	});

	it('disables the button', () => {
		const { getByRole } = renderItem({ props: { disabled: true } });

		expect(getByRole('button')).toBeDisabled();
	});

	it('passes attributes and listeners to the main element', async () => {
		const clicks: string[] = [];
		const { container } = renderItem({
			attrs: {
				'data-testid': 'row',
				'aria-description': 'Workflow is not published',
				onClick: () => clicks.push('click'),
			},
		});

		const row = container.querySelector('[data-testid="row"]');
		expect(row?.tagName).toBe('BUTTON');
		expect(row).toHaveAttribute('aria-description', 'Workflow is not published');
		if (row) await fireEvent.click(row);
		expect(clicks).toEqual(['click']);
	});

	it('shows the alert reasons', () => {
		const { container, getByText } = renderItem({
			props: { alert: { level: 'error', reasons: ['Missing credential'] } },
		});

		expect(
			container.querySelector('[data-testid="agent-trigger-list-item-alert"]'),
		).toBeInTheDocument();
		expect(getByText('Missing credential')).toBeInTheDocument();
	});

	it('renders the end slot outside the button', () => {
		const { getByRole } = renderItem({
			slots: { end: '<input type="checkbox" />' },
		});

		expect(getByRole('button')).not.toContainElement(getByRole('checkbox'));
	});

	it('keeps room for the end slot only when it is used', () => {
		const withEnd = renderItem({ slots: { end: '<input type="checkbox" />' } });
		expect(withEnd.getByRole('button').className).toContain('hasEnd');
		withEnd.unmount();

		const withoutEnd = renderItem();
		expect(withoutEnd.getByRole('button').className).not.toContain('hasEnd');
	});

	it('replaces the title with the title slot', () => {
		const { getByRole } = renderItem({ slots: { title: '<span>Custom title</span>' } });

		expect(getByRole('button')).toHaveTextContent('Custom title');
		expect(getByRole('button')).not.toHaveTextContent('Lead enrichment');
	});
});
