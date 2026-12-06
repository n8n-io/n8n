import { User } from '@n8n/db';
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
	findWorkflowForms,
	MAX_WORKFLOW_FORMS,
	SUBMIT_WORKFLOW_FORM_TOOL_NAME,
	toFormData,
	workflowFormFor,
	type WorkflowForm,
} from '../tools/workflow-form.tool';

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

const published = (id: string, nodes: INode[], name = `Workflow ${id}`) => ({
	id,
	name,
	nodes,
	activeVersion: { nodes },
});

const equipmentForm = workflowFormFor(published('wf-1', [equipmentTrigger])) as WorkflowForm;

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
		expect(workflowFormFor(published('wf-1', [old]))?.fields[0].name).toBe('Price');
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
		expect(workflowFormFor(published('wf-1', [legacy]))?.fields[0].type).toBe('multiselect');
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
		expect(workflowFormFor(published('wf-1', [exact]))?.fields[0]).toMatchObject({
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
		expect(workflowFormFor(published('wf-1', [trigger]))).toBeUndefined();
	});

	it('uses the published version, not the draft', () => {
		const workflow = { id: 'wf-1', name: 'Draft', nodes: [equipmentTrigger], activeVersion: null };
		expect(workflowFormFor(workflow)).toBeUndefined();
	});

	it('skips workflows without an enabled Form Trigger', () => {
		const manual = { ...equipmentTrigger, type: MANUAL_TRIGGER_NODE_TYPE };
		const disabled = { ...equipmentTrigger, disabled: true };
		expect(workflowFormFor(published('a', [manual]))).toBeUndefined();
		expect(workflowFormFor(published('b', [disabled]))).toBeUndefined();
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
		expect(workflowFormFor(published('wf-1', [nothingToShow]))).toBeUndefined();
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
		const form = workflowFormFor(published('wf-1', [trigger], 'Sign up'));

		expect(form?.title).toBe('Sign up');
		expect(form?.toolName).toBe('Open_Sign_up_form');
		expect(form?.fields.map((field) => field.key)).toEqual(['name', 'name_2']);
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
	])('rejects %p', (change, error) => {
		expect(toFormData(equipmentForm, { ...allValues, ...change })).toEqual({ error });
	});
});

describe('findWorkflowForms', () => {
	const user = Object.assign(new User(), { id: 'user-1' });

	const setup = (
		rows: Array<{ id: string; settings: Record<string, unknown>; updatedAt: Date }>,
		workflows: Array<ReturnType<typeof published>>,
	) => ({
		workflowRepository: { find: vi.fn().mockResolvedValue(rows) },
		workflowFinderService: {
			findAllWorkflowIdsForUser: vi.fn().mockResolvedValue(rows.map((row) => row.id)),
			findWorkflowsByIdsForUser: vi.fn().mockResolvedValue(workflows),
		},
	});

	it('only loads published, MCP-available workflows the user can execute, newest first', async () => {
		const deps = setup(
			[
				{ id: 'old', settings: { availableInMCP: true }, updatedAt: new Date('2026-01-01') },
				{ id: 'hidden', settings: { availableInMCP: false }, updatedAt: new Date('2026-03-01') },
				{ id: 'new', settings: { availableInMCP: true }, updatedAt: new Date('2026-02-01') },
			],
			[published('new', [equipmentTrigger]), published('old', [equipmentTrigger])],
		);

		const forms = await findWorkflowForms(user, deps);

		expect(deps.workflowFinderService.findAllWorkflowIdsForUser).toHaveBeenCalledWith(user, [
			'workflow:execute',
		]);
		expect(deps.workflowFinderService.findWorkflowsByIdsForUser).toHaveBeenCalledWith(
			['new', 'old'],
			user,
			['workflow:execute'],
			{ includeActiveVersion: true },
		);
		// Two workflows with the same form title get one tool: the first one wins.
		expect(forms.map((form) => form.workflowId)).toEqual(['new']);
	});

	it(`returns at most ${MAX_WORKFLOW_FORMS} forms`, async () => {
		const many = Array.from({ length: MAX_WORKFLOW_FORMS + 5 }, (_, i) =>
			published(`wf-${i}`, [
				formTrigger({ ...equipmentTrigger.parameters, formTitle: `Form ${i}` }),
			]),
		);
		const deps = setup(
			many.map(({ id }) => ({ id, settings: { availableInMCP: true }, updatedAt: new Date() })),
			many,
		);

		expect(await findWorkflowForms(user, deps)).toHaveLength(MAX_WORKFLOW_FORMS);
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
		const tool = createSubmitWorkflowFormTool(findForm, run);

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
		const invalid = createSubmitWorkflowFormTool(vi.fn().mockResolvedValue(equipmentForm), run);
		const gone = createSubmitWorkflowFormTool(vi.fn().mockResolvedValue(undefined), run);

		expect(await invalid.handler({ workflowId: 'wf-1', values: {} }, {} as never)).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'Fill in "Item".' }],
		});
		expect(await gone.handler({ workflowId: 'wf-1', values: {} }, {} as never)).toMatchObject({
			isError: true,
		});
		expect(run).not.toHaveBeenCalled();
	});

	it('returns errors from access checks and failed runs', async () => {
		const values = { item: 'Monitor', price_eur: 300 };
		const denied = createSubmitWorkflowFormTool(
			vi.fn().mockRejectedValue(new Error('Workflow is not available in MCP.')),
			vi.fn(),
		);
		const failed = createSubmitWorkflowFormTool(
			vi.fn().mockResolvedValue(equipmentForm),
			vi.fn().mockResolvedValue({ status: 'error', error: 'Node failed' }),
		);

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
