import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';

import FirstWorkflowSlackKindCard from './FirstWorkflowSlackKindCard.vue';

const renderComponent = createComponentRenderer(FirstWorkflowSlackKindCard);

describe('FirstWorkflowSlackKindCard', () => {
	it('offers a person and a channel', () => {
		const { getByTestId } = renderComponent();

		expect(getByTestId('first-workflow-slack-kind-user')).toHaveTextContent('A person');
		expect(getByTestId('first-workflow-slack-kind-channel')).toHaveTextContent('A channel');
	});

	it.each([
		{ testId: 'first-workflow-slack-kind-user', kind: 'user' },
		{ testId: 'first-workflow-slack-kind-channel', kind: 'channel' },
	])('answers $kind when the user chooses it', async ({ testId, kind }) => {
		const { getByTestId, emitted } = renderComponent();

		await fireEvent.click(getByTestId(testId));

		expect(emitted('select')).toEqual([[kind]]);
	});

	it('asks one short question', () => {
		const { getByText } = renderComponent();

		expect(getByText('Where should the digest go in Slack?')).toBeInTheDocument();
	});

	it('keeps the chosen answer marked, and does not answer it again', async () => {
		const { getByTestId, emitted } = renderComponent({ props: { selected: 'channel' } });

		expect(getByTestId('first-workflow-slack-kind-channel')).toHaveAttribute(
			'aria-pressed',
			'true',
		);
		expect(getByTestId('first-workflow-slack-kind-user')).toHaveAttribute('aria-pressed', 'false');

		await fireEvent.click(getByTestId('first-workflow-slack-kind-channel'));
		expect(emitted('select')).toBeUndefined();
	});

	it('does not answer while it is locked', async () => {
		const { getByTestId, emitted } = renderComponent({ props: { locked: true } });

		await fireEvent.click(getByTestId('first-workflow-slack-kind-user'));

		expect(emitted('select')).toBeUndefined();
	});

	it('has no way to skip', () => {
		const { queryByTestId } = renderComponent();

		expect(queryByTestId('first-workflow-slack-kind-skip')).not.toBeInTheDocument();
	});
});
