import { loadLanguage, setLanguage } from '@n8n/i18n';
import { createComponentRenderer } from '@n8n/frontend-test-utils';

import LimitSummary from './LimitSummary.vue';

const renderComponent = createComponentRenderer(LimitSummary);

describe('LimitSummary', () => {
	it.each([
		['day', '500/day'],
		['week', '500/wk'],
		['month', '500/mo'],
	] as const)('shows the short period of %s', (periodUnit, text) => {
		const { getByText } = renderComponent({ props: { periodUnit, maxExecutions: 500 } });

		expect(getByText(text)).toBeInTheDocument();
	});

	it.each([
		[999, '999/mo'],
		[1500, '1.5k/mo'],
		[10000, '10k/mo'],
		[20000, '20k/mo'],
		[999499, '999k/mo'],
		[999500, '1M/mo'],
		[1500000, '1.5M/mo'],
		[2147483647, '2,147M/mo'],
	])('shows %s in compact form', (maxExecutions, text) => {
		const { getByText } = renderComponent({ props: { periodUnit: 'month', maxExecutions } });

		expect(getByText(text)).toBeInTheDocument();
	});

	it('shows a text and no icon when there is no maximum', () => {
		const { getByText, queryByTestId, queryByRole } = renderComponent({
			props: { periodUnit: 'month', maxExecutions: null },
		});

		expect(getByText('No limits yet')).toBeInTheDocument();
		expect(queryByTestId('limit-summary-icon')).not.toBeInTheDocument();
		expect(queryByRole('img')).not.toBeInTheDocument();
	});

	it('shows the play icon with a maximum', () => {
		const { getByTestId } = renderComponent({
			props: { periodUnit: 'month', maxExecutions: 20000 },
		});

		expect(getByTestId('limit-summary-icon')).toHaveAttribute('data-icon', 'play');
	});

	it('hides the short text from screen readers and reads the full text', () => {
		const { getByText, getByTestId } = renderComponent({
			props: { periodUnit: 'month', maxExecutions: 20000 },
		});

		expect(getByText('20k/mo').closest('[aria-hidden="true"]')).not.toBeNull();
		expect(getByTestId('limit-summary')).toHaveAccessibleName('');
		expect(getByTestId('limit-summary-label').closest('[aria-hidden="true"]')).toBeNull();
	});

	it.each([
		[20000, 'month', '20,000 executions per month'],
		[1500, 'week', '1,500 executions per week'],
		[1, 'day', '1 execution per day'],
	] as const)('labels %s per %s with the full text', (maxExecutions, periodUnit, name) => {
		const { getByTestId } = renderComponent({ props: { periodUnit, maxExecutions } });

		expect(getByTestId('limit-summary-label')).toHaveTextContent(name);
	});

	it('formats the digits in the locale and keeps the suffix of the design', () => {
		loadLanguage('de', {});
		onTestFinished(() => {
			setLanguage('en');
		});

		const { getByText, getByTestId } = renderComponent({
			props: { periodUnit: 'month', maxExecutions: 1500 },
		});

		expect(getByText('1,5k/mo')).toBeInTheDocument();
		expect(getByTestId('limit-summary-label')).toHaveTextContent('1.500 executions per month');
	});
});
