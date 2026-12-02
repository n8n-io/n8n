import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';

import AppTemplateBlankCard from './AppTemplateBlankCard.vue';

const renderComponent = createComponentRenderer(AppTemplateBlankCard);

describe('AppTemplateBlankCard', () => {
	it('tells the user to describe the app to the assistant', () => {
		const { getByTestId } = renderComponent();

		const card = getByTestId('app-template-blank');
		expect(card).toHaveTextContent('Start from scratch');
		expect(card).toHaveTextContent('Describe your app to the assistant.');
	});

	it('is selected with a click', async () => {
		const { getByTestId, emitted } = renderComponent();

		await userEvent.click(getByTestId('app-template-blank'));

		expect(emitted('select')).toHaveLength(1);
	});

	it.each(['{Enter}', ' '])('is selected with the keyboard: %j', async (key) => {
		const { getByTestId, emitted } = renderComponent();
		getByTestId('app-template-blank').focus();

		await userEvent.keyboard(key);

		expect(emitted('select')).toHaveLength(1);
	});

	it('can be reached with the keyboard as a button', () => {
		const { getByRole } = renderComponent();

		expect(getByRole('button')).toHaveAttribute('tabindex', '0');
	});
});
