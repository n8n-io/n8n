import { describe, expect, it } from 'vitest';

import { isEngineRequest, isV1Action, isV1NodeStepConfig } from '../guards';
import type { V1Action } from '../types';

const config = (credentials: unknown) => ({
	nodeType: 'n8n-nodes-base.httpRequest',
	typeVersion: 1,
	parameters: {},
	continueOnFail: false,
	credentials,
});

const withSubNode = (subNode: Record<string, unknown>, nested?: Record<string, unknown>) => ({
	...config(undefined),
	subNodes: [
		{
			id: 'model',
			name: 'Model',
			connectionType: 'ai_languageModel',
			connectionIndex: 0,
			config: { ...config(undefined), ...(nested ? { subNodes: [nested] } : {}) },
			...subNode,
		},
	],
});

const validNested = {
	id: 'inner',
	name: 'Inner',
	connectionType: 'ai_tool',
	connectionIndex: 1,
	config: config(undefined),
};

describe('isV1NodeStepConfig', () => {
	it('accepts a config without credentials', () => {
		expect(isV1NodeStepConfig(config(undefined))).toBe(true);
	});

	it('accepts credential entries with a string or null id and a name', () => {
		expect(
			isV1NodeStepConfig(
				config({
					httpHeaderAuth: { id: 'cred-1', name: 'Header Auth account' },
					httpBasicAuth: { id: null, name: 'Basic Auth account' },
				}),
			),
		).toBe(true);
	});

	it.each([
		['a non-object map', 'httpHeaderAuth'],
		['a non-object entry', { httpHeaderAuth: 'cred-1' }],
		['an entry without a name', { httpHeaderAuth: { id: 'cred-1' } }],
		['an entry with a numeric id', { httpHeaderAuth: { id: 1, name: 'Header Auth account' } }],
	])('rejects %s', (_label, credentials) => {
		expect(isV1NodeStepConfig(config(credentials))).toBe(false);
	});

	it.each([
		['a nested sub-node', withSubNode({}, validNested)],
		[
			'a connection type that n8n-workflow does not list',
			withSubNode({ connectionType: 'ai_unknown' }),
		],
	])('accepts a sub-node tree with %s', (_label, value) => {
		expect(isV1NodeStepConfig(value)).toBe(true);
	});

	it.each([
		['sub-nodes that are not a list', { ...config(undefined), subNodes: {} }],
		['a null sub-node', { ...config(undefined), subNodes: [null] }],
		['a sub-node without an id', withSubNode({ id: undefined })],
		['a sub-node without a name', withSubNode({ name: undefined })],
		['a sub-node with an empty name', withSubNode({ name: '' })],
		['a sub-node with an empty connection type', withSubNode({ connectionType: '' })],
		['a sub-node with a non-string connection type', withSubNode({ connectionType: ['ai_tool'] })],
		['a sub-node with the main connection type', withSubNode({ connectionType: 'main' })],
		['a sub-node without a connection index', withSubNode({ connectionIndex: undefined })],
		['a sub-node with a negative connection index', withSubNode({ connectionIndex: -1 })],
		['a sub-node with a fractional connection index', withSubNode({ connectionIndex: 0.5 })],
		['a sub-node with a malformed config', withSubNode({ config: { nodeType: '' } })],
		[
			'a valid sub-node followed by a malformed one',
			{ ...config(undefined), subNodes: [validNested, { ...validNested, name: '' }] },
		],
		[
			'a nested sub-node with a malformed config',
			withSubNode({}, { ...validNested, config: { ...config(undefined), continueOnFail: 'no' } }),
		],
	])('rejects a sub-node tree with %s', (_label, value) => {
		expect(isV1NodeStepConfig(value)).toBe(false);
	});
});

const action = {
	actionType: 'ExecutionNodeAction',
	id: 'call-1',
	nodeName: 'Tool',
	type: 'ai_tool',
	input: {},
	metadata: {},
} satisfies V1Action;

describe('isV1Action', () => {
	it.each([
		[true, 'a tool call', {}],
		[false, 'another action type', { actionType: 'OtherAction' }],
		[false, 'a non-string id', { id: 1 }],
		[false, 'a non-string node name', { nodeName: undefined }],
		[false, 'a type that is not a connection type', { type: 'not_a_connection' }],
		[false, 'a non-object input', { input: 'query' }],
		[false, 'a negative item index', { metadata: { itemIndex: -1 } }],
		[false, 'a fractional item index', { metadata: { itemIndex: 1.5 } }],
	])('returns %s for %s', (expected, _label, change) => {
		expect(isV1Action({ ...action, ...change })).toBe(expected);
	});
});

describe('isEngineRequest', () => {
	it('returns false for a request with an entry in actions that is not an action', () => {
		expect(isEngineRequest({ actions: [action, { nodeName: 'Tool' }], metadata: {} })).toBe(false);
	});

	it('returns false for an object without an actions array', () => {
		expect(isEngineRequest({ metadata: {} })).toBe(false);
	});
});
