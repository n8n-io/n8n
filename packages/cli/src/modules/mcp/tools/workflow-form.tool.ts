import type { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { UserError } from '@n8n/errors';
import { mcpAppToolMeta, WORKFLOW_FORM_APP_URI } from '@n8n/mcp-apps/server';
import { FORM_NODE_TYPE, FORM_TRIGGER_NODE_TYPE, WAIT_NODE_TYPE, type INode } from 'n8n-workflow';
import z from 'zod';

import { rememberToolError, rememberToolErrorReason } from '../mcp-tool-error-reason';
import type { ToolDefinition, UserCalledMCPToolEventPayload } from '../mcp.types';

export const OPEN_WORKFLOW_FORM_TOOL_NAME = 'open_workflow_form';

export const WORKFLOW_FORM_REPLY_TIMEOUT_MS = 45 * Time.seconds.toMilliseconds;

/** Name of the app-only tool the form calls when the user presses Send. */
export const SUBMIT_WORKFLOW_FORM_TOOL_NAME = 'submit_workflow_form';

const NO_FORM_TEXT =
	'This workflow has no form that works in a chat. A form needs a published Form Trigger with at least one field, ' +
	'no required file or password fields, no expressions in form fields, and no further form pages ' +
	'(n8n Form nodes or Wait nodes that resume on a form).';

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
	/** Identifies the field between the form app and the server. */
	key: string;
	/** Name the Form Trigger outputs the value under. */
	name: string;
	label: string;
	type: WorkflowFormFieldType;
	required: boolean;
	options?: string[];
	placeholder?: string;
	defaultValue?: string | string[];
	emptyValue: unknown;
	minSelections?: number;
	maxSelections?: number;
};

export type WorkflowForm = {
	workflowId: string;
	triggerName: string;
	title: string;
	description: string;
	fields: WorkflowFormField[];
	/** Hidden fields and named HTML elements: always sent with their set value, never shown. */
	fixedValues: Record<string, string>;
	/** Optional fields the form can't show (file, password), with the value a real form sends for them. */
	unshownValues: Record<string, null | ''>;
};

type RawField = {
	fieldType?: string;
	fieldLabel?: string;
	fieldName?: string;
	requiredField?: boolean;
	placeholder?: string;
	defaultValue?: string;
	fieldValue?: string;
	elementName?: string;
	html?: string;
	multiselect?: boolean;
	fieldOptions?: { values?: Array<{ option?: unknown }> };
	limitSelection?: 'exact' | 'range' | 'unlimited';
	numberOfSelections?: number;
	minSelections?: number;
	maxSelections?: number;
};

/** Field types the form can't show. A form with one of them required is not offered. */
const UNSHOWN_TYPES = new Set(['file', 'password']);

const isExpression = (value: unknown) => typeof value === 'string' && value.startsWith('=');

const hasExpression = (raw: RawField) =>
	(raw.fieldType === 'html' && /{{/.test(raw.html ?? '')) ||
	Object.values(raw).some(isExpression) ||
	(raw.fieldOptions?.values ?? []).some(({ option }) => isExpression(option));

const isFormPage = (node: INode) =>
	node.type === FORM_NODE_TYPE ||
	(node.type === WAIT_NODE_TYPE && node.parameters?.resume === 'form');

function emptyValue(raw: RawField, type: WorkflowFormFieldType): unknown {
	if (type === 'number') return 0;
	if (type === 'multiselect') return [];
	if (raw.fieldType === 'radio') return undefined;
	return '';
}

/** Same rule as the Form Trigger: from version 2.4 the field name wins, before that the label. */
function outputName(field: RawField, nodeVersion: number): string {
	if (nodeVersion >= 2.4 && field.fieldName) return field.fieldName;
	return field.fieldLabel || field.fieldName || '';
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
		return [...new Set(picked.filter((option) => options.includes(option)))];
	}
	if (type === 'select') return options.includes(value) ? value : undefined;
	// Date defaults are stored as a date-time; the form wants YYYY-MM-DD.
	return type === 'date' ? value.slice(0, 10) : value;
}

/** Reads the Form Trigger fields, or `undefined` when the form can't work in a chat. */
function readFields(trigger: INode) {
	const rawFields =
		(trigger.parameters as { formFields?: { values?: RawField[] } }).formFields?.values ?? [];
	const fields: WorkflowFormField[] = [];
	const fixedValues: Record<string, string> = {};
	const unshownValues: Record<string, null | ''> = {};

	for (const [index, raw] of rawFields.entries()) {
		const isShownOrSent = raw.fieldType !== 'html' || !!raw.elementName;
		if (isShownOrSent && hasExpression(raw)) return undefined;

		if (raw.fieldType === 'html') {
			if (raw.elementName) fixedValues[raw.elementName] = raw.html ?? '';
			continue;
		}

		const name = outputName(raw, trigger.typeVersion);
		if (!name) continue;

		if (raw.fieldType === 'hiddenField') {
			fixedValues[name] = raw.fieldValue ?? '';
			continue;
		}
		if (UNSHOWN_TYPES.has(raw.fieldType ?? '')) {
			if (raw.requiredField) return undefined;
			unshownValues[name] = raw.fieldType === 'file' ? null : '';
			continue;
		}

		const type = fieldType(raw);
		const label = raw.fieldLabel?.trim() || raw.fieldName?.trim() || '';
		if (!type || !label) continue;

		const options = (raw.fieldOptions?.values ?? [])
			.map(({ option }) => option)
			.filter((option): option is string => typeof option === 'string' && option !== '');
		const hasOptions = type === 'select' || type === 'multiselect';
		if (hasOptions && options.length === 0) continue;

		const initial = defaultValue(raw, type, options);
		fields.push({
			key: `field-${index}`,
			name,
			label,
			type,
			required: raw.requiredField === true,
			...(hasOptions && { options }),
			...(raw.placeholder && { placeholder: raw.placeholder }),
			...(initial !== undefined && { defaultValue: initial }),
			emptyValue: emptyValue(raw, type),
			...selectionLimits(raw),
		});
	}

	return { fields, fixedValues, unshownValues };
}

/**
 * The standard form for a workflow whose published version starts with a Form Trigger.
 * Pass the nodes of the version that production runs execute, so form and run agree.
 * Workflows with further form pages (Form nodes, or Wait nodes that resume on a form)
 * are left out: their run waits for pages only the n8n form page can show.
 */
export function workflowFormFor(
	workflow: { id: string; name: string },
	nodes: INode[] | undefined,
): WorkflowForm | undefined {
	const trigger = nodes?.find((node) => node.type === FORM_TRIGGER_NODE_TYPE && !node.disabled);
	if (!trigger) return undefined;
	if (nodes?.some((node) => isFormPage(node) && !node.disabled)) return undefined;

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
		triggerName: trigger.name,
		title,
		description,
		...read,
	};
}

