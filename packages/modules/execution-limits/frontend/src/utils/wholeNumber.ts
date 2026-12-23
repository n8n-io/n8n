import { NumberParser } from '@internationalized/number';
import clamp from 'lodash/clamp';

export type WholeNumberRange = { min: number; max: number };

export type WholeNumberAdjustment = 'minimum' | 'maximum' | 'rounded' | 'wholeNumber';

export type WholeNumber = { value: number; adjustment?: WholeNumberAdjustment };

export type NumberFormat = {
	parse: (text: string) => number;
	format: (value: number) => string;
	decimalSeparator: string;
};

export type NumberText = { shown: string; typed: string };

export function createNumberFormat(locale: string): NumberFormat {
	const options = { maximumFractionDigits: 20, useGrouping: true };
	const parser = new NumberParser(locale, options);
	const formatter = new Intl.NumberFormat(locale, options);
	const decimal = formatter.formatToParts(1.1).find((part) => part.type === 'decimal');
	return {
		parse: (text) => parser.parse(text),
		format: (value) => formatter.format(value),
		decimalSeparator: decimal?.value ?? '.',
	};
}

export function toWholeNumber(
	entered: number,
	range: WholeNumberRange,
	whole = Math.floor(entered),
): WholeNumber {
	const value = clamp(whole, range.min, range.max);
	if (whole < range.min) return { value, adjustment: 'minimum' };
	if (whole > range.max) return { value, adjustment: 'maximum' };
	if (entered !== whole) return { value, adjustment: 'rounded' };
	return { value };
}

export function readWholeNumber(
	text: string,
	numbers: NumberFormat,
	range: WholeNumberRange,
): WholeNumber | undefined {
	const entered = numbers.parse(text);
	if (!Number.isFinite(entered)) return undefined;
	const [wholeText, fractionText = ''] = text.split(numbers.decimalSeparator);
	if (!/\p{Nd}/u.test(fractionText)) return toWholeNumber(entered, range);
	const wholeNumber = toWholeNumber(entered, range, numbers.parse(wholeText) || 0);
	return wholeNumber.adjustment ? wholeNumber : { ...wholeNumber, adjustment: 'wholeNumber' };
}

export function editNumberText(
	text: string,
	appended: string | undefined,
	previous: NumberText | undefined,
	numbers: NumberFormat,
	range: WholeNumberRange,
): { shown: string; wholeNumber?: WholeNumber; previous?: NumberText } {
	const continues = previous && appended && text === previous.shown + appended;
	const typed = continues ? previous.typed + appended : text;
	const wholeNumber = readWholeNumber(typed, numbers, range);
	if (!wholeNumber || (!wholeNumber.adjustment && !/^\s*0\p{Nd}/u.test(typed)))
		return { shown: text, wholeNumber };

	const shown = numbers.format(wholeNumber.value);
	const hidesFraction =
		wholeNumber.adjustment === 'rounded' || wholeNumber.adjustment === 'wholeNumber';
	return { shown, wholeNumber, previous: hidesFraction ? { shown, typed } : undefined };
}
