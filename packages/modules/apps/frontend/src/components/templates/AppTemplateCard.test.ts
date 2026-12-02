import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';

import { approvalPortal } from '../../__tests__/templateFixtures';
import AppTemplateCard from './AppTemplateCard.vue';

const renderComponent = createComponentRenderer(AppTemplateCard, {
	props: { template: approvalPortal },
});

describe('AppTemplateCard', () => {
	it('shows the name, the description and what the template includes', () => {
		const { getByTestId } = renderComponent();

		const card = getByTestId('app-template-approval-portal');
		expect(card).toHaveTextContent('Approval portal');
		expect(card).toHaveTextContent(
			'Collect requests and let a reviewer approve or reject each one.',
		);
		expect(card).toHaveTextContent('Includes 1 data table and 2 workflows');
	});

	it('uses the plural forms for more than one table and workflow', () => {
		const { getByTestId } = renderComponent({
			props: { template: { ...approvalPortal, includes: { dataTables: 2, workflows: 3 } } },
		});

		expect(getByTestId('app-template-approval-portal')).toHaveTextContent(
			'Includes 2 data tables and 3 workflows',
		);
	});

	it('is selected with a click', async () => {
		const { getByTestId, emitted } = renderComponent();

		await userEvent.click(getByTestId('app-template-approval-portal'));

		expect(emitted('select')).toHaveLength(1);
	});

	it.each(['{Enter}', ' '])('is selected with the keyboard: %j', async (key) => {
		const { getByTestId, emitted } = renderComponent();
		getByTestId('app-template-approval-portal').focus();

		await userEvent.keyboard(key);

		expect(emitted('select')).toHaveLength(1);
	});

	it('can be reached with the keyboard as a button', () => {
		const { getByRole } = renderComponent();

		expect(getByRole('button')).toHaveAttribute('tabindex', '0');
	});
});