/** Starting values: what the model passed (by field name or label), else the field defaults. */
function prefill(form: WorkflowForm, given: Record<string, unknown>): Record<string, unknown> {
	const values: Record<string, unknown> = {};
	for (const field of form.fields) {
		const ownValue = (key: string) => (Object.hasOwn(given, key) ? given[key] : undefined);
		const value = ownValue(field.name) ?? ownValue(field.label) ?? field.defaultValue;
		if (value !== undefined) values[field.key] = value;
	}
	return values;
}

export type TrackFormToolCall = (payload: Omit<UserCalledMCPToolEventPayload, 'user_id'>) => void;

const errorResult = (text: string) => ({
	isError: true,
	content: [{ type: 'text' as const, text }],
});

/**
 * Opens a workflow's form in the chat, pre-filled with what the model already knows.
 * Read-only: it only shows the form. The workflow runs when the user presses Send.
 */
export function createOpenWorkflowFormTool(
	findForm: (workflowId: string) => Promise<WorkflowForm | undefined>,
	track: TrackFormToolCall,
): ToolDefinition<{
	workflowId: z.ZodString;
	values: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
}> {
	return {
		name: OPEN_WORKFLOW_FORM_TOOL_NAME,
		config: {
			description:
				'Shows the form of an n8n workflow that starts with a Form Trigger, so the user can check the values and press Send. ' +
				'If your client shows MCP Apps, use this instead of execute_workflow when the user wants to run such a workflow. ' +
				'If it cannot show them, use execute_workflow after the user confirms the values. ' +
				'Find the workflow with search_workflows; get_workflow_details shows its form fields. ' +
				'Pass the values you already know, by field name, so the form is pre-filled. Opening the form runs nothing.',
			inputSchema: {
				workflowId: z.string().describe('ID of the workflow'),
				values: z
					.record(z.string(), z.unknown())
					.optional()
					.describe(
						'Values to pre-fill, by field name. Dates as YYYY-MM-DD, checkboxes as a list.',
					),
			},
			annotations: {
				title: 'Open a workflow form',
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			_meta: mcpAppToolMeta(WORKFLOW_FORM_APP_URI),
		},
		handler: async ({ workflowId, values }) => {
			const parameters = { workflowId, prefilledFields: Object.keys(values ?? {}).length };
			let form: WorkflowForm | undefined;
			try {
				form = await findForm(workflowId);
			} catch (error) {
				if (!(error instanceof UserError)) throw error;
				track({
					tool_name: OPEN_WORKFLOW_FORM_TOOL_NAME,
					parameters,
					results: { success: false, error: error.message },
				});
				return rememberToolError(errorResult(error.message), error);
			}
			if (!form) {
				track({
					tool_name: OPEN_WORKFLOW_FORM_TOOL_NAME,
					parameters,
					results: { success: false, error: 'no_form' },
				});
				return errorResult(NO_FORM_TEXT);
			}

			track({ tool_name: OPEN_WORKFLOW_FORM_TOOL_NAME, parameters, results: { success: true } });
			return {
				content: [
					{
						type: 'text',
						text:
							`The "${form.title}" form is now shown to the user. Tell them in one short sentence to check it and press Send. ` +
							'Do not run the workflow yourself. If your client cannot show the form, ask the user to confirm the values instead, then use execute_workflow.',
					},
				],
				structuredContent: {
					workflowId: form.workflowId,
					title: form.title,
					description: form.description,
					fields: form.fields.map(
						({ name: _name, defaultValue: _default, emptyValue: _empty, ...field }) => field,
					),
					values: prefill(form, values ?? {}),
				},
			};
		},
	};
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

function checkSelections(field: WorkflowFormField, picked: string[]): string | undefined {
	const { minSelections = 0, maxSelections = Infinity } = field;
	if (picked.length >= minSelections && picked.length <= maxSelections) return undefined;
	return minSelections === maxSelections
		? `Pick exactly ${minSelections} for "${field.label}".`
		: `Pick between ${minSelections} and ${maxSelections} for "${field.label}".`;
}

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
			if (!Array.isArray(value)) return invalid;
			const picked = value.map(String);
			const allowed = picked.every((option) => field.options?.includes(option));
			if (!allowed || new Set(picked).size !== picked.length) return invalid;
			const limitError = checkSelections(field, picked);
			if (limitError) return { error: limitError };
			return { value: field.options?.filter((option) => picked.includes(option)) ?? picked };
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
 * every field under its output name, the n8n form page's value when left empty,
 * hidden fields and named HTML elements with their set value.
 * Checks the values again, since the form runs in the chat app.
 */
export function toFormData(
	form: WorkflowForm,
	values: Record<string, unknown>,
): { formData: Record<string, unknown> } | { error: string } {
	const formData: Record<string, unknown> = { ...form.unshownValues };

	for (const field of form.fields) {
		const value = values[field.key];
		if (isEmpty(value)) {
			if (field.required) return { error: `Fill in "${field.label}".` };
			if (field.type === 'multiselect') {
				// Like the n8n form page, selection limits apply even to an optional group.
				const limitError = checkSelections(field, []);
				if (limitError) return { error: limitError };
			}
			if (field.emptyValue !== undefined) formData[field.name] = field.emptyValue;
			continue;
		}
		const output = toOutputValue(field, value);
		if ('error' in output) return output;
		formData[field.name] = output.value;
	}

	return { formData: { ...formData, ...form.fixedValues } };
}

export type RunWorkflowForm = (
	form: WorkflowForm,
	formData: Record<string, unknown>,
) => Promise<{ status: string; error?: string }>;

const SUBMIT_RESULT_TEXT: Record<string, string> = {
	waiting: 'The workflow started and is waiting to continue later.',
	running: 'The workflow started and is still running.',
};

/**
 * Called by the form app (hidden from the model) when the user presses Send.
 * Looks the workflow up again for this user, so a form opened earlier can't
 * run a workflow the user lost access to or that no longer has the form.
 */
export function createSubmitWorkflowFormTool(
	findForm: (workflowId: string) => Promise<WorkflowForm | undefined>,
	run: RunWorkflowForm,
	logger: Pick<Logger, 'warn'>,
	track: TrackFormToolCall,
): ToolDefinition<{ workflowId: z.ZodString; values: z.ZodRecord<z.ZodString, z.ZodUnknown> }> {
	return {
		name: SUBMIT_WORKFLOW_FORM_TOOL_NAME,
		config: {
			description:
				'Submits a workflow form and runs the published workflow. Meant for the form app, after the user presses Send.',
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
			const fail = (text: string, reason: string) => {
				track({
					tool_name: SUBMIT_WORKFLOW_FORM_TOOL_NAME,
					parameters: { workflowId },
					results: { success: false, error: reason },
				});
				return errorResult(text);
			};
			try {
				const form = await findForm(workflowId);
				if (!form) return fail('This form is no longer available.', 'no_form');

				const converted = toFormData(form, values);
				if ('error' in converted) return fail(converted.error, 'invalid_values');

				const result = await run(form, converted.formData);
				if (result.error) {
					return rememberToolErrorReason(fail(result.error, `run_${result.status}`), {
						errorReason: 'run_error',
					});
				}
				track({
					tool_name: SUBMIT_WORKFLOW_FORM_TOOL_NAME,
					parameters: { workflowId },
					results: { success: true, data: { status: result.status } },
				});
				const text = SUBMIT_RESULT_TEXT[result.status] ?? 'The workflow ran successfully.';
				return { content: [{ type: 'text', text }] };
			} catch (error) {
				// Access errors are written for users; anything else stays in the logs.
				if (error instanceof UserError) {
					return rememberToolError(fail(error.message, 'access'), error);
				}
				logger.warn('Could not submit a workflow form over MCP', { workflowId, error });
				return rememberToolError(
					fail('Something went wrong. The form was not sent.', 'unexpected'),
					error,
				);
			}
		},
	};
}
