import type { Logger } from '@n8n/backend-common';
import { UserError } from '@n8n/errors';
import { mcpAppToolMeta, WORKFLOW_FORM_APP_URI } from '@n8n/mcp-apps/server';
import { FORM_TRIGGER_NODE_TYPE, type INode } from 'n8n-workflow';
import z from 'zod';

import type { ToolDefinition } from '../mcp.types';

/** Name of the app-only tool the form calls when the user presses Send. */
export const SUBMIT_WORKFLOW_FORM_TOOL_NAME = 'submit_workflow_form';

/** At most this many form tools per server, so a big instance doesn't flood the tool list. */
export const MAX_WORKFLOW_FORMS = 20;

export type WorkflowFormFieldType =
	| 'text'
	| 'textarea'
	| 'number'
	| 'email'
	| 'date'
	| 'select'
	| 'multiselect';

/** Form Trigger field types the form shows, and how. Radio and dropdown both pick one option. */
const FIELD_TYPES = new Map<string, WorkflowFormFieldType>([
	['text', 'text'],
	['textarea', 'textarea'],
	['number', 'number'],
	['email', 'email'],
	['date', 'date'],
	['radio', 'select'],
	['dropdown', 'select'],
	['checkbox', 'multiselect'],
]);

export type WorkflowFormField = {
	/** Tool argument name. Hosts only accept `[a-zA-Z0-9_.-]{1,64}`, so labels are turned into slugs. */
	key: string;
	/** Name the Form Trigger outputs the value under. */
	name: string;
	label: string;
	type: WorkflowFormFieldType;
	required: boolean;
	options?: string[];
	placeholder?: string;
	defaultValue?: string | string[];
	minSelections?: number;
	maxSelections?: number;
};

export type WorkflowForm = {
	workflowId: string;
	workflowName: string;
	triggerName: string;
	toolName: string;
	title: string;
	description: string;
	fields: WorkflowFormField[];
	/** Hidden fields: always sent with their set value, never shown. */
	hiddenValues: Record<string, string>;
	/** Optional fields the form can't show (file, password). A real form sends them as `null`. */
	unshownNames: string[];
};

type RawField = {
	fieldType?: string;
	fieldLabel?: string;
	fieldName?: string;
	requiredField?: boolean;
	placeholder?: string;
	defaultValue?: string;
	fieldValue?: string;
	multiselect?: boolean;
	fieldOptions?: { values?: Array<{ option?: unknown }> };
	limitSelection?: 'exact' | 'range' | 'unlimited';
	numberOfSelections?: number;
	minSelections?: number;
	maxSelections?: number;
};

/** Field types the form can't show. A form with one of them required is not offered. */
const UNSHOWN_TYPES = new Set(['file', 'password']);

