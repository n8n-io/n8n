import { waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import McpSetupHint from './McpSetupHint.vue';

const TITLE = "Can't find this option?";
const ANSWER = 'Ask your admin to add the n8n plugin.';

const renderComponent = createComponentRenderer(McpSetupHint, {
	slots: { default: `<p>${ANSWER}</p>` },
});

describe('McpSetupHint', () => {
	it('shows the question with the answer collapsed', () => {
		const { getByRole, queryByText } = renderComponent({ props: { title: TITLE } });

		const toggle = getByRole('button', { name: TITLE });
		expect(toggle).toHaveAttribute('aria-expanded', 'false');
		expect(toggle.querySelector('[data-icon="chevron-right"]')).toBeInTheDocument();
		expect(queryByText(ANSWER)).not.toBeInTheDocument();
	});

	it('expands and collapses the answer when the user selects the question', async () => {
		const { getByRole, getByText, queryByText } = renderComponent({ props: { title: TITLE } });
		const toggle = getByRole('button', { name: TITLE });

		await userEvent.click(toggle);

		expect(toggle).toHaveAttribute('aria-expanded', 'true');
		expect(toggle.querySelector('[data-icon="chevron-down"]')).toBeInTheDocument();
		expect(getByText(ANSWER)).toBeVisible();

		await userEvent.click(toggle);

		expect(toggle).toHaveAttribute('aria-expanded', 'false');
		await waitFor(() => {
			expect(queryByText(ANSWER)).not.toBeInTheDocument();
		});
	});

	it('expands the answer from the keyboard', async () => {
		const { getByRole, getByText } = renderComponent({ props: { title: TITLE } });
		const toggle = getByRole('button', { name: TITLE });

		toggle.focus();
		await userEvent.keyboard('{Enter}');

		expect(toggle).toHaveAttribute('aria-expanded', 'true');
		expect(getByText(ANSWER)).toBeVisible();
	});

	it('sets the tracking id as the data-attr of the toggle', () => {
		const { getByRole } = renderComponent({
			props: { title: TITLE, trackingId: 'mcp-chatgpt-hint-missing-option' },
		});

		expect(getByRole('button', { name: TITLE })).toHaveAttribute(
			'data-attr',
			'mcp-chatgpt-hint-missing-option',
		);
	});

	it('leaves out the data-attr when there is no tracking id', () => {
		const { getByRole } = renderComponent({ props: { title: TITLE } });

		expect(getByRole('button', { name: TITLE })).not.toHaveAttribute('data-attr');
	});
});
