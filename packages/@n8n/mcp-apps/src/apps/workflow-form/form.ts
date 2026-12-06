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

/** Structured content of an `Open_..._form` tool result. */
export type WorkflowFormSpec = {
	workflowId: string;
	submitTool: string;
	title: string;
	description?: string;
	fields: WorkflowFormField[];
	values?: Record<string, unknown>;
};

export type FormValues = Record<string, string | string[]>;

/** A problem to show the user, as an i18n key and its parameters. */
export type FormProblem = { key: string; params: Record<string, string | number> };

export function isWorkflowFormSpec(value: unknown): value is WorkflowFormSpec {
	if (typeof value !== 'object' || value === null) return false;
	const spec = value as Partial<WorkflowFormSpec>;
	return (
		typeof spec.workflowId === 'string' &&
		typeof spec.submitTool === 'string' &&
		typeof spec.title === 'string' &&
		Array.isArray(spec.fields)
	);
}

/** Starting values from what the server pre-filled; anything that doesn't fit the field is dropped. */
export function initialValues(spec: WorkflowFormSpec): FormValues {
	const values: FormValues = {};
	for (const field of spec.fields) {
		const given = spec.values?.[field.key];
		if (field.type === 'multiselect') {
			const picked = Array.isArray(given) ? given.map(String) : [];
			values[field.key] = picked.filter((option) => field.options?.includes(option));
		} else if (typeof given === 'string' || typeof given === 'number') {
			const text = String(given);
			values[field.key] = field.type === 'select' && !field.options?.includes(text) ? '' : text;
		} else {
			values[field.key] = '';
		}
	}
	return values;
}

/** The first thing stopping the form from being sent, if any. */
export function findProblem(
	fields: WorkflowFormField[],
	values: FormValues,
): FormProblem | undefined {
	for (const field of fields) {
		const value = values[field.key];
		const count = Array.isArray(value) ? value.length : value?.trim() ? 1 : 0;
		if (field.required && count === 0) {
			return { key: 'workflowForm.required', params: { field: field.label } };
		}
		if (field.type !== 'multiselect' || (count === 0 && !field.required)) continue;

		const { minSelections = 0, maxSelections = Infinity } = field;
		if (count < minSelections || count > maxSelections) {
			return minSelections === maxSelections
				? { key: 'workflowForm.pickExactly', params: { field: field.label, count: minSelections } }
				: {
						key: 'workflowForm.pickBetween',
						params: { field: field.label, min: minSelections, max: maxSelections },
					};
		}
	}
	return undefined;
}

/** Drops empty fields and turns number fields into numbers. */
export function toSubmitValues(
	fields: WorkflowFormField[],
	values: FormValues,
): Record<string, string | number | string[]> {
	const out: Record<string, string | number | string[]> = {};
	for (const field of fields) {
		const value = values[field.key];
		if (Array.isArray(value)) {
			if (value.length > 0) out[field.key] = value;
			continue;
		}
		const raw = value?.trim();
		if (!raw) continue;
		const asNumber = Number(raw);
		out[field.key] = field.type === 'number' && Number.isFinite(asNumber) ? asNumber : raw;
	}
	return out;
}
