import { computed, type MaybeRefOrGetter, toValue } from 'vue';
import {
	createNumberFormat,
	editNumberText,
	toWholeNumber,
	type NumberText,
	type WholeNumber,
	type WholeNumberRange,
} from '../utils/wholeNumber';

export function useWholeNumberInput(options: {
	locale: MaybeRefOrGetter<string>;
	range: WholeNumberRange;
}) {
	const numbers = computed(() => createNumberFormat(toValue(options.locale)));

	let isTextEmpty = true;
	let pendingAdjustment: WholeNumber | undefined;
	let previous: NumberText | undefined;

	function normalizeInput(event: Event) {
		const input = event.target;
		if (!(input instanceof HTMLInputElement)) return;
		const inputEvent = event instanceof InputEvent ? event : undefined;
		const isAtEnd = input.selectionStart === input.value.length;
		const appended = inputEvent?.inputType === 'insertText' && isAtEnd ? inputEvent.data : null;
		const edit = editNumberText(
			input.value,
			appended ?? undefined,
			previous,
			numbers.value,
			options.range,
		);
		isTextEmpty = input.value.trim() === '';
		previous = undefined;
		pendingAdjustment = undefined;
		if (inputEvent?.isComposing) return;

		if (edit.shown !== input.value) input.value = edit.shown;
		previous = edit.previous;
		if (edit.wholeNumber?.adjustment) pendingAdjustment = edit.wholeNumber;
	}

	function takeAdjustment() {
		const adjusted = pendingAdjustment;
		pendingAdjustment = undefined;
		return adjusted;
	}

	function commit(value: number | undefined) {
		previous = undefined;
		if (value === undefined || !Number.isFinite(value)) return undefined;
		return toWholeNumber(value, options.range);
	}

	return { normalizeInput, takeAdjustment, commit, isEmpty: () => isTextEmpty };
}
