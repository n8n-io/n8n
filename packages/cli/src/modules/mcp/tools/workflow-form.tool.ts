import type { User, WorkflowRepository } from '@n8n/db';
import { mcpAppToolMeta, WORKFLOW_FORM_APP_URI } from '@n8n/mcp-apps/server';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { In, IsNull, Not } from '@n8n/typeorm';
import { FORM_TRIGGER_NODE_TYPE, type INode, type IWorkflowBase } from 'n8n-workflow';
import z from 'zod';

import type { ToolDefinition } from '../mcp.types';

/** Name of the app-only tool the form calls when the user presses Send. */
export const SUBMIT_WORKFLOW_FORM_TOOL_NAME = 'submit_workflow_form';

/** At most this many form tools per server, so a big instance doesn't flood the tool list. */
export const MAX_WORKFLOW_FORMS = 20;
const MAX_CANDIDATES = 200;
const ID_CHUNK = 500;

export type WorkflowFormFieldType =
	| 'text'
	| 'textarea'
	| 'number'
	| 'email'
	| 'date'
	| 'select'
	| 'multiselect';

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

type WorkflowWithVersion = Pick<IWorkflowBase, 'id' | 'name' | 'nodes'> & {
	activeVersion?: { nodes: INode[] } | null;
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
	// A field without a type is a text field, as in the Form Trigger.
	const type = raw.fieldType ?? 'text';
	switch (type) {
		case 'text':
		case 'textarea':
		case 'number':
		case 'email':
		case 'date':
			return type;
		case 'radio':
			return 'select';
		case 'dropdown':
			return raw.multiselect ? 'multiselect' : 'select';
		case 'checkbox':
			return 'multiselect';
		default:
			return undefined;
	}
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

		let key = toSlug(label, 'field', 48).toLowerCase();
		while (usedKeys.has(key)) key += '_2';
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

/** The standard form for a published workflow that starts with a Form Trigger, if it has one. */
export function workflowFormFor(workflow: WorkflowWithVersion): WorkflowForm | undefined {
	// Only the published version runs in production, so the form follows it.
	const nodes = workflow.activeVersion?.nodes;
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

/** Published, MCP-available workflows this user can run that start with a Form Trigger. */
export async function findWorkflowForms(
	user: User,
	deps: {
		workflowRepository: Pick<WorkflowRepository, 'find'>;
		workflowFinderService: {
			findAllWorkflowIdsForUser(user: User, scopes: ['workflow:execute']): Promise<string[]>;
			findWorkflowsByIdsForUser(
				ids: string[],
				user: User,
				scopes: ['workflow:execute'],
				options: { includeActiveVersion: true },
			): Promise<WorkflowWithVersion[]>;
		};
	},
): Promise<WorkflowForm[]> {
	const accessibleIds = await deps.workflowFinderService.findAllWorkflowIdsForUser(user, [
		'workflow:execute',
	]);

	const candidates: Array<{ id: string; updatedAt: Date }> = [];
	for (let i = 0; i < accessibleIds.length; i += ID_CHUNK) {
		const rows = await deps.workflowRepository.find({
			select: ['id', 'settings', 'updatedAt'],
			where: {
				id: In(accessibleIds.slice(i, i + ID_CHUNK)),
				activeVersionId: Not(IsNull()),
				isArchived: false,
			},
		});
		for (const row of rows) {
			if (row.settings?.availableInMCP === true) candidates.push(row);
		}
	}
	candidates.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());

	const workflows = await deps.workflowFinderService.findWorkflowsByIdsForUser(
		candidates.slice(0, MAX_CANDIDATES).map(({ id }) => id),
		user,
		['workflow:execute'],
		{ includeActiveVersion: true },
	);

	const forms: WorkflowForm[] = [];
	const usedNames = new Set<string>();
	for (const workflow of workflows) {
		const form = workflowFormFor(workflow);
		if (!form || usedNames.has(form.toolName)) continue;
		usedNames.add(form.toolName);
		forms.push(form);
		if (forms.length === MAX_WORKFLOW_FORMS) break;
	}
	return forms;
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
			return /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? { value: String(value) } : invalid;
		case 'text':
		case 'email':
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
				return { isError: true, content: [{ type: 'text', text: ensureError(error).message }] };
			}
		},
	};
}
