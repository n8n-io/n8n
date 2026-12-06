import { WORKFLOW_FORM_APP_URI } from '@n8n/mcp-apps/server';
import {
	FORM_TRIGGER_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPE,
	type INode,
	type INodeParameters,
} from 'n8n-workflow';

import {
	createOpenWorkflowFormTool,
	createSubmitWorkflowFormTool,
	SUBMIT_WORKFLOW_FORM_TOOL_NAME,
	toFormData,
	workflowFormFor,
	type WorkflowForm,
} from '../tools/workflow-form.tool';
import { WorkflowAccessError } from '../mcp.errors';

const formTrigger = (parameters: INodeParameters, typeVersion = 2.5): INode => ({
	id: 'trigger',
	name: 'Form',
	type: FORM_TRIGGER_NODE_TYPE,
	typeVersion,
	position: [0, 0],
	parameters,
});

const options = (...values: string[]) => ({ values: values.map((option) => ({ option })) });

/** One field of every type the Form Trigger offers. */
const allFieldTypes = [
	{
		fieldLabel: 'Item',
		fieldType: 'text',
		requiredField: true,
		placeholder: 'e.g. monitor',
		defaultValue: 'Monitor',
	},
	{ fieldLabel: 'Notes', fieldType: 'textarea' },
	{ fieldLabel: 'Price (EUR)', fieldName: 'price', fieldType: 'number', requiredField: true },
	{ fieldLabel: 'Email', fieldType: 'email' },
	{ fieldLabel: 'Needed by', fieldType: 'date', defaultValue: '2026-12-04T00:00:00.000Z' },
	{
		fieldLabel: 'Type',
		fieldType: 'dropdown',
		fieldOptions: options('Laptop', 'Monitor'),
		defaultValue: 'Monitor',
	},
	{ fieldLabel: 'Urgency', fieldType: 'radio', fieldOptions: options('Low', 'High') },
	{
		fieldLabel: 'Extras',
		fieldType: 'checkbox',
		fieldOptions: options('Bag', 'Mouse', 'Stand'),
		limitSelection: 'range',
		minSelections: 1,
		maxSelections: 2,
		defaultValue: 'Mouse, Cable',
	},
	{ fieldLabel: 'Receipt', fieldType: 'file' },
	{ fieldLabel: 'Code', fieldType: 'password' },
	{ fieldLabel: 'Source', fieldName: 'source', fieldType: 'hiddenField', fieldValue: 'chat' },
	{ fieldType: 'html', html: '<p>Thanks</p>', elementName: 'note' },
];

const equipmentTrigger = formTrigger({
	formTitle: 'Order work equipment',
	formDescription: 'Ask for a laptop or a screen.',
	formFields: { values: allFieldTypes },
});

const formOf = (nodes: INode[] | undefined, name = 'Workflow wf-1') =>
	workflowFormFor({ id: 'wf-1', name }, nodes);

const equipmentForm = formOf([equipmentTrigger]) as WorkflowForm;
const logger = { warn: vi.fn() };

