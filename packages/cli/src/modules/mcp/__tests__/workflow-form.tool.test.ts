import { WORKFLOW_FORM_APP_URI } from '@n8n/mcp-apps/server';
import {
	FORM_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPE,
	WAIT_NODE_TYPE,
	type INode,
	type INodeParameters,
} from 'n8n-workflow';

import {
	createOpenWorkflowFormTool,
	createSubmitWorkflowFormTool,
	OPEN_WORKFLOW_FORM_TOOL_NAME,
	SUBMIT_WORKFLOW_FORM_TOOL_NAME,
	toFormData,
	workflowFormFor,
	type WorkflowForm,
} from '../tools/workflow-form.tool';
import { reasonOfErrorResult } from '../mcp-tool-error-reason';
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
const track = vi.fn();

beforeEach(() => vi.clearAllMocks());

describe('workflowFormFor', () => {
	it('maps every Form Trigger field type', () => {
		expect(equipmentForm).toMatchObject({
			workflowId: 'wf-1',
			triggerName: 'Form',
			title: 'Order work equipment',
			description: 'Ask for a laptop or a screen.',
			fixedValues: { source: 'chat', note: '<p>Thanks</p>' },
			unshownValues: { Receipt: null, Code: '' },
		});
		expect(equipmentForm.fields).toEqual([
			{
				key: 'field-0',
				name: 'Item',
				label: 'Item',
				type: 'text',
				required: true,
				placeholder: 'e.g. monitor',
				defaultValue: 'Monitor',
				emptyValue: '',
			},
			{
				key: 'field-1',
				name: 'Notes',
				label: 'Notes',
				type: 'textarea',
				required: false,
				emptyValue: '',
			},
			{
				key: 'field-2',
				name: 'price',
				label: 'Price (EUR)',
				type: 'number',
				required: true,
				emptyValue: 0,
			},
			{
				key: 'field-3',
				name: 'Email',
				label: 'Email',
				type: 'email',
				required: false,
				emptyValue: '',
			},
			{
				key: 'field-4',
				name: 'Needed by',
				label: 'Needed by',
				type: 'date',
				required: false,
				defaultValue: '2026-12-04',
				emptyValue: '',
			},
			{
				key: 'field-5',
				name: 'Type',
				label: 'Type',
				type: 'select',
				required: false,
				options: ['Laptop', 'Monitor'],
				defaultValue: 'Monitor',
				emptyValue: '',
			},
			{
				key: 'field-6',
				name: 'Urgency',
				label: 'Urgency',
				type: 'select',
				required: false,
				options: ['Low', 'High'],
				emptyValue: undefined,
			},
			{
				key: 'field-7',
				name: 'Extras',
				label: 'Extras',
				type: 'multiselect',
				required: false,
				options: ['Bag', 'Mouse', 'Stand'],
				defaultValue: ['Mouse'],
				emptyValue: [],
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

	it('uses the field name when the field label is empty', () => {
		const fields = {
			formFields: {
				values: [
					{ fieldLabel: '', fieldName: 'price', fieldType: 'number' },
					{ fieldLabel: '', fieldName: 'source', fieldType: 'hiddenField', fieldValue: 'chat' },
				],
			},
		};
		expect(formOf([formTrigger(fields)])?.fields[0]).toMatchObject({
			name: 'price',
			label: 'price',
		});
		expect(formOf([formTrigger(fields, 2.3)])?.fixedValues).toEqual({ source: 'chat' });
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

	it('is not offered when the workflow has further form pages', () => {
		const nextPage: INode = {
			...equipmentTrigger,
			id: 'page',
			name: 'Page 2',
			type: FORM_NODE_TYPE,
		};
		expect(formOf([equipmentTrigger, nextPage])).toBeUndefined();
		expect(formOf([equipmentTrigger, { ...nextPage, disabled: true }])).toBeDefined();
	});

	it('is not offered when a Wait node resumes on a form page', () => {
		const wait = (resume: string): INode => ({
			id: 'wait',
			name: 'Wait',
			type: WAIT_NODE_TYPE,
			typeVersion: 1.1,
			position: [0, 0],
			parameters: { resume },
		});
		expect(formOf([equipmentTrigger, wait('form')])).toBeUndefined();
		expect(formOf([equipmentTrigger, wait('timeInterval')])).toBeDefined();
	});

	it.each([
		{ fieldType: 'hiddenField', fieldName: 'source', fieldValue: '={{ $now }}' },
		{ fieldType: 'html', elementName: 'note', html: '=<p>{{ $now }}</p>' },
		{ fieldType: 'html', elementName: 'note', html: '<p>{{ $now }}</p>' },
		{ fieldType: 'text', fieldLabel: 'Item', defaultValue: '={{ "Monitor" }}' },
		{ fieldType: 'dropdown', fieldLabel: 'Type', fieldOptions: options('={{ $now }}') },
	])('is not offered when a $fieldType value is an expression', (field) => {
		const trigger = formTrigger({ formFields: { values: [{ fieldLabel: 'Name' }, field] } });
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

	it('falls back to the workflow name for the title', () => {
		const trigger = formTrigger({ formFields: { values: [{ fieldLabel: 'Name' }] } });
		expect(formOf([trigger], 'Sign up')?.title).toBe('Sign up');
	});
});

describe('toFormData', () => {
	const allValues = {
		'field-0': ' Monitor ',
		'field-1': 'Old one broke',
		'field-2': '300',
		'field-3': 'me@example.com',
		'field-4': '2026-12-04',
		'field-5': 'Monitor',
		'field-6': 'High',
		'field-7': ['Bag', 'Mouse'],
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
				Code: '',
				source: 'chat',
				note: '<p>Thanks</p>',
			},
		});
	});

	it('sends empty optional fields the way the n8n form page does', () => {
		const tags = formTrigger({
			formFields: {
				values: [
					{ fieldLabel: 'Notes' },
					{ fieldLabel: 'Tags', fieldType: 'checkbox', fieldOptions: options('A', 'B') },
					{ fieldLabel: 'Count', fieldType: 'number' },
					{ fieldLabel: 'Size', fieldType: 'radio', fieldOptions: options('S', 'M') },
					{ fieldLabel: 'Day', fieldType: 'date' },
				],
			},
		});
		expect(toFormData(formOf([tags]) as WorkflowForm, { 'field-1': [] })).toEqual({
			formData: { Notes: '', Tags: [], Count: 0, Day: '' },
		});
	});

	it('sends an empty text field as text when it keeps a stale multi-select flag', () => {
		const stale = formTrigger({
			formFields: { values: [{ fieldLabel: 'Notes', multiselect: true }] },
		});
		expect(toFormData(formOf([stale]) as WorkflowForm, {})).toEqual({ formData: { Notes: '' } });
	});

	it('sends checkbox picks in the order of the options', () => {
		expect(toFormData(equipmentForm, { ...allValues, 'field-7': ['Mouse', 'Bag'] })).toMatchObject({
			formData: { Extras: ['Bag', 'Mouse'] },
		});
	});

	it.each([
		[{ 'field-0': '' }, 'Fill in "Item".'],
		[{ 'field-2': 'lots' }, '"Price (EUR)" has an invalid value.'],
		[{ 'field-5': 'Tablet' }, '"Type" has an invalid value.'],
		[{ 'field-7': ['Cable'] }, '"Extras" has an invalid value.'],
		[{ 'field-7': ['Bag', 'Bag'] }, '"Extras" has an invalid value.'],
		[{ 'field-7': ['Bag', 'Mouse', 'Stand'] }, 'Pick between 1 and 2 for "Extras".'],
		[{ 'field-7': [] }, 'Pick between 1 and 2 for "Extras".'],
		[{ 'field-4': '4 December' }, '"Needed by" has an invalid value.'],
		[{ 'field-4': '2026-02-31' }, '"Needed by" has an invalid value.'],
		[{ 'field-3': 'not-an-email' }, '"Email" has an invalid value.'],
	])('rejects %p', (change, error) => {
		expect(toFormData(equipmentForm, { ...allValues, ...change })).toEqual({ error });
	});
});

describe('form tools', () => {
	const values = { 'field-0': 'Monitor', 'field-2': 300, 'field-7': ['Bag'] };

	it('opens the form app read-only, pre-filled with defaults and the model values', async () => {
		const findForm = vi.fn().mockResolvedValue(equipmentForm);
		const tool = createOpenWorkflowFormTool(findForm, track);

		expect(tool.name).toBe(OPEN_WORKFLOW_FORM_TOOL_NAME);
		expect(tool.config.annotations?.readOnlyHint).toBe(true);
		expect(tool.config._meta).toMatchObject({ ui: { resourceUri: WORKFLOW_FORM_APP_URI } });

		// The model may use the output name or the label.
		const result = (await tool.handler(
			{ workflowId: 'wf-1', values: { Item: 'Laptop', 'Price (EUR)': 300 } },
			{} as never,
		)) as { structuredContent: { values: unknown; fields: object[] } };

		expect(findForm).toHaveBeenCalledWith('wf-1');
		expect(result.structuredContent).toMatchObject({
			workflowId: 'wf-1',
			title: 'Order work equipment',
			values: {
				'field-0': 'Laptop',
				'field-2': 300,
				'field-4': '2026-12-04',
				'field-5': 'Monitor',
				'field-7': ['Mouse'],
			},
		});
		// The form app gets neither internal output names nor hidden values.
		for (const field of result.structuredContent.fields) {
			expect(field).not.toHaveProperty('name');
			expect(field).not.toHaveProperty('defaultValue');
			expect(field).not.toHaveProperty('emptyValue');
		}
		expect(JSON.stringify(result.structuredContent)).not.toContain('chat');
		expect(track).toHaveBeenCalledWith({
			tool_name: OPEN_WORKFLOW_FORM_TOOL_NAME,
			parameters: { workflowId: 'wf-1', prefilledFields: 2 },
			results: { success: true },
		});
	});

	it('ignores pre-fill keys that only exist on the object prototype', async () => {
		const trigger = formTrigger({
			formFields: { values: [{ fieldLabel: 'toString', defaultValue: 'abc' }] },
		});
		const tool = createOpenWorkflowFormTool(vi.fn().mockResolvedValue(formOf([trigger])), track);

		const result = (await tool.handler({ workflowId: 'wf-1' }, {} as never)) as {
			structuredContent: { values: unknown };
		};

		expect(result.structuredContent.values).toEqual({ 'field-0': 'abc' });
	});

	it('tells the model when a workflow has no form or is not accessible', async () => {
		const noForm = createOpenWorkflowFormTool(vi.fn().mockResolvedValue(undefined), track);
		const denied = createOpenWorkflowFormTool(
			vi
				.fn()
				.mockRejectedValue(
					new WorkflowAccessError('Workflow is not available in MCP.', 'not_available_in_mcp'),
				),
			track,
		);

		expect(await noForm.handler({ workflowId: 'wf-1' }, {} as never)).toMatchObject({
			isError: true,
			content: [{ text: expect.stringContaining('no form that works in a chat') }],
		});
		expect(await denied.handler({ workflowId: 'wf-1' }, {} as never)).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'Workflow is not available in MCP.' }],
		});
	});

	it('submit is hidden from the model and re-checks the form before running', async () => {
		const findForm = vi.fn().mockResolvedValue(equipmentForm);
		const run = vi.fn().mockResolvedValue({ status: 'success' });
		const tool = createSubmitWorkflowFormTool(findForm, run, logger, track);

		expect(tool.config._meta).toEqual({ ui: { visibility: ['app'] } });

		const result = await tool.handler({ workflowId: 'wf-1', values }, {} as never);

		expect(findForm).toHaveBeenCalledWith('wf-1');
		expect(run).toHaveBeenCalledWith(
			equipmentForm,
			expect.objectContaining({ Item: 'Monitor', price: 300, source: 'chat' }),
		);
		expect(result).toEqual({
			content: [{ type: 'text', text: 'The workflow ran successfully.' }],
		});
		expect(track).toHaveBeenCalledWith({
			tool_name: SUBMIT_WORKFLOW_FORM_TOOL_NAME,
			parameters: { workflowId: 'wf-1' },
			results: { success: true, data: { status: 'success' } },
		});
	});

	it.each([
		['waiting', 'The workflow started and is waiting to continue later.'],
		['running', 'The workflow started and is still running.'],
	])('tells the user when the run is %s', async (status, text) => {
		const tool = createSubmitWorkflowFormTool(
			vi.fn().mockResolvedValue(equipmentForm),
			vi.fn().mockResolvedValue({ status }),
			logger,
			track,
		);

		expect(await tool.handler({ workflowId: 'wf-1', values }, {} as never)).toEqual({
			content: [{ type: 'text', text }],
		});
	});

	it('does not run when the values are invalid or the form is gone', async () => {
		const run = vi.fn();
		const invalid = createSubmitWorkflowFormTool(
			vi.fn().mockResolvedValue(equipmentForm),
			run,
			logger,
			track,
		);
		const gone = createSubmitWorkflowFormTool(
			vi.fn().mockResolvedValue(undefined),
			run,
			logger,
			track,
		);

		expect(await invalid.handler({ workflowId: 'wf-1', values: {} }, {} as never)).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'Fill in "Item".' }],
		});
		expect(await gone.handler({ workflowId: 'wf-1', values: {} }, {} as never)).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'This form is no longer available.' }],
		});
		expect(run).not.toHaveBeenCalled();
	});

	it.each([
		['a run that fails', { status: 'error', error: 'Node failed' }, 'run_error'],
		['a crash', new Error('Lost the DB'), 'unexpected'],
	])('gives the trace the reason of %s', async (_case, outcome, errorReason) => {
		const run =
			outcome instanceof Error
				? vi.fn().mockRejectedValue(outcome)
				: vi.fn().mockResolvedValue(outcome);
		const tool = createSubmitWorkflowFormTool(
			vi.fn().mockResolvedValue(equipmentForm),
			run,
			logger,
			track,
		);

		const result = await tool.handler({ workflowId: 'wf-1', values }, {} as never);

		expect(reasonOfErrorResult(result, undefined)).toEqual({ errorReason });
	});

	it('shows access errors and run errors, and hides unexpected ones', async () => {
		const denied = createSubmitWorkflowFormTool(
			vi
				.fn()
				.mockRejectedValue(
					new WorkflowAccessError('Workflow is not available in MCP.', 'not_available_in_mcp'),
				),
			vi.fn(),
			logger,
			track,
		);
		const failed = createSubmitWorkflowFormTool(
			vi.fn().mockResolvedValue(equipmentForm),
			vi.fn().mockResolvedValue({ status: 'error', error: 'Node failed' }),
			logger,
			track,
		);
		const crashed = createSubmitWorkflowFormTool(
			vi.fn().mockResolvedValue(equipmentForm),
			vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432')),
			logger,
			track,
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
