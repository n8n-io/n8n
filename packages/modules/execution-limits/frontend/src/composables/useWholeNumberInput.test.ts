import userEvent from '@testing-library/user-event';
import type { WholeNumberAdjustment } from '../utils/wholeNumber';
import { useWholeNumberInput } from './useWholeNumberInput';

const range = { min: 1, max: 2_147_483_647 };

function setup() {
	const entry = useWholeNumberInput({ locale: 'en-US', range });
	const input = document.createElement('input');
	document.body.replaceChildren(input);
	let adjustment: WholeNumberAdjustment | undefined;
	input.addEventListener('input', entry.normalizeInput, { capture: true });
	input.addEventListener('input', () => {
		adjustment = entry.takeAdjustment()?.adjustment;
	});
	input.focus();
	return { entry, input, adjustment: () => adjustment };
}

describe('useWholeNumberInput', () => {
	it.each([
		{ entry: 'type', text: '250', field: '250', adjustment: undefined },
		{ entry: 'type', text: '0', field: '1', adjustment: 'minimum' },
		{ entry: 'type', text: '05', field: '15', adjustment: undefined },
		{ entry: 'type', text: '-', field: '-', adjustment: undefined },
		{ entry: 'type', text: '-5', field: '1', adjustment: 'minimum' },
		{ entry: 'type', text: '-16', field: '16', adjustment: undefined },
		{ entry: 'type', text: '0.5', field: '1', adjustment: 'rounded' },
		{ entry: 'type', text: '12.', field: '12.', adjustment: undefined },
		{ entry: 'type', text: '12.0', field: '12', adjustment: 'wholeNumber' },
		{ entry: 'type', text: '12.05', field: '12', adjustment: 'rounded' },
		{ entry: 'type', text: '12.9999999999999999', field: '12', adjustment: 'rounded' },
		{ entry: 'type', text: '12.9{Backspace}', field: '1', adjustment: undefined },
		{ entry: 'type', text: '12.9{ArrowLeft}2', field: '122', adjustment: undefined },
		{ entry: 'type', text: '2147483648', field: '2,147,483,647', adjustment: 'maximum' },
		{ entry: 'type', text: '21474836480', field: '2,147,483,647', adjustment: 'maximum' },
		{ entry: 'type', text: '2147483648{Backspace}', field: '2,147,483,64', adjustment: undefined },
		{ entry: 'paste', text: '30,000,000,000,000', field: '2,147,483,647', adjustment: 'maximum' },
		{ entry: 'paste', text: '1,234.89', field: '1,234', adjustment: 'rounded' },
		{ entry: 'paste', text: '007', field: '7', adjustment: undefined },
	])(
		'shows $field with adjustment $adjustment after the $entry $text',
		async ({ entry, text, field, adjustment }) => {
			const view = setup();

			if (entry === 'paste') await userEvent.paste(text);
			else await userEvent.keyboard(text);

			expect(view.input).toHaveValue(field);
			expect(view.adjustment()).toBe(adjustment);
		},
	);

	it('commits a whole number and ends the fraction continuation', async () => {
		const { entry, input } = setup();
		await userEvent.keyboard('12.9');

		expect(entry.commit(12.9)).toEqual({ value: 12, adjustment: 'rounded' });
		await userEvent.keyboard('5');

		expect(input).toHaveValue('125');
	});

	it.each([
		{ text: '', isEmpty: true },
		{ text: '-', isEmpty: false },
	])('commits no number for "$text"', async ({ text, isEmpty }) => {
		const { entry } = setup();
		await userEvent.keyboard(`1{Backspace}${text}`);

		expect(entry.commit(undefined)).toBeUndefined();
		expect(entry.isEmpty()).toBe(isEmpty);
	});
});
