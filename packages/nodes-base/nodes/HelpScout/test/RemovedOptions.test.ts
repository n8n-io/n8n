import type { IDataObject, INodeParameters, INodeType, INodeTypes } from 'n8n-workflow';
import { NodeOperationError, Workflow } from 'n8n-workflow';

import { assertNoRemovedV2Options } from '../GenericFunctions';
import { HelpScout } from '../HelpScout.node';

// n8n rebuilds a node's parameters from its description when it loads a workflow, and drops any
// collection option the description no longer declares. The removed v2 options must survive that,
// or a saved workflow that sets one would run unfiltered instead of failing.

const helpScoutNode = new HelpScout();

const nodeTypes: INodeTypes = {
	getByName: () => helpScoutNode as unknown as INodeType,
	getByNameAndVersion: () => helpScoutNode as unknown as INodeType,
	getKnownTypes: () => ({}) as IDataObject,
};

const loadedOptions = (parameters: INodeParameters) => {
	const workflow = new Workflow({
		id: '1',
		nodes: [
			{
				name: 'Help Scout',
				type: 'n8n-nodes-base.helpScout',
				typeVersion: 1,
				id: 'help-scout-1',
				position: [0, 0],
				parameters,
			},
		],
		connections: {},
		active: false,
		nodeTypes,
	});
	const node = workflow.getNode('Help Scout')!;
	return { node, options: node.parameters.options as IDataObject };
};

describe('HelpScout > options removed with v3, loaded from a saved workflow', () => {
	it.each([
		['conversation', { folder: '555' }, 'Folder ID'],
		['conversation', { sortField: 'score' }, 'Sort Field'],
		['customer', { mailbox: '123' }, 'Mailbox ID'],
		['customer', { sortField: 'firstName' }, 'Sort Field'],
		['customer', { sortOrder: 'asc' }, 'Sort Order'],
	] as const)(
		'should keep a saved %s option %j so the node rejects it',
		(resource, saved, name) => {
			const { node, options } = loadedOptions({
				resource,
				operation: 'getAll',
				returnAll: true,
				options: saved,
			});

			expect(options).toMatchObject(saved);
			expect(() => assertNoRemovedV2Options(node, resource, options, 0)).toThrow(
				NodeOperationError,
			);
			expect(() => assertNoRemovedV2Options(node, resource, options, 0)).toThrow(`"${name}"`);
		},
	);
});
