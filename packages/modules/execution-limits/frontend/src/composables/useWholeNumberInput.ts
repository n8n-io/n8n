import { NumberParser } from '@internationalized/number';
import clamp from 'lodash/clamp';
import { computed, type MaybeRefOrGetter, toValue } from 'vue';

export type WholeNumberRange = { min: number; max: number };

export type WholeNumberAdjustment = 'minimum' | 'maximum' | 'rounded' | 'wholeNumber';

export type WholeNumber = { value: number; adjustment?: WholeNumberAdjustment };

export function toWholeNumber(
	entered: number,
	range: WholeNumberRange,
	wholePart = entered,
	hasFraction = false,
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
	const formatOptions = { maximumFractionDigits: 20, useGrouping: true };
	const parser = computed(() => new NumberParser(toValue(options.locale), formatOptions));
	const formatter = computed(() => new Intl.NumberFormat(toValue(options.locale), formatOptions));
	const decimalSeparator = computed(
		() => formatter.value.formatToParts(1.1).find((part) => part.type === 'decimal')?.value ?? '.',
	);

	let isTextEmpty = true;
	let pendingAdjustment: WholeNumber | undefined;
	let fractionContinuation: { typed: string; displayed: string } | undefined;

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

		const entered = parser.value.parse(typed);
		if (!Number.isFinite(entered)) return;
		const [wholeText, fractionText = ''] = typed.split(decimalSeparator.value);
		const hasFraction = /\p{Nd}/u.test(fractionText);
		const wholePart = hasFraction && entered >= 1 ? parser.value.parse(wholeText) : entered;
		const adjusted = toWholeNumber(entered, options.range, wholePart, hasFraction);
		const hasLeadingZero = /^\s*0\p{Nd}/u.test(typed);
		if (!adjusted.adjustment && !hasLeadingZero) return;

		const displayed = formatter.value.format(adjusted.value);
		input.value = displayed;
		if (!adjusted.adjustment) return;
		pendingAdjustment = adjusted;
		if (hasFraction) fractionContinuation = { typed, displayed };
	}

	function takeAdjustment() {
		const adjusted = pendingAdjustment;
		pendingAdjustment = undefined;
		return adjusted;
	}

	function commit(value: number | undefined) {
		fractionContinuation = undefined;
		if (value === undefined || !Number.isFinite(value)) return undefined;
		return toWholeNumber(value, options.range);
	}

	return { normalizeInput, takeAdjustment, commit, isEmpty: () => isTextEmpty };
}
