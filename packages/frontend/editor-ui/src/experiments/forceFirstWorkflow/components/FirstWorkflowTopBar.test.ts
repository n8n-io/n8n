import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';

import FirstWorkflowTopBar from './FirstWorkflowTopBar.vue';

const renderComponent = createComponentRenderer(FirstWorkflowTopBar);

describe('FirstWorkflowTopBar', () => {
	it('lets the user skip', async () => {
		const { getByTestId, emitted } = renderComponent({ props: { showSkip: true } });

		expect(getByTestId('first-workflow-skip')).toHaveTextContent('Skip');
		await fireEvent.click(getByTestId('first-workflow-skip'));

		expect(emitted('skip')).toHaveLength(1);
	});

	// The button stays in the layout, so the bar keeps its height and the page does not move.
	it('hides the skip from the user and from the keyboard once the flow is done', () => {
		const { getByTestId } = renderComponent({ props: { showSkip: false } });

		expect(getByTestId('first-workflow-skip')).toHaveAttribute('aria-hidden', 'true');
		expect(getByTestId('first-workflow-skip')).toHaveAttribute('tabindex', '-1');
	});
});