function toSlug(text: string, fallback: string, maxLength: number): string {
	const slug = text
		.normalize('NFKD')
		.replace(/[^\w\s-]/g, '')
		.trim()
		.replace(/[\s-]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.slice(0, maxLength);
	return slug || fallback;
}

/** Same rule as the Form Trigger: from version 2.4 the field name wins, before that the label. */
function outputName(field: RawField, nodeVersion: number): string {
	if (nodeVersion >= 2.4 && field.fieldName) return field.fieldName;
	return field.fieldLabel ?? field.fieldName ?? '';
}

function fieldType(raw: RawField): WorkflowFormFieldType | undefined {
	// A field without a type is a text field; a legacy multiple-choice dropdown picks several.
	if (raw.fieldType === 'dropdown' && raw.multiselect) return 'multiselect';
	return FIELD_TYPES.get(raw.fieldType ?? 'text');
}

function selectionLimits(raw: RawField) {
	if (raw.fieldType !== 'checkbox') return {};
	if (raw.limitSelection === 'exact') {
		return {
			minSelections: raw.numberOfSelections ?? 1,
			maxSelections: raw.numberOfSelections ?? 1,
		};
	}
	if (raw.limitSelection === 'range') {
		return { minSelections: raw.minSelections ?? 0, maxSelections: raw.maxSelections ?? 1 };
	}
	return {};
}

function defaultValue(raw: RawField, type: WorkflowFormFieldType, options: string[]) {
	const value = raw.defaultValue?.trim();
	if (!value) return undefined;
	if (type === 'multiselect') {
		const picked = value.split(',').map((option) => option.trim());
		return picked.filter((option) => options.includes(option));
	}
	if (type === 'select') return options.includes(value) ? value : undefined;
	// Date defaults are stored as a date-time; the form wants YYYY-MM-DD.
	return type === 'date' ? value.slice(0, 10) : value;
}

/** Reads the Form Trigger fields, or `undefined` when the form can't work in a chat. */
function readFields(trigger: INode) {
	const rawFields =
		(trigger.parameters as { formFields?: { values?: RawField[] } }).formFields?.values ?? [];
	const usedKeys = new Set<string>();
	const fields: WorkflowFormField[] = [];
	const hiddenValues: Record<string, string> = {};
	const unshownNames: string[] = [];

	for (const raw of rawFields) {
		const name = outputName(raw, trigger.typeVersion);
		if (raw.fieldType === 'html' || !name) continue;

		if (raw.fieldType === 'hiddenField') {
			hiddenValues[name] = raw.fieldValue ?? '';
			continue;
		}
		if (UNSHOWN_TYPES.has(raw.fieldType ?? '')) {
			if (raw.requiredField) return undefined;
			unshownNames.push(name);
			continue;
		}

		const type = fieldType(raw);
		const label = (raw.fieldLabel ?? raw.fieldName ?? '').trim();
		if (!type || !label) continue;

		const options = (raw.fieldOptions?.values ?? [])
			.map(({ option }) => option)
			.filter((option): option is string => typeof option === 'string' && option !== '');
		const hasOptions = type === 'select' || type === 'multiselect';
		if (hasOptions && options.length === 0) continue;

		// Keys stay unique and within the 64-character limit: `name`, `name_2`, `name_3`...
		const base = toSlug(label, 'field', 48).toLowerCase();
		let key = base;
		for (let n = 2; usedKeys.has(key); n++) key = `${base}_${n}`;
		usedKeys.add(key);

		const initial = defaultValue(raw, type, options);
		fields.push({
			key,
			name,
			label,
			type,
			required: raw.requiredField === true,
			...(hasOptions && { options }),
			...(raw.placeholder && { placeholder: raw.placeholder }),
			...(initial !== undefined && { defaultValue: initial }),
			...selectionLimits(raw),
		});
	}

	return { fields, hiddenValues, unshownNames };
}

/**
 * The standard form for a workflow whose published version starts with a Form Trigger.
 * Pass the nodes of the version that production runs execute, so form and run agree.
 */
export function workflowFormFor(
	workflow: { id: string; name: string },
	nodes: INode[] | undefined,
): WorkflowForm | undefined {
	const trigger = nodes?.find((node) => node.type === FORM_TRIGGER_NODE_TYPE && !node.disabled);
	if (!trigger) return undefined;

	const read = readFields(trigger);
	if (!read || read.fields.length === 0) return undefined;

	const { formTitle, formDescription } = trigger.parameters as {
		formTitle?: unknown;
		formDescription?: unknown;
	};
	const title = (typeof formTitle === 'string' && formTitle.trim()) || workflow.name;
	const description =
		(typeof formDescription === 'string' && formDescription.trim()) ||
		`Runs the n8n workflow "${workflow.name}".`;

	return {
		workflowId: workflow.id,
		workflowName: workflow.name,
		triggerName: trigger.name,
		toolName: `Open_${toSlug(title, 'workflow', 40)}_form`,
		title,
		description,
		...read,
	};
}

function fieldSchema(field: WorkflowFormField): z.ZodTypeAny {
	const options = (field.options ?? ['']) as [string, ...string[]];
	const hint = field.type === 'date' ? ' (YYYY-MM-DD)' : '';
	const schema =
		field.type === 'number'
			? z.number()
			: field.type === 'select'
				? z.enum(options)
				: field.type === 'multiselect'
					? z.array(z.enum(options))
					: z.string();
	return schema.optional().describe(`${field.label}${hint}`);
}

/**
 * Opens the form in the chat. Read-only: it only shows the form, pre-filled with
 * whatever the model already knows. The workflow runs when the user presses Send.
 */
export function createOpenWorkflowFormTool(form: WorkflowForm): ToolDefinition<z.ZodRawShape> {
	const inputSchema = Object.fromEntries(
		form.fields.map((field) => [field.key, fieldSchema(field)]),
	);

	return {
		name: form.toolName,
		config: {
			description:
				`${form.description} Shows the "${form.title}" form of the n8n workflow "${form.workflowName}" to the user. ` +
				'Pass any values you already know so the form is pre-filled. Opening it runs nothing; ' +
				'the workflow runs only when the user presses Send in the form.',
			inputSchema,
			annotations: {
				title: `Open the ${form.title} form`,
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			_meta: mcpAppToolMeta(WORKFLOW_FORM_APP_URI),
		},
		handler: async (args: Record<string, unknown>) => ({
			content: [
				{
					type: 'text',
					text: `The "${form.title}" form is now shown to the user. Tell them in one short sentence to check it and press Send. Do not run the workflow yourself.`,
				},
			],
			structuredContent: {
				workflowId: form.workflowId,
				submitTool: SUBMIT_WORKFLOW_FORM_TOOL_NAME,
				title: form.title,
				description: form.description,
				fields: form.fields.map(({ name: _name, defaultValue: _default, ...field }) => field),
				// The model's values win over the field defaults.
				values: { ...defaultValues(form), ...(args ?? {}) },
			},
		}),
	};
}

function defaultValues(form: WorkflowForm): Record<string, unknown> {
	return Object.fromEntries(
		form.fields
			.filter((field) => field.defaultValue !== undefined)
			.map((field) => [field.key, field.defaultValue]),
	);
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** `YYYY-MM-DD` that is a real day, so `2026-02-31` is refused. */
function isCalendarDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const date = new Date(`${value}T00:00:00Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const isEmpty = (value: unknown) =>
	value === undefined ||
	value === null ||
	(typeof value === 'string' && value.trim() === '') ||
	(Array.isArray(value) && value.length === 0);

/** One field's value as a real form submission outputs it, or an error for the user. */
function toOutputValue(
	field: WorkflowFormField,
	value: unknown,
): { value: unknown } | { error: string } {
	const invalid = { error: `"${field.label}" has an invalid value.` };
	switch (field.type) {
		case 'number': {
			const parsed = typeof value === 'number' ? value : Number(String(value).trim());
			return Number.isFinite(parsed) ? { value: parsed } : invalid;
		}
		case 'select':
			return typeof value === 'string' && field.options?.includes(value) ? { value } : invalid;
		case 'multiselect': {
			if (!Array.isArray(value) || !value.every((v) => field.options?.includes(String(v)))) {
				return invalid;
			}
			const { minSelections = 0, maxSelections = Infinity } = field;
			if (value.length < minSelections || value.length > maxSelections) {
				return {
					error:
						minSelections === maxSelections
							? `Pick exactly ${minSelections} for "${field.label}".`
							: `Pick between ${minSelections} and ${maxSelections} for "${field.label}".`,
				};
			}
			return { value: value.map(String) };
		}
		case 'date':
			return isCalendarDate(String(value)) ? { value: String(value) } : invalid;
		case 'email': {
			const email = String(value).trim();
			return EMAIL_PATTERN.test(email) ? { value: email } : invalid;
		}
		case 'text':
			return { value: String(value).trim() };
		default:
			return { value: String(value) };
	}
}

/**
 * Turns the values the form sent into the item a real form submission produces:
 * every field under its output name, `null` when left empty, hidden fields with
 * their set value. Checks the values again, since the form runs in the chat app.
 */
export function toFormData(
	form: WorkflowForm,
	values: Record<string, unknown>,
): { formData: Record<string, unknown> } | { error: string } {
	const formData: Record<string, unknown> = {};
	for (const name of form.unshownNames) formData[name] = null;

	for (const field of form.fields) {
		const value = values[field.key];
		if (isEmpty(value)) {
			if (field.required) return { error: `Fill in "${field.label}".` };
			formData[field.name] = null;
			continue;
		}
		const output = toOutputValue(field, value);
		if ('error' in output) return output;
		formData[field.name] = output.value;
	}

	return { formData: { ...formData, ...form.hiddenValues } };
}

export type RunWorkflowForm = (
	form: WorkflowForm,
	formData: Record<string, unknown>,
) => Promise<{ status: string; error?: string }>;

/**
 * Called by the form app (hidden from the model) when the user presses Send.
 * Looks the workflow up again for this user, so a form opened earlier can't
 * run a workflow the user lost access to or that no longer has the form.
 */
export function createSubmitWorkflowFormTool(
	findForm: (workflowId: string) => Promise<WorkflowForm | undefined>,
	run: RunWorkflowForm,
	logger: Pick<Logger, 'warn'>,
): ToolDefinition<{ workflowId: z.ZodString; values: z.ZodRecord<z.ZodString, z.ZodUnknown> }> {
	return {
		name: SUBMIT_WORKFLOW_FORM_TOOL_NAME,
		config: {
			description:
				'Submits a workflow form. Only the form app calls this, after the user presses Send.',
			inputSchema: {
				workflowId: z.string().describe('ID of the workflow the form belongs to'),
				values: z.record(z.string(), z.unknown()).describe('Form values by field key'),
			},
			annotations: {
				title: 'Submit workflow form',
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: true,
			},
			_meta: { ui: { visibility: ['app'] } },
		},
		handler: async ({ workflowId, values }) => {
			try {
				const form = await findForm(workflowId);
				if (!form) {
					return {
						isError: true,
						content: [{ type: 'text', text: 'This form is no longer available.' }],
					};
				}
				const converted = toFormData(form, values);
				if ('error' in converted) {
					return { isError: true, content: [{ type: 'text', text: converted.error }] };
				}
				const result = await run(form, converted.formData);
				if (result.error) {
					return { isError: true, content: [{ type: 'text', text: result.error }] };
				}
				return { content: [{ type: 'text', text: `The workflow ran (${result.status}).` }] };
			} catch (error) {
				// Access errors are written for users; anything else stays in the logs.
				if (error instanceof UserError) {
					return { isError: true, content: [{ type: 'text', text: error.message }] };
				}
				logger.warn('Could not submit a workflow form over MCP', { workflowId, error });
				return {
					isError: true,
					content: [{ type: 'text', text: 'Something went wrong. The form was not sent.' }],
				};
			}
		},
	};
}
