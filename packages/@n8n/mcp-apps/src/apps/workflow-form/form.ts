import { isRecord } from '@n8n/utils/is-record';

export const SUBMIT_WORKFLOW_FORM_TOOL_NAME = 'submit_workflow_form';

/** One Form Trigger field, as the server sends it in the open tool's result. */
export type WorkflowFormField = {
	key: string;
	label: string;
	type: 'text' | 'textarea' | 'number' | 'email' | 'date' | 'select' | 'multiselect';
	required: boolean;
	options?: string[];
	placeholder?: string;
	minSelections?: number;
	maxSelections?: number;
};

/** Structured content of an `open_workflow_form` tool result. */
export type WorkflowFormSpec = {
	workflowId: string;
	title: string;
	description?: string;
	fields: WorkflowFormField[];
	values?: Record<string, unknown>;
};

/** A number input's `v-model` holds a number, so values can be numbers too. */
export type FormValues = Record<string, string | number | string[]>;

export function isWorkflowFormSpec(value: unknown): value is WorkflowFormSpec {
	return (
		isRecord(value) &&
		typeof value.workflowId === 'string' &&
		typeof value.title === 'string' &&
		Array.isArray(value.fields)
	);
}

/** Starting values from what the server pre-filled; anything that doesn't fit the field is dropped. */
export function initialValues(spec: WorkflowFormSpec): FormValues {
	const values: FormValues = {};
	for (const field of spec.fields) {
		const given = spec.values?.[field.key];
		if (field.type === 'multiselect') {
			const picked = Array.isArray(given) ? given.map(String) : [];
			values[field.key] = [...new Set(picked.filter((option) => field.options?.includes(option)))];
		} else if (typeof given === 'string' || typeof given === 'number') {
			const text = String(given);
			values[field.key] = field.type === 'select' && !field.options?.includes(text) ? '' : text;
		} else {
			values[field.key] = '';
		}
	}
	return values;
}

/**
 * Drops empty fields and turns number fields into numbers. Returns plain values:
 * the host gets them through `postMessage`, which can't copy Vue's reactive arrays.
 */
export function toSubmitValues(
	fields: WorkflowFormField[],
	values: FormValues,
): Record<string, string | number | string[]> {
	const out: Record<string, string | number | string[]> = {};
	for (const field of fields) {
		const value = values[field.key];
		if (Array.isArray(value)) {
			if (value.length > 0) out[field.key] = [...value];
			continue;
		}
		if (typeof value === 'number') {
			if (Number.isFinite(value)) out[field.key] = value;
			continue;
		}
		if (!value?.trim()) continue;
		// Text and email are trimmed like a real form; textarea and choices stay as they are.
		const trimmed = value.trim();
		const asNumber = Number(trimmed);
		if (field.type === 'number') out[field.key] = Number.isFinite(asNumber) ? asNumber : trimmed;
		else out[field.key] = field.type === 'text' || field.type === 'email' ? trimmed : value;
	}
	return out;
}
