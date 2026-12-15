import { isRecord } from '@n8n/utils/is-record';

import type { JsonValue } from '../common';
import type { StepInputSources } from '../dependencies';
import type { ActionDeclaration, ActionInput, ItemSource, StepSlots } from './execution.types';

/**
 * A stored action as an `ActionDeclaration`, or `undefined` when it does not
 * have that shape. The round row is a write from outside the type system, so
 * the shape is checked here.
 */
export function actionDeclaration(action: JsonValue): ActionDeclaration | undefined {
	if (!isRecord(action) || typeof action.nodeId !== 'string') return undefined;
	const { inputs } = action;
	if (
		!isRecord(inputs) ||
		inputs.kind !== 'inputItem' ||
		!isIndex(inputs.slot) ||
		!isIndex(inputs.itemIndex)
	) {
		return undefined;
	}
	return {
		nodeId: action.nodeId,
		inputs: { kind: 'inputItem', slot: inputs.slot, itemIndex: inputs.itemIndex },
		metadata: action.metadata ?? null,
	};
}

/**
 * The inputs of a spawned step: the one item that `input` names in the inputs
 * of the declaring step, in slot 0, with the source of that item. `undefined`
 * when the slot holds no list or the list has no such item.
 */
export function pickActionInput(
	declaring: { inputs: StepSlots; inputSources: StepInputSources },
	input: ActionInput,
): { inputs: StepSlots; inputSources: StepInputSources } | undefined {
	const items = declaring.inputs[input.slot];
	if (!Array.isArray(items) || input.itemIndex >= items.length) return undefined;

	const source = sourceOfItem(declaring.inputSources[input.slot] ?? [], input.itemIndex);
	return {
		inputs: [[items[input.itemIndex]]],
		inputSources: [source ? [source] : []],
	};
}

function sourceOfItem(sources: ItemSource[], itemIndex: number): ItemSource | undefined {
	let start = 0;
	for (const source of sources) {
		if (itemIndex < start + source.itemCount) {
			return { ...source, offset: source.offset + itemIndex - start, itemCount: 1 };
		}
		start += source.itemCount;
	}
	return undefined;
}

const isIndex = (value: unknown): value is number =>
	typeof value === 'number' && Number.isInteger(value) && value >= 0;
