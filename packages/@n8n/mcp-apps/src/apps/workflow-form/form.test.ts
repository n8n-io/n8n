import { describe, expect, it } from 'vitest';

import {
	initialValues,
	isWorkflowFormSpec,
	toSubmitValues,
	type WorkflowFormField,
	type WorkflowFormSpec,
} from './form';

const fields: WorkflowFormField[] = [
	{ key: 'item', label: 'Item', type: 'text', required: true },
	{ key: 'notes', label: 'Notes', type: 'textarea', required: false },
	{ key: 'price', label: 'Price', type: 'number', required: true },
	{ key: 'email', label: 'Email', type: 'email', required: false },
	{ key: 'needed_by', label: 'Needed by', type: 'date', required: false },
	{ key: 'kind', label: 'Kind', type: 'select', required: false, options: ['Laptop', 'Monitor'] },
	{
		key: 'extras',
		label: 'Extras',
		type: 'multiselect',
		required: false,
		options: ['Bag', 'Mouse', 'Stand'],
	},
];

const spec: WorkflowFormSpec = {
	workflowId: 'wf-1',
	submitTool: 'submit_workflow_form',
	title: 'Order equipment',
	fields,
	values: {
		item: 'Monitor',
		price: 300,
		kind: 'Tablet',
		extras: ['Mouse', 'Cable'],
		notes: { nested: true },
	},
};

describe('isWorkflowFormSpec', () => {
	it('accepts a form spec', () => {
		expect(isWorkflowFormSpec(spec)).toBe(true);
	});

	it.each([undefined, null, 'form', {}, { ...spec, fields: 'x' }, { ...spec, submitTool: 1 }])(
		'rejects %p',
		(value) => {
			expect(isWorkflowFormSpec(value)).toBe(false);
		},
	);
});

describe('initialValues', () => {
	it('keeps pre-filled values that fit each field and drops the rest', () => {
		expect(initialValues(spec)).toEqual({
			item: 'Monitor',
			notes: '',
			price: '300',
			email: '',
			needed_by: '',
			kind: '',
			extras: ['Mouse'],
		});
	});
});

describe('toSubmitValues', () => {
	it('sends every field type in the shape the server expects', () => {
		expect(
			toSubmitValues(fields, {
				item: ' Monitor ',
				notes: 'Old one broke',
				price: '299.5',
				email: 'me@example.com',
				needed_by: '2026-12-04',
				kind: 'Monitor',
				extras: ['Bag'],
			}),
		).toEqual({
			item: 'Monitor',
			notes: 'Old one broke',
			price: 299.5,
			email: 'me@example.com',
			needed_by: '2026-12-04',
			kind: 'Monitor',
			extras: ['Bag'],
		});
	});

	it('keeps textarea text and choices exactly as entered', () => {
		expect(toSubmitValues(fields, { notes: '  indented\n', kind: 'Monitor' })).toEqual({
			notes: '  indented\n',
			kind: 'Monitor',
		});
	});

	it('keeps numbers from a number input and copies arrays out of reactive state', () => {
		const extras = ['Bag'];
		const out = toSubmitValues(fields, { price: 42, extras });
		expect(out).toEqual({ price: 42, extras: ['Bag'] });
		expect(out.extras).not.toBe(extras);
	});

	it('leaves out empty fields', () => {
		expect(toSubmitValues(fields, { item: 'x', price: '', extras: [] })).toEqual({ item: 'x' });
	});
});
