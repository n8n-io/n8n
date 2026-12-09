import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';

import FirstWorkflowPublished from './FirstWorkflowPublished.vue';

const renderComponent = createComponentRenderer(FirstWorkflowPublished);

const renderPage = () =>
	renderComponent({
		props: { workflowName: 'Daily inbox digest', schedule: 'Every day at 8:00 AM' },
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

	it('offers to add Slack and to start something new', async () => {
		const { getByTestId, emitted } = renderPage();

		await fireEvent.click(getByTestId('first-workflow-add-slack'));
		await fireEvent.click(getByTestId('first-workflow-start-new'));

		expect(emitted('addSlack')).toHaveLength(1);
		expect(emitted('startNew')).toHaveLength(1);
	});
});
