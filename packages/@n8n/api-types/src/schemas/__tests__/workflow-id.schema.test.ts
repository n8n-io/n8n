import { isGeneratedWorkflowId, isValidSourceWorkflowId } from '../workflow-id.schema';

describe('isGeneratedWorkflowId', () => {
	test.each(['a1B2c3D4e5F6g7H8', '0000000000000000'])('accepts %s', (id) => {
		expect(isGeneratedWorkflowId(id)).toBe(true);
	});

	test.each([
		'a1B2c3D4e5F6g7H',
		'a1B2c3D4e5F6g7H8i',
		'a1B2c3D4e5F6g7-8',
		'550e8400-e29b-41d4-a716-446655440000',
		'115',
		'',
	])('rejects %s', (id) => {
		expect(isGeneratedWorkflowId(id)).toBe(false);
	});
});

describe('isValidSourceWorkflowId', () => {
	test.each([
		'a1B2c3D4e5F6g7H8',
		'550e8400-e29b-41d4-a716-446655440000',
		'115',
		'1',
		'12',
		'wf-source-1',
		'wf_source_1',
		'con1',
		'com10',
	])('accepts %s', (id) => {
		expect(isValidSourceWorkflowId(id)).toBe(true);
	});

	test.each([
		'',
		'-abc',
		'_abc',
		'a'.repeat(37),
		'../etc',
		'a/b/c',
		'a.json',
		'a b c',
		'__proto__',
		'constructor',
		'prototype',
		'con',
		'NUL',
		'Com1',
		'lpt9',
	])('rejects %s', (id) => {
		expect(isValidSourceWorkflowId(id)).toBe(false);
	});
});
