import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';

import FirstWorkflowPublished from './FirstWorkflowPublished.vue';

const renderComponent = createComponentRenderer(FirstWorkflowPublished);

const renderPage = (hasSlack = false) => renderComponent({ props: { hasSlack } });

describe('FirstWorkflowPublished', () => {
	it('says that the workflow is live and asks what is next', () => {
		const { getByText } = renderPage();

		expect(getByText('Your first workflow is live!')).toBeInTheDocument();
		expect(getByText('What would you like to do next?')).toBeInTheDocument();
	});

	it('keeps to the headline, the question and the two choices', () => {
		const { queryByTestId, queryByText } = renderPage();

		expect(queryByTestId('first-workflow-published-status')).not.toBeInTheDocument();
		expect(queryByText('Active')).not.toBeInTheDocument();
	});

	it('offers to integrate Slack and to start something new', async () => {
		const { getByTestId, getByText, emitted } = renderPage();

		expect(getByText('Integrate with Slack')).toBeInTheDocument();
		expect(getByText('Suggested')).toBeInTheDocument();
		expect(getByText('Start something new')).toBeInTheDocument();

		await fireEvent.click(getByTestId('first-workflow-add-slack'));
		await fireEvent.click(getByTestId('first-workflow-start-new'));

		expect(emitted('addSlack')).toHaveLength(1);
		expect(emitted('startNew')).toHaveLength(1);
	});

	it('does not offer Slack again once the digest goes to Slack', () => {
		const { getByText, queryByTestId } = renderPage(true);

		expect(getByText('Your digest now goes to Slack too')).toBeInTheDocument();
		expect(queryByTestId('first-workflow-add-slack')).not.toBeInTheDocument();
		expect(queryByTestId('first-workflow-start-new')).toBeInTheDocument();
	});
});
