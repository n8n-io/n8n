import { createNumberFormat, editNumberText } from './wholeNumber';

const range = { min: 1, max: 2_147_483_647 };

function enter(steps: string[], locale = 'en-US') {
	const numbers = createNumberFormat(locale);
	const [first, ...keys] = steps;
	let edit = editNumberText(first, undefined, undefined, numbers, range);
	for (const key of keys) {
		edit = editNumberText(edit.shown + key, key, edit.previous, numbers, range);
	}
	return { shown: edit.shown, adjustment: edit.wholeNumber?.adjustment };
}

describe('editNumberText', () => {
	it.each([
		{ steps: ['250'], shown: '250', adjustment: undefined },
		{ steps: ['-'], shown: '-', adjustment: undefined },
		{ steps: ['0'], shown: '1', adjustment: 'minimum' },
		{ steps: ['-5'], shown: '1', adjustment: 'minimum' },
		{ steps: ['-1', '6'], shown: '16', adjustment: undefined },
		{ steps: ['-1.5', '6'], shown: '16', adjustment: undefined },
		{ steps: ['12.'], shown: '12.', adjustment: undefined },
		{ steps: ['12.0'], shown: '12', adjustment: 'wholeNumber' },
		{ steps: ['12.0', '5'], shown: '12', adjustment: 'rounded' },
		{ steps: ['12.9999999999999999'], shown: '12', adjustment: 'rounded' },
		{ steps: ['1,234.89'], shown: '1,234', adjustment: 'rounded' },
		{ steps: ['007'], shown: '7', adjustment: undefined },
		{ steps: ['2147483648'], shown: '2,147,483,647', adjustment: 'maximum' },
		{ steps: ['30,000,000,000,000'], shown: '2,147,483,647', adjustment: 'maximum' },
	])('shows $shown with adjustment $adjustment for $steps', ({ steps, shown, adjustment }) => {
		expect(enter(steps)).toEqual({ shown, adjustment });
	});

	it.each([
		{ steps: ['12,9'], shown: '12', adjustment: 'rounded' },
		{ steps: ['1.234,5'], shown: '1.234', adjustment: 'rounded' },
	])('reads $steps with a comma as the decimal separator', ({ steps, shown, adjustment }) => {
		expect(enter(steps, 'de-DE')).toEqual({ shown, adjustment });
	});
});
