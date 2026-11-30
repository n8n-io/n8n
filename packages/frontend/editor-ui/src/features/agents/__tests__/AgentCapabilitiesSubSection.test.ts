import { createComponentRenderer } from '@/__tests__/render';
import userEvent from '@testing-library/user-event';
import AgentCapabilitiesSubSection from '../components/AgentCapabilitiesSubSection.vue';

const renderComponent = createComponentRenderer(AgentCapabilitiesSubSection, {
	props: {
		title: 'Tools',
		description: 'What this agent can access',
		itemCount: 0,
		addLabel: 'Add tool',
	},
});

describe('AgentCapabilitiesSubSection', () => {
	it('shows a full add button next to the title when the list is empty', async () => {
		const user = userEvent.setup();
		const { getAllByRole, getByRole, getByText, emitted } = renderComponent({
			slots: { default: '<button>Existing tool</button>' },
		});

		const add = getByRole('button', { name: 'Add tool' });
		expect(add).toHaveTextContent('Add tool');
		expect(getAllByRole('button')).toEqual([add]);
		expect(
			getByText('Tools').compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();

		await user.click(add);
		expect(emitted('add')).toHaveLength(1);
	});

	it('shows an icon-only add button after the items when the list has items', async () => {
		const user = userEvent.setup();
		const { getAllByRole, getByRole, emitted } = renderComponent({
			props: { itemCount: 1 },
			slots: { default: '<button>Existing tool</button>' },
		});

		const add = getByRole('button', { name: 'Add tool' });
		expect(add).not.toHaveTextContent('Add tool');
		expect(getAllByRole('button')).toEqual([getByRole('button', { name: 'Existing tool' }), add]);

		await user.click(add);
		expect(emitted('add')).toHaveLength(1);
	});
});
