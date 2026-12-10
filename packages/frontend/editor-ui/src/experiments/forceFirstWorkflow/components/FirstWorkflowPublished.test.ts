import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';

import FirstWorkflowPublished from './FirstWorkflowPublished.vue';

const renderComponent = createComponentRenderer(FirstWorkflowPublished);

const renderPage = (hasSlack = false) =>
	renderComponent({
		props: { workflowName: 'Daily inbox digest', schedule: 'Every day at 8:00 AM', hasSlack },
	});

describe('FirstWorkflowPublished', () => {
	it('says that the workflow is live', () => {
		const { getByText } = renderPage();

		expect(getByText('Your first workflow is live')).toBeInTheDocument();
		expect(getByText('Active')).toBeInTheDocument();
	});

	it('shows the workflow and when it runs', () => {
		const { getByTestId } = renderPage();

		const status = getByTestId('first-workflow-published-status');
		expect(status).toHaveTextContent('Daily inbox digest');
		expect(status).toHaveTextContent('Every day at 8:00 AM');
	});

	it('offers to integrate Slack and to start something new', async () => {
		const { getByTestId, getByText, emitted } = renderPage();

		expect(getByText('Integrate with Slack')).toBeInTheDocument();
		expect(getByText('Send your digest to Slack')).toBeInTheDocument();

		await fireEvent.click(getByTestId('first-workflow-add-slack'));
		await fireEvent.click(getByTestId('first-workflow-start-new'));

		expect(emitted('addSlack')).toHaveLength(1);
		expect(emitted('startNew')).toHaveLength(1);
	});

	it('does not offer Slack again once the digest goes to Slack', () => {
		const { getByText, queryByTestId } = renderPage(true);

		expect(getByText('Your digest now goes to Slack too')).toBeInTheDocument();
		expect(queryByTestId('first-workflow-add-slack')).not.toBeInTheDocument();
	});
});
