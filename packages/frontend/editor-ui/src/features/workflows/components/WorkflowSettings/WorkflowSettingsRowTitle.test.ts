import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import WorkflowSettingsRowTitle from './WorkflowSettingsRowTitle.vue';

const renderComponent = createComponentRenderer(WorkflowSettingsRowTitle);

describe('WorkflowSettingsRowTitle', () => {
	it('shows the title without a help icon when there is no tooltip', () => {
		const { getByText, queryByTestId } = renderComponent({ props: { title: 'Timezone' } });

		expect(getByText('Timezone')).toBeInTheDocument();
		expect(queryByTestId('workflow-settings-help-icon')).not.toBeInTheDocument();
	});

	it('shows a help icon when the tooltip prop is set', () => {
		const { getByTestId } = renderComponent({
			props: { title: 'Timezone', tooltip: 'The timezone of the workflow' },
		});

		expect(getByTestId('workflow-settings-help-icon')).toBeInTheDocument();
	});

	it('shows a help icon when the tooltip slot is filled', () => {
		const { getByTestId } = renderComponent({
			props: { title: 'Timezone' },
			slots: { tooltip: 'Rich help' },
		});

		expect(getByTestId('workflow-settings-help-icon')).toBeInTheDocument();
	});

	it('opens the tooltip when the help icon gets keyboard focus', async () => {
		const { getByRole, findAllByText } = renderComponent({
			props: { title: 'Timezone', tooltip: 'The timezone of the workflow' },
		});

		await userEvent.tab();

		expect(getByRole('button', { name: 'More info about Timezone' })).toHaveFocus();
		expect((await findAllByText('The timezone of the workflow')).length).toBeGreaterThan(0);
	});

	it('renders a label for the control when labelFor is set', () => {
		const { getByText } = renderComponent({
			props: { title: 'Available in MCP', labelFor: 'availableInMCP' },
		});

		expect(getByText('Available in MCP').closest('label')).toHaveAttribute('for', 'availableInMCP');
	});

	it('keeps the help button out of the label, so it does not add to the control name', () => {
		const { getByRole, getByText } = renderComponent({
			props: { title: 'Available in MCP', labelFor: 'availableInMCP', tooltip: 'Help' },
		});

		expect(getByText('Available in MCP').closest('label')?.textContent?.trim()).toBe(
			'Available in MCP',
		);
		expect(
			getByRole('button', { name: 'More info about Available in MCP' }).closest('label'),
		).toBeNull();
	});

	it('renders no label when labelFor is not set', () => {
		const { container } = renderComponent({ props: { title: 'Timezone' } });

		expect(container.querySelector('label')).toBeNull();
	});
});
