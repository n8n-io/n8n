import { createComponentRenderer } from '@/__tests__/render';

import FirstWorkflowStepDots from './FirstWorkflowStepDots.vue';

const renderComponent = createComponentRenderer(FirstWorkflowStepDots);

const steps = ['Questions', 'Connect', 'Test', 'Publish'];

describe('FirstWorkflowStepDots', () => {
	it('has a dot for each step, and names the step that the user is on', () => {
		const { getByRole, getByText, container } = renderComponent({ props: { steps, current: 1 } });

		expect(container.querySelectorAll('li')).toHaveLength(4);
		expect(getByRole('navigation', { name: 'Step 2 of 4: Connect' })).toBeInTheDocument();
		expect(getByText('Connect')).toBeInTheDocument();
	});

	it('marks the current dot only', () => {
		const { container } = renderComponent({ props: { steps, current: 2 } });

		const dots = [...container.querySelectorAll('li')];
		expect(dots.map((dot) => dot.getAttribute('aria-current'))).toEqual([null, null, 'step', null]);
	});

	it('shows the last step when every step is done', () => {
		const { getByRole, container } = renderComponent({ props: { steps, current: 4 } });

		expect(getByRole('navigation', { name: 'Step 4 of 4: Publish' })).toBeInTheDocument();
		expect(container.querySelector('[aria-current]')).toBeNull();
	});
});