describe('workflowFormFor', () => {
	it('maps every Form Trigger field type', () => {
		expect(equipmentForm).toMatchObject({
			workflowId: 'wf-1',
			triggerName: 'Form',
			toolName: 'Open_Order_work_equipment_form',
			title: 'Order work equipment',
			description: 'Ask for a laptop or a screen.',
			hiddenValues: { source: 'chat' },
			unshownNames: ['Receipt', 'Code'],
		});
		expect(equipmentForm.fields).toEqual([
			{
				key: 'item',
				name: 'Item',
				label: 'Item',
				type: 'text',
				required: true,
				placeholder: 'e.g. monitor',
				defaultValue: 'Monitor',
			},
			{ key: 'notes', name: 'Notes', label: 'Notes', type: 'textarea', required: false },
			{ key: 'price_eur', name: 'price', label: 'Price (EUR)', type: 'number', required: true },
			{ key: 'email', name: 'Email', label: 'Email', type: 'email', required: false },
			{
				key: 'needed_by',
				name: 'Needed by',
				label: 'Needed by',
				type: 'date',
				required: false,
				defaultValue: '2026-12-04',
			},
			{
				key: 'type',
				name: 'Type',
				label: 'Type',
				type: 'select',
				required: false,
				options: ['Laptop', 'Monitor'],
				defaultValue: 'Monitor',
			},
			{
				key: 'urgency',
				name: 'Urgency',
				label: 'Urgency',
				type: 'select',
				required: false,
				options: ['Low', 'High'],
			},
			{
				key: 'extras',
				name: 'Extras',
				label: 'Extras',
				type: 'multiselect',
				required: false,
				options: ['Bag', 'Mouse', 'Stand'],
				defaultValue: ['Mouse'],
				minSelections: 1,
				maxSelections: 2,
			},
		]);
	});

	it('uses the field label as output name before node version 2.4', () => {
		const old = formTrigger(
			{
				formFields: {
					values: [{ fieldLabel: 'Price', fieldName: 'price', fieldType: 'number' }],
				},
			},
			2.3,
		);
		expect(formOf([old])?.fields[0].name).toBe('Price');
	});

	it('treats a legacy multiple-choice dropdown as a multi-select', () => {
		const legacy = formTrigger(
			{
				formFields: {
					values: [
						{
							fieldLabel: 'Days',
							fieldType: 'dropdown',
							multiselect: true,
							fieldOptions: options('Mon', 'Tue'),
						},
					],
				},
			},
			2.2,
		);
		expect(formOf([legacy])?.fields[0].type).toBe('multiselect');
	});

	it('turns an exact checkbox limit into the same min and max', () => {
		const exact = formTrigger({
			formFields: {
				values: [
					{
						fieldLabel: 'Pick two',
						fieldType: 'checkbox',
						fieldOptions: options('A', 'B', 'C'),
						limitSelection: 'exact',
						numberOfSelections: 2,
					},
				],
			},
		});
		expect(formOf([exact])?.fields[0]).toMatchObject({
			minSelections: 2,
			maxSelections: 2,
		});
	});

	it.each(['file', 'password'])('is not offered when a %s field is required', (fieldType) => {
		const trigger = formTrigger({
			formFields: {
				values: [
					{ fieldLabel: 'Name', fieldType: 'text' },
					{ fieldLabel: 'Secret', fieldType, requiredField: true },
				],
			},
		});
		expect(formOf([trigger])).toBeUndefined();
	});

	it('returns nothing without a published version', () => {
		expect(formOf(undefined)).toBeUndefined();
	});

	it('skips workflows without an enabled Form Trigger', () => {
		const manual = { ...equipmentTrigger, type: MANUAL_TRIGGER_NODE_TYPE };
		const disabled = { ...equipmentTrigger, disabled: true };
		expect(formOf([manual])).toBeUndefined();
		expect(formOf([disabled])).toBeUndefined();
	});

	it('skips forms with no field to show, and choice fields with no options', () => {
		const nothingToShow = formTrigger({
			formFields: {
				values: [
					{ fieldLabel: 'Upload', fieldType: 'file' },
					{ fieldLabel: 'Pick', fieldType: 'dropdown', fieldOptions: { values: [] } },
				],
			},
		});
		expect(formOf([nothingToShow])).toBeUndefined();
	});

	it('falls back to the workflow name and keeps field keys unique', () => {
		const trigger = formTrigger({
			formFields: {
				values: [
					{ fieldLabel: 'Name', fieldType: 'text' },
					{ fieldLabel: 'Name!', fieldType: 'text' },
				],
			},
		});
		const form = formOf([trigger], 'Sign up');

		expect(form?.title).toBe('Sign up');
		expect(form?.toolName).toBe('Open_Sign_up_form');
		expect(form?.fields.map((field) => field.key)).toEqual(['name', 'name_2']);
	});

	it('keeps keys of long duplicate labels unique and within 64 characters', () => {
		const label = 'A very long question that people answer in the form '.repeat(3);
		const trigger = formTrigger({
			formFields: { values: Array.from({ length: 12 }, () => ({ fieldLabel: label })) },
		});
		const keys = formOf([trigger])?.fields.map((field) => field.key) ?? [];

		expect(new Set(keys).size).toBe(12);
		expect(keys.every((key) => /^[a-zA-Z0-9_.-]{1,64}$/.test(key))).toBe(true);
	});
});

describe('toFormData', () => {
	const allValues = {
		item: ' Monitor ',
		notes: 'Old one broke',
		price_eur: '300',
		email: 'me@example.com',
		needed_by: '2026-12-04',
		type: 'Monitor',
		urgency: 'High',
		extras: ['Bag', 'Mouse'],
	};

	it('outputs every field the way a real form submission does', () => {
		expect(toFormData(equipmentForm, allValues)).toEqual({
			formData: {
				Item: 'Monitor',
				Notes: 'Old one broke',
				price: 300,
				Email: 'me@example.com',
				'Needed by': '2026-12-04',
				Type: 'Monitor',
				Urgency: 'High',
				Extras: ['Bag', 'Mouse'],
				Receipt: null,
				Code: null,
				source: 'chat',
			},
		});
	});

	it('sends empty optional fields as null', () => {
		const result = toFormData(equipmentForm, { item: 'Monitor', price_eur: 300, extras: [] });
		expect(result).toMatchObject({
			formData: { Item: 'Monitor', price: 300, Notes: null, Type: null, Extras: null },
		});
	});

	it.each([
		[{ item: '' }, 'Fill in "Item".'],
		[{ price_eur: 'lots' }, '"Price (EUR)" has an invalid value.'],
		[{ type: 'Tablet' }, '"Type" has an invalid value.'],
		[{ extras: ['Cable'] }, '"Extras" has an invalid value.'],
		[{ extras: ['Bag', 'Mouse', 'Stand'] }, 'Pick between 1 and 2 for "Extras".'],
		[{ needed_by: '4 December' }, '"Needed by" has an invalid value.'],
		[{ needed_by: '2026-02-31' }, '"Needed by" has an invalid value.'],
		[{ email: 'not-an-email' }, '"Email" has an invalid value.'],
	])('rejects %p', (change, error) => {
		expect(toFormData(equipmentForm, { ...allValues, ...change })).toEqual({ error });
	});
});

