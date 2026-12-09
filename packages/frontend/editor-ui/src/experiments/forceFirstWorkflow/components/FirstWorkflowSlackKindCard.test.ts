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

	it('lets the user skip', async () => {
		const { getByTestId, emitted } = renderComponent();

		await fireEvent.click(getByTestId('first-workflow-slack-kind-skip'));

		expect(emitted('skip')).toHaveLength(1);
	});
});
