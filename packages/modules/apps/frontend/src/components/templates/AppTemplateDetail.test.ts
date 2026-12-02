import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';

import { supportDesk } from '../../__tests__/templateFixtures';
import AppTemplateDetail from './AppTemplateDetail.vue';

const renderComponent = createComponentRenderer(AppTemplateDetail, {
	props: { template: supportDesk, installing: false, name: 'Support desk' },
});

describe('AppTemplateDetail', () => {
	it('lists the data tables and the workflows that the template creates', () => {
		const { getByTestId } = renderComponent();

		expect(getByTestId('app-template-data-tables')).toHaveTextContent('Support tickets');
		expect(getByTestId('app-template-data-tables')).toHaveTextContent('Ticket comments');
		expect(getByTestId('app-template-workflows')).toHaveTextContent('Support desk: Create ticket');
		expect(getByTestId('app-template-workflows')).toHaveTextContent('Support desk: Add comment');
	});

	it('shows the name of the app', () => {
		const { getByTestId } = renderComponent();

		expect(getByTestId('app-template-name')).toHaveValue('Support desk');
	});

	it('reports a change of the name', async () => {
		const { getByTestId, emitted } = renderComponent();

		await userEvent.type(getByTestId('app-template-name'), '!');

		expect(emitted('update:name')?.at(-1)).toEqual(['Support desk!']);
	});

	it('asks to go back and to install', async () => {
		const { getByTestId, emitted } = renderComponent();

		await userEvent.click(getByTestId('app-template-back'));
		await userEvent.click(getByTestId('app-template-use-support-desk'));

		expect(emitted('back')).toHaveLength(1);
		expect(emitted('install')).toHaveLength(1);
	});

	it('does not install an app without a name', () => {
		const { getByTestId } = renderComponent({ props: { name: '   ' } });

		expect(getByTestId('app-template-use-support-desk')).toBeDisabled();
	});

	it('locks the name and the back button while the install runs', () => {
		const { getByTestId } = renderComponent({ props: { installing: true } });

		expect(getByTestId('app-template-name')).toBeDisabled();
		expect(getByTestId('app-template-back')).toBeDisabled();
	});
});