describe('form tools', () => {
	it('opens the form app read-only, pre-filled with defaults and the model values', async () => {
		const tool = createOpenWorkflowFormTool(equipmentForm);

		expect(tool.name).toBe('Open_Order_work_equipment_form');
		expect(tool.config.annotations?.readOnlyHint).toBe(true);
		expect(tool.config._meta).toMatchObject({ ui: { resourceUri: WORKFLOW_FORM_APP_URI } });
		expect(Object.keys(tool.config.inputSchema ?? {})).toEqual(
			equipmentForm.fields.map((field) => field.key),
		);

		const result = (await (tool.handler as (args: unknown) => Promise<unknown>)({
			item: 'Laptop',
			price_eur: 300,
		})) as { structuredContent: { values: unknown; fields: object[] } };

		expect(result.structuredContent).toMatchObject({
			workflowId: 'wf-1',
			submitTool: SUBMIT_WORKFLOW_FORM_TOOL_NAME,
			title: 'Order work equipment',
			values: {
				item: 'Laptop',
				price_eur: 300,
				needed_by: '2026-12-04',
				type: 'Monitor',
				extras: ['Mouse'],
			},
		});
		// The form app gets neither internal output names nor hidden values.
		for (const field of result.structuredContent.fields) {
			expect(field).not.toHaveProperty('name');
			expect(field).not.toHaveProperty('defaultValue');
		}
		expect(JSON.stringify(result)).not.toContain('chat');
	});

	it('submit is hidden from the model and re-checks the form before running', async () => {
		const findForm = vi.fn().mockResolvedValue(equipmentForm);
		const run = vi.fn().mockResolvedValue({ status: 'success' });
		const tool = createSubmitWorkflowFormTool(findForm, run, logger);

		expect(tool.config._meta).toEqual({ ui: { visibility: ['app'] } });

		const result = await tool.handler(
			{ workflowId: 'wf-1', values: { item: 'Monitor', price_eur: 300 } },
			{} as never,
		);

		expect(findForm).toHaveBeenCalledWith('wf-1');
		expect(run).toHaveBeenCalledWith(
			equipmentForm,
			expect.objectContaining({ Item: 'Monitor', price: 300, source: 'chat' }),
		);
		expect(result).toEqual({ content: [{ type: 'text', text: 'The workflow ran (success).' }] });
	});

	it('does not run when the values are invalid or the form is gone', async () => {
		const run = vi.fn();
		const invalid = createSubmitWorkflowFormTool(
			vi.fn().mockResolvedValue(equipmentForm),
			run,
			logger,
		);
		const gone = createSubmitWorkflowFormTool(vi.fn().mockResolvedValue(undefined), run, logger);

		expect(await invalid.handler({ workflowId: 'wf-1', values: {} }, {} as never)).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'Fill in "Item".' }],
		});
		expect(await gone.handler({ workflowId: 'wf-1', values: {} }, {} as never)).toMatchObject({
			isError: true,
		});
		expect(run).not.toHaveBeenCalled();
	});

	it('shows access errors and run errors, and hides unexpected ones', async () => {
		const values = { item: 'Monitor', price_eur: 300 };
		const denied = createSubmitWorkflowFormTool(
			vi
				.fn()
				.mockRejectedValue(
					new WorkflowAccessError('Workflow is not available in MCP.', 'not_available_in_mcp'),
				),
			vi.fn(),
			logger,
		);
		const failed = createSubmitWorkflowFormTool(
			vi.fn().mockResolvedValue(equipmentForm),
			vi.fn().mockResolvedValue({ status: 'error', error: 'Node failed' }),
			logger,
		);
		const crashed = createSubmitWorkflowFormTool(
			vi.fn().mockResolvedValue(equipmentForm),
			vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432')),
			logger,
		);

		expect(await crashed.handler({ workflowId: 'wf-1', values }, {} as never)).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'Something went wrong. The form was not sent.' }],
		});
		expect(logger.warn).toHaveBeenCalled();

		expect(await denied.handler({ workflowId: 'wf-1', values }, {} as never)).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'Workflow is not available in MCP.' }],
		});
		expect(await failed.handler({ workflowId: 'wf-1', values }, {} as never)).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'Node failed' }],
		});
	});
});
