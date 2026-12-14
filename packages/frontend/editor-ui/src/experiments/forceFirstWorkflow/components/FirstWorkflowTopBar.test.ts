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

	it('offers no skip once the flow is done', () => {
		const { queryByTestId } = renderComponent({ props: { showSkip: false } });

		expect(queryByTestId('first-workflow-skip')).not.toBeInTheDocument();
	});
});
