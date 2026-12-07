import { UnrecognizedNodeTypeError } from 'n8n-core';
import type {
	INode,
	INodeType,
	INodeTypeDescription,
	INodeTypes,
	IWorkflowBase,
} from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';

import { UnsupportedWorkflowError } from '../errors';
import { withSubNodeConnectionCheck } from '../sub-node-connections';
import { V1WorkflowConverter } from '../v1-workflow-converter';

const descriptions: Record<string, Partial<INodeTypeDescription>> = {
	model: { inputs: [], outputs: ['ai_languageModel'] },
	memory: { inputs: [], outputs: [{ type: 'ai_memory' }] },
	tool: { inputs: [], outputs: ['ai_tool'] },
	chain: { inputs: ['main', 'ai_languageModel', { type: 'ai_memory' }], outputs: ['main'] },
	agent: {
		inputs:
			"={{ ['main', 'ai_languageModel', { type: 'ai_memory' }, ...($parameter.withTools === false ? [] : [{ type: 'ai_tool' }])] }}",
		outputs: ['main'],
		properties: [{ displayName: 'With Tools', name: 'withTools', type: 'boolean', default: false }],
	},
	broken: { inputs: '={{ $parameter.missing.value }}', outputs: ['main'] },
};

const nodeTypes = {
	getByNameAndVersion: (type: string) => {
		const description = descriptions[type];
		if (description === undefined) throw new UnrecognizedNodeTypeError('test', type);
		return { description: { properties: [], ...description } } as unknown as INodeType;
	},
} as unknown as INodeTypes;

const node = (name: string, type: string, parameters = {}): INode => ({
	id: `${name}-uuid`,
	name,
	type,
	typeVersion: 1,
	position: [0, 0],
	parameters,
});

const workflowOf = (source: INode, target: INode, type: string): IWorkflowBase =>
	({
		nodes: [source, target],
		connections: { [source.name]: { [type]: [[{ node: target.name, type, index: 0 }]] } },
	}) as unknown as IWorkflowBase;

describe('withSubNodeConnectionCheck', () => {
	it.each([
		{
			title: 'a string output into a string input',
			source: 'model',
			target: 'chain',
			type: 'ai_languageModel',
			parameters: {},
			allowed: true,
		},
		{
			title: 'an object output into an object input',
			source: 'memory',
			target: 'chain',
			type: 'ai_memory',
			parameters: {},
			allowed: true,
		},
		{
			title: 'a type the source does not output',
			source: 'memory',
			target: 'chain',
			type: 'ai_languageModel',
			parameters: {},
			allowed: false,
		},
		{
			title: 'a type the target has no input for',
			source: 'tool',
			target: 'chain',
			type: 'ai_tool',
			parameters: {},
			allowed: false,
		},
		{
			title: 'an input that a parameter turns on',
			source: 'tool',
			target: 'agent',
			type: 'ai_tool',
			parameters: { withTools: true },
			allowed: true,
		},
		{
			title: 'an input that the parameter default turns off',
			source: 'tool',
			target: 'agent',
			type: 'ai_tool',
			parameters: {},
			allowed: false,
		},
		{
			title: 'an unknown source node type',
			source: 'unknown',
			target: 'chain',
			type: 'ai_tool',
			parameters: {},
			allowed: true,
		},
		{
			title: 'an unknown target node type',
			source: 'tool',
			target: 'unknown',
			type: 'ai_tool',
			parameters: {},
			allowed: true,
		},
		{
			title: 'an inputs expression that fails',
			source: 'tool',
			target: 'broken',
			type: 'ai_tool',
			parameters: {},
			allowed: true,
		},
	])('answers $allowed for $title', async ({ source, target, type, parameters, allowed }) => {
		const sourceNode = node('Source', source);
		const targetNode = node('Target', target, parameters);

		const answer = await withSubNodeConnectionCheck(
			workflowOf(sourceNode, targetNode, type),
			nodeTypes,
			(isConnectionAllowed) =>
				isConnectionAllowed({ source: sourceNode, target: targetNode, type, index: 0 }),
		);

		expect(answer).toBe(allowed);
	});

	it('leaves the parameters of the workflow nodes unchanged', async () => {
		const agent = node('Agent', 'agent');

		await withSubNodeConnectionCheck(
			workflowOf(node('Tool', 'tool'), agent, 'ai_tool'),
			nodeTypes,
			() => {},
		);

		expect(agent.parameters).toEqual({});
	});

	it('does not read the node types of a workflow without sub-node connections', async () => {
		const getByNameAndVersion = vi.fn();
		const source = node('Source', 'model');
		const target = node('Target', 'chain');

		const answer = await withSubNodeConnectionCheck(
			workflowOf(source, target, 'main'),
			{ getByNameAndVersion } as unknown as INodeTypes,
			(isConnectionAllowed) => isConnectionAllowed({ source, target, type: 'main', index: 0 }),
		);

		expect(answer).toBe(true);
		expect(getByNameAndVersion).not.toHaveBeenCalled();
	});

	describe('with V1WorkflowConverter', () => {
		const trigger = node('Trigger', 'n8n-nodes-base.manualTrigger');
		const agent = node('Agent', 'agent');
		const memory = node('Memory', 'memory');
		const agentWithMemoryAs = (type: string): IWorkflowBase =>
			({
				nodes: [trigger, agent, memory],
				connections: {
					[trigger.name]: { main: [[{ node: agent.name, type: 'main', index: 0 }]] },
					[memory.name]: { [type]: [[{ node: agent.name, type, index: 0 }]] },
				},
			}) as unknown as IWorkflowBase;
		const convert = async (workflow: IWorkflowBase) =>
			await withSubNodeConnectionCheck(workflow, nodeTypes, (isConnectionAllowed) =>
				new V1WorkflowConverter().convert(workflow, trigger.name, { isConnectionAllowed }),
			);

		it('rejects a memory connected to an agent as a tool', async () => {
			const conversion = convert(agentWithMemoryAs('ai_tool'));

			await expect(conversion).rejects.toThrow(UnsupportedWorkflowError);
			await expect(conversion).rejects.toThrow(
				'Node "Memory" cannot connect to "Agent" with a "ai_tool" connection.',
			);
		});

		it('converts a memory connected to an agent as a memory', async () => {
			const graph = await convert(agentWithMemoryAs('ai_memory'));

			expect(graph.nodes.map(({ name }) => name)).toEqual([trigger.name, agent.name]);
		});
	});
});
