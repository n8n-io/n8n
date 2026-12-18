import { NumberParser } from '@internationalized/number';
import clamp from 'lodash/clamp';
import { computed, type MaybeRefOrGetter, toValue } from 'vue';

export type WholeNumberRange = { min: number; max: number };

export type WholeNumberAdjustment = 'minimum' | 'maximum' | 'rounded' | 'wholeNumber';

export type WholeNumber = { value: number; adjustment?: WholeNumberAdjustment };

export type WholeNumberEntry = { state: 'empty' } | { state: 'incomplete' } | WholeNumber;

export function toWholeNumber(
	entered: number,
	range: WholeNumberRange,
	{ wholePart = entered, hasFraction = false } = {},
): WholeNumber {
	const value = clamp(Math.floor(wholePart), range.min, range.max);
	if (entered < range.min) return { value, adjustment: 'minimum' };
	if (entered > range.max) return { value, adjustment: 'maximum' };
	if (entered !== value) return { value, adjustment: 'rounded' };
	return { value, adjustment: hasFraction ? 'wholeNumber' : undefined };
}

export function useWholeNumberInput(options: {
	locale: MaybeRefOrGetter<string>;
	range: WholeNumberRange;
}) {
	const numberOptions = { maximumFractionDigits: 20, useGrouping: true };
	const parser = computed(() => new NumberParser(toValue(options.locale), numberOptions));
	const formatter = computed(() => new Intl.NumberFormat(toValue(options.locale), numberOptions));
	const decimalSeparator = computed(
		() => formatter.value.formatToParts(1.1).find((part) => part.type === 'decimal')?.value ?? '.',
	);

	let isTextEmpty = true;
	let pendingAdjustment: WholeNumber | undefined;
	let fractionContinuation: { typed: string; displayed: string } | undefined;

	function hasFractionDigits(text: string) {
		return /\p{Nd}/u.test(text.split(decimalSeparator.value)[1] ?? '');
	}

	function hasLeadingZero(text: string) {
		return /^\s*0\p{Nd}/u.test(text);
	}

	function readText(text: string): WholeNumberEntry {
		if (text.trim() === '') return { state: 'empty' };
		const entered = parser.value.parse(text);
		if (!Number.isFinite(entered)) return { state: 'incomplete' };
		const hasFraction = hasFractionDigits(text);
		const wholePart =
			hasFraction && entered >= 1
				? parser.value.parse(text.split(decimalSeparator.value)[0])
				: entered;
		return toWholeNumber(entered, options.range, { wholePart, hasFraction });
	}

	function typedText(input: HTMLInputElement, event: InputEvent | undefined) {
		const inserted = event?.inputType === 'insertText' ? event.data : null;
		if (!fractionContinuation || !inserted) return input.value;
		const { typed, displayed } = fractionContinuation;
		const isInsertedAtEnd =
			input.value === displayed + inserted && input.selectionStart === input.value.length;
		return isInsertedAtEnd ? typed + inserted : input.value;
	}

	function normalizeInput(event: Event) {
		const input = event.target;
		if (!(input instanceof HTMLInputElement)) return;
		const inputEvent = event instanceof InputEvent ? event : undefined;
		isTextEmpty = input.value.trim() === '';
		const typed = typedText(input, inputEvent);
		fractionContinuation = undefined;
		pendingAdjustment = undefined;

		if (inputEvent?.isComposing) return;
		const entry = readText(typed);
		if (!('value' in entry)) return;
		if (!entry.adjustment && !hasLeadingZero(typed)) return;

		const displayed = formatter.value.format(entry.value);
		input.value = displayed;
		if (!entry.adjustment) return;
		pendingAdjustment = entry;
		if (hasFractionDigits(typed)) fractionContinuation = { typed, displayed };
	}

	function takeAdjustment() {
		const adjusted = pendingAdjustment;
		pendingAdjustment = undefined;
		return adjusted;
	}

	function commit(value: number | undefined): WholeNumberEntry {
		fractionContinuation = undefined;
		if (value === undefined || !Number.isFinite(value)) {
			return { state: isTextEmpty ? 'empty' : 'incomplete' };
		}
		return toWholeNumber(value, options.range);
	}

	return { normalizeInput, takeAdjustment, commit };
}
