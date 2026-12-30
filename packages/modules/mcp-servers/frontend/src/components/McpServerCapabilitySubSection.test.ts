import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';

import McpServerCapabilitySubSection from './McpServerCapabilitySubSection.vue';

const renderSubSection = createComponentRenderer(McpServerCapabilitySubSection, {
	props: {
		title: 'Tools',
		description: 'Nodes that AI clients can call as tools.',
		itemCount: 0,
		addLabel: 'Add tool',
		addButtonTestId: 'add-tool',
	},
});

describe('McpServerCapabilitySubSection', () => {
	it('shows the title, description, and "+ Add" on the right when empty', async () => {
		const { getByRole, getByText, emitted } = renderSubSection();

		expect(getByText('Tools')).toBeInTheDocument();
		expect(getByText('Nodes that AI clients can call as tools.')).toBeInTheDocument();
		const addButton = getByRole('button', { name: 'Add tool' });
		expect(addButton).toHaveTextContent(/^Add$/);

		await userEvent.click(addButton);
		expect(emitted('add')).toHaveLength(1);
	});

	it('shows the chips and an icon-only "+" button below the title when populated', async () => {
		const { getByRole, getByText, emitted } = renderSubSection({
			props: { itemCount: 1 },
			slots: { default: '<button type="button">send_message</button>' },
		});

		expect(getByText('Tools')).toBeInTheDocument();
		expect(getByText('send_message')).toBeInTheDocument();
		const addButton = getByRole('button', { name: 'Add tool' });
		expect(addButton).not.toHaveTextContent('Add');

		await userEvent.click(addButton);
		expect(emitted('add')).toHaveLength(1);
	});

	it('shows the empty text without an add button when empty and hideAdd is true', () => {
		const { getByTestId, queryByTestId } = renderSubSection({
			props: {
				hideAdd: true,
				emptyText: 'No tools yet.',
				emptyTestId: 'empty-tools',
			},
		});

		expect(queryByTestId('add-tool')).not.toBeInTheDocument();
		expect(getByTestId('empty-tools')).toHaveTextContent('No tools yet.');
	});

	it('keeps chips and hides the add button when populated and hideAdd is true', () => {
		const { getByText, queryByTestId } = renderSubSection({
			props: { itemCount: 1, hideAdd: true },
			slots: { default: '<button type="button">send_message</button>' },
		});

		expect(getByText('send_message')).toBeInTheDocument();
		expect(queryByTestId('add-tool')).not.toBeInTheDocument();
	});
});
